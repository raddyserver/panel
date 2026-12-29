pub mod acme;
pub mod agent_client;
pub mod api;
pub mod auth;
pub mod config;
pub mod crypto;
pub mod mcp;
pub mod models;
pub mod pki;
pub mod poller;
pub mod stats;
pub mod template;
pub mod ui;

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex, RwLock},
};

use anyhow::{Context, Result, ensure};
use axum::{
    body::Body,
    extract::DefaultBodyLimit,
    http::{
        HeaderValue, Request,
        header::{
            CONTENT_SECURITY_POLICY, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
        },
    },
    middleware::{self, Next},
    response::Response,
};
use rand::RngCore;
use sqlx::postgres::PgPoolOptions;
use tower_http::{compression::CompressionLayer, limit::RequestBodyLimitLayer, trace::TraceLayer};
use tracing::info;
use uuid::Uuid;

use crate::{
    agent_client::AgentClient,
    auth::{
        IpCidr, LoginRateLimiter, bootstrap_admin_if_configured, csrf_origin_guard,
        dummy_password_hash, parse_trusted_proxies, validate_jwt_secret,
    },
    config::PanelConfig,
    crypto::SecretCipher,
    pki::PanelPki,
};

pub struct AppState {
    pub config: PanelConfig,
    pub db: sqlx::PgPool,
    pub pki: RwLock<PanelPki>,
    pub agent: RwLock<AgentClient>,
    pub cipher: SecretCipher,
    pub jwt_secret: String,
    pub login_limiter: LoginRateLimiter,
    pub trusted_proxies: Vec<IpCidr>,
    deploy_locks: Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>,
    poll_locks: Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>,
}

impl AppState {
    pub fn pki_snapshot(&self) -> PanelPki {
        self.pki.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn agent_client(&self) -> AgentClient {
        self.agent.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn swap_pki_and_agent(&self, new_pki: PanelPki, new_agent: AgentClient) {
        *self.pki.write().unwrap_or_else(|e| e.into_inner()) = new_pki;
        *self.agent.write().unwrap_or_else(|e| e.into_inner()) = new_agent;
    }

    pub fn node_deploy_lock(&self, node_id: Uuid) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self.deploy_locks.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(node_id)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn remove_node_deploy_lock(&self, node_id: Uuid) {
        let mut map = self.deploy_locks.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&node_id);
    }

    pub fn node_poll_lock(&self, node_id: Uuid) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self.poll_locks.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(node_id)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub fn remove_node_poll_lock(&self, node_id: Uuid) {
        let mut map = self.poll_locks.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&node_id);
    }
}

pub const PANEL_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

async fn security_headers(req: Request<Body>, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(PANEL_CSP));
    resp
}

pub async fn run(config: PanelConfig) -> Result<()> {
    let _ = crate::agent_client::ring_provider().install_default();

    ensure!(
        !config.database_url.trim().is_empty(),
        "DATABASE_URL is required (set DATABASE_URL or --database-url)"
    );
    let trusted_proxies = parse_trusted_proxies(&config.trusted_proxies)
        .context("invalid PANEL_TRUSTED_PROXIES configuration")?;
    if !trusted_proxies.is_empty() {
        info!(
            count = trusted_proxies.len(),
            "configured trusted reverse proxies for client IP extraction"
        );
    }

    // Validate JWT_SECRET up front before connecting to PostgreSQL.
    let jwt_secret = match config.jwt_secret.as_deref() {
        Some(secret) => validate_jwt_secret(secret)?,
        None => {
            let mut bytes = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut bytes);
            tracing::warn!(
                "JWT_SECRET not set; using ephemeral secret (sessions reset on restart)"
            );
            hex::encode(bytes)
        }
    };

    if !config.cookie_secure {
        tracing::warn!(
            "COOKIE_SECURE is false; session cookies may be transmitted over cleartext HTTP. Set COOKIE_SECURE=true when serving behind HTTPS."
        );
    }

    let has_master_key = config
        .panel_master_key
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    if !has_master_key {
        tracing::warn!(
            "PANEL_MASTER_KEY not set; falling back to HKDF key derived from panel_pki CA key. Set PANEL_MASTER_KEY for independent encryption at rest."
        );
    }

    // Precompute the dummy Argon2id hash on a blocking thread so the first invalid-user login
    // has constant latency without stalling async workers.
    let _ = tokio::task::spawn_blocking(dummy_password_hash).await;

    let db = PgPoolOptions::new()
        .max_connections(32)
        .connect(&config.database_url)
        .await
        .context("could not connect to PostgreSQL")?;

    sqlx::migrate!("./migrations")
        .run(&db)
        .await
        .context("failed to run PostgreSQL migrations")?;

    bootstrap_admin_if_configured(
        &db,
        config.admin_username.as_deref(),
        config.admin_password.as_deref(),
    )
    .await?;

    let pki =
        PanelPki::load_or_create_with_master_key(&db, config.panel_master_key.as_deref()).await?;
    let cipher = SecretCipher::from_master_key_and_fallback(
        config.panel_master_key.as_deref(),
        &pki.ca_key_pem,
    );
    let agent = AgentClient::from_pki(&pki)?;
    let login_limiter = LoginRateLimiter::new(config.login_rate_limit_per_min);

    let listen = config.listen;
    let retention_days = config.metrics_retention_days;
    let state = Arc::new(AppState {
        config,
        db,
        pki: RwLock::new(pki),
        agent: RwLock::new(agent),
        cipher,
        jwt_secret,
        login_limiter,
        trusted_proxies,
        deploy_locks: Mutex::new(HashMap::new()),
        poll_locks: Mutex::new(HashMap::new()),
    });

    {
        let bg_db = state.db.clone();
        tokio::spawn(async move {
            let _ = sqlx::query(
                "UPDATE config_revisions
                 SET status = 'failed',
                     error_output = COALESCE(error_output, 'interrupted by panel restart')
                 WHERE status = 'pending'",
            )
            .execute(&bg_db)
            .await;
            stats::backfill_from_node_metrics_once(&bg_db, retention_days).await;
            stats::prune_old_stats_buckets(&bg_db, retention_days).await;
        });
    }

    poller::spawn_poller(state.clone());
    acme::spawn_renewer(state.clone());

    let app = api::router(state)
        .fallback(ui::serve_spa)
        .layer(DefaultBodyLimit::disable())
        .layer(middleware::from_fn(csrf_origin_guard))
        .layer(RequestBodyLimitLayer::new(10 * 1024 * 1024))
        .layer(CompressionLayer::new())
        .layer(middleware::from_fn(security_headers))
        .layer(TraceLayer::new_for_http());

    let listener = tokio::net::TcpListener::bind(listen)
        .await
        .with_context(|| format!("could not bind panel listener on {listen}"))?;
    info!(%listen, "raddy-panel listening");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut sigint = signal(SignalKind::interrupt()).expect("SIGINT handler");
        let mut sigterm = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = sigint.recv() => {},
            _ = sigterm.recv() => {},
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
mod tests {
    use std::{net::IpAddr, sync::Arc};

    use base64::{Engine, engine::general_purpose::STANDARD};
    use rustls::{
        RootCertStore,
        client::{WebPkiServerVerifier, danger::ServerCertVerifier},
        pki_types::{CertificateDer, ServerName, UnixTime, pem::PemObject},
    };
    use serde_json::json;
    use uuid::Uuid;

    use crate::{
        acme::parse_cert_metadata,
        agent_client::{AgentClient, PinnedServerCertVerifier},
        api::validate_node_fields,
        auth::{
            LoginRateLimiter, decode_jwt, dummy_password_hash, hash_password, hash_password_async,
            issue_jwt, origin_matches_host, validate_jwt_secret, verify_password,
            verify_password_async,
        },
        crypto::{SecretCipher, mask_token},
        models::{UpdateCertificateReq, UpdateNodeReq},
        pki::{NodeCertBundle, PanelPki, extract_cert_sans, generate_ephemeral_dummy_cert},
        template::render_config,
    };

    #[test]
    fn template_renderer_expands_double_braces_and_preserves_raddy_placeholders() {
        let tpl = r#"
https://{{domain}} {
    reverse_proxy {{upstream}} {
        header_up X-Real-IP {client_ip}
        header_up X-Node {{node.name}}
        header_up X-Region {{node.region}}
    }
    respond 403 {
        header x-amz-request-id {request_id}
        body "{{missing_var}}"
    }
}
"#;
        let out = render_config(
            tpl,
            "de-fra-01",
            "203.0.113.10",
            "eu-central",
            Some(&json!({ "upstream": "h2c+unix//run/xray/xhttp.sock", "domain": "default.test" })),
            &json!({ "domain": "edge1.example.com" }),
        );
        assert!(out.rendered.contains("https://edge1.example.com {"));
        assert!(
            out.rendered
                .contains("reverse_proxy h2c+unix//run/xray/xhttp.sock {")
        );
        assert!(out.rendered.contains("header_up X-Real-IP {client_ip}"));
        assert!(out.rendered.contains("header_up X-Node de-fra-01"));
        assert!(out.rendered.contains("header_up X-Region eu-central"));
        assert!(
            out.rendered
                .contains("header x-amz-request-id {request_id}")
        );
        assert_eq!(out.unresolved, vec!["missing_var"]);
        assert_eq!(out.sha256.len(), 64);
    }

    #[test]
    fn pki_generates_valid_ca_client_and_node_bundles_with_bounded_validity() {
        let _ = crate::agent_client::ring_provider().install_default();
        let pki = PanelPki::generate().unwrap();
        let _client = AgentClient::from_pki(&pki).unwrap();

        // M-03: verify CA and leaf certs have bounded validity (NOT year 4096).
        let ca_meta = parse_cert_metadata(&pki.ca_cert_pem).unwrap();
        let ca_after = ca_meta.not_after.expect("CA not_after");
        let now = chrono::Utc::now();
        assert!(ca_after > now + chrono::Duration::days(365 * 9));
        assert!(ca_after < now + chrono::Duration::days(365 * 11));

        let (ip_bundle_b64, ip_sha) = pki.issue_node_cert().unwrap();
        assert_eq!(ip_sha.len(), 64);
        let ip_bundle: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(ip_bundle_b64).unwrap()).unwrap();
        assert_eq!(ip_bundle.ca_cert_pem, pki.ca_cert_pem);
        assert!(ip_bundle.server_cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(ip_bundle.server_key_pem.contains("BEGIN PRIVATE KEY"));

        // Verify NODE_CERT is completely decoupled from node name and host address.
        let node_sans = extract_cert_sans(&ip_bundle.server_cert_pem);
        assert_eq!(
            node_sans,
            vec![crate::pki::NODE_INTERNAL_SAN.to_owned()],
            "NODE_CERT must contain only fixed internal SAN"
        );

        let leaf_meta = parse_cert_metadata(&ip_bundle.server_cert_pem).unwrap();
        let leaf_after = leaf_meta.not_after.expect("leaf not_after");
        assert!(leaf_after > now + chrono::Duration::days(365));
        assert!(leaf_after < now + chrono::Duration::days(365 * 3));

        let dns_bundle_b64 = pki.issue_node_cert_bundle().unwrap();
        let dns_bundle: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(dns_bundle_b64).unwrap()).unwrap();
        assert!(dns_bundle.server_cert_pem.contains("BEGIN CERTIFICATE"));

        // Dummy validation cert helper preserves requested SANs without exposing real keys.
        let (dummy_crt, dummy_key) = generate_ephemeral_dummy_cert(&[
            "manual.pa.test".to_owned(),
            "*.example.com".to_owned(),
            "127.0.0.1".to_owned(),
        ])
        .unwrap();
        assert!(dummy_crt.contains("BEGIN CERTIFICATE"));
        assert!(dummy_key.contains("BEGIN PRIVATE KEY"));
        let extracted = extract_cert_sans(&dummy_crt);
        assert!(extracted.contains(&"manual.pa.test".to_owned()));
        assert!(extracted.contains(&"*.example.com".to_owned()));
        assert!(extracted.contains(&"127.0.0.1".to_owned()));
    }

    #[test]
    fn m03_pinned_cert_verifier_accepts_matching_and_rejects_rotated_cert() {
        let provider = Arc::new(crate::agent_client::ring_provider());
        let pki = PanelPki::generate().unwrap();
        let (b1, sha1) = pki.issue_node_cert().unwrap();
        let (b2, sha2) = pki.issue_node_cert().unwrap();
        assert_ne!(sha1, sha2);

        let bundle1: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(b1).unwrap()).unwrap();
        let bundle2: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(b2).unwrap()).unwrap();

        let ca_certs: Vec<CertificateDer<'static>> =
            CertificateDer::pem_slice_iter(pki.ca_cert_pem.as_bytes())
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
        let mut roots = RootCertStore::empty();
        roots.add_parsable_certificates(ca_certs);

        let web_pki: Arc<dyn ServerCertVerifier> =
            WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider)
                .build()
                .unwrap();

        let cert1 = CertificateDer::from_pem_slice(bundle1.server_cert_pem.as_bytes()).unwrap();
        let cert2 = CertificateDer::from_pem_slice(bundle2.server_cert_pem.as_bytes()).unwrap();
        let server_name = ServerName::try_from("127.0.0.1").unwrap();
        let now = UnixTime::now();

        // Verifier pinned to rotated cert2 accepts cert2 across ANY host IP or domain,
        // and strictly rejects cert1 (wrong pin) as well as certs from another CA.
        let verifier = PinnedServerCertVerifier::new(web_pki, sha2);
        for host in ["127.0.0.1", "10.164.0.28", "::1", "edge-moved.example.com"] {
            let sn = ServerName::try_from(host).unwrap();
            assert!(
                verifier
                    .verify_server_cert(&cert2, &[], &sn, &[], now)
                    .is_ok(),
                "pinned address-independent NODE_CERT should verify across host {host}"
            );
        }
        assert!(
            verifier
                .verify_server_cert(&cert1, &[], &server_name, &[], now)
                .is_err()
        );
        let foreign_pki = PanelPki::generate().unwrap();
        let (foreign_b64, _) = foreign_pki.issue_node_cert().unwrap();
        let foreign_bundle: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(foreign_b64).unwrap()).unwrap();
        let foreign_cert =
            CertificateDer::from_pem_slice(foreign_bundle.server_cert_pem.as_bytes()).unwrap();
        assert!(
            verifier
                .verify_server_cert(&foreign_cert, &[], &server_name, &[], now)
                .is_err()
        );
    }

    #[test]
    fn c01_jwt_secret_validation_and_token_version_roundtrip() {
        assert!(validate_jwt_secret("").is_err());
        assert!(validate_jwt_secret("short-secret").is_err());
        assert!(validate_jwt_secret("replace-with-32-byte-random-hex").is_err());
        assert!(validate_jwt_secret("change-me-in-env-please-32-bytes-long").is_err());
        assert!(validate_jwt_secret("changeme-super-long-secret-value-1234").is_err());

        let strong = "0123456789abcdef0123456789abcdef";
        assert_eq!(validate_jwt_secret(strong).unwrap(), strong);

        let hash = hash_password("super-secret-password").unwrap();
        assert!(verify_password("super-secret-password", &hash));
        assert!(!verify_password("wrong-password", &hash));

        let id = Uuid::new_v4();
        let token = issue_jwt(strong, id, "admin", "admin", 3).unwrap();
        let user = decode_jwt(strong, &token).unwrap();
        assert_eq!(user.id, id);
        assert_eq!(user.username, "admin");
        assert_eq!(user.ver, 3);
        assert!(decode_jwt("other-secret-key-other-secret-key", &token).is_err());
    }

    #[tokio::test]
    async fn h01_async_argon2_dummy_hash_and_login_rate_limiter() {
        let hash = hash_password_async("strong-password-123".to_owned())
            .await
            .unwrap();
        assert!(verify_password_async("strong-password-123".to_owned(), hash.clone()).await);
        assert!(!verify_password_async("wrong-password".to_owned(), hash).await);
        assert!(
            !verify_password_async("anything".to_owned(), dummy_password_hash().to_owned()).await
        );

        let limiter = LoginRateLimiter::new(2);
        let ip1: IpAddr = "10.0.0.1".parse().unwrap();
        let ip2: IpAddr = "10.0.0.2".parse().unwrap();
        assert!(limiter.check_and_record(ip1).is_ok());
        assert!(limiter.check_and_record(ip1).is_ok());
        assert!(limiter.check_and_record(ip1).is_err());
        // Different IP has an independent bucket.
        assert!(limiter.check_and_record(ip2).is_ok());
    }

    #[test]
    fn h03_secret_cipher_hkdf_aad_and_legacy_v1_fallback() {
        let ca_seed = "test-ca-key-seed";
        let cipher = SecretCipher::from_master_key_and_fallback(
            Some("external-master-key-32-bytes-minimum-123456"),
            ca_seed,
        );
        let aad = b"managed_file:550e8400-e29b-41d4-a716-446655440000";
        let enc = cipher
            .encrypt_with_aad("cf_secret_token_123456", aad)
            .unwrap();
        assert!(enc.starts_with("v2:"));
        assert_ne!(enc, "cf_secret_token_123456");
        assert_eq!(
            cipher.decrypt_with_aad(&enc, aad).unwrap(),
            "cf_secret_token_123456"
        );
        // Transplanting ciphertext to another row's AAD must fail.
        assert!(
            cipher
                .decrypt_with_aad(&enc, b"managed_file:other")
                .is_err()
        );
        // A cipher without the master key cannot decrypt master-key-encrypted v2 rows.
        let ca_only = SecretCipher::from_seed(ca_seed);
        assert!(ca_only.decrypt_with_aad(&enc, aad).is_err());

        // Legacy v1 rows encrypted with the old CA-derived key still decrypt transparently.
        let legacy = ca_only.encrypt_legacy_v1("legacy_secret_value").unwrap();
        assert!(legacy.starts_with("v1:"));
        assert_eq!(
            cipher.decrypt_with_aad(&legacy, aad).unwrap(),
            "legacy_secret_value"
        );
        assert_eq!(mask_token("cf_secret_token_123456"), "••••3456");
    }

    #[test]
    fn h09_node_field_validation_blocks_injection_and_invalid_inputs() {
        assert!(validate_node_fields("eu-1", "10.164.0.9", 2222, "DE", "caddyfile").is_ok());
        assert!(
            validate_node_fields("eu-2", "node-1.example.com", 443, "eu-central", "json").is_ok()
        );
        assert!(validate_node_fields("v6", "::1", 2222, "", "caddyfile").is_ok());
        assert!(validate_node_fields("v6b", "[2001:db8::1]", 2222, "NL", "caddyfile").is_ok());

        // Invalid names / regions / ports / formats
        assert!(validate_node_fields("", "10.0.0.1", 2222, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "", 2222, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 0, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 99999, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 2222, "", "yaml").is_err());

        // Directive / quote / brace / newline injection in node.name or node.region
        assert!(
            validate_node_fields("n1\"\nrespond 200", "10.0.0.1", 2222, "", "caddyfile").is_err()
        );
        assert!(validate_node_fields("n1 { evil }", "10.0.0.1", 2222, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 2222, "DE\"}\n#", "caddyfile").is_err());
        assert!(validate_node_fields("-leading-dash", "10.0.0.1", 2222, "", "caddyfile").is_err());

        // URL / authority injection & metadata IP
        assert!(
            validate_node_fields("n1", "127.0.0.1:9100/metrics#", 2222, "", "caddyfile").is_err()
        );
        assert!(validate_node_fields("n1", "user@10.0.0.1", 2222, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "example.com:8443", 2222, "", "caddyfile").is_err());
        assert!(validate_node_fields("n1", "169.254.169.254", 2222, "", "caddyfile").is_err());
    }

    #[test]
    fn new1_double_option_deserialization_distinguishes_omitted_null_and_value() {
        let omitted: UpdateNodeReq = serde_json::from_str("{}").unwrap();
        assert_eq!(omitted.template_id, None);
        assert_eq!(omitted.override_body, None);

        let cleared: UpdateNodeReq =
            serde_json::from_str(r#"{"template_id": null, "override_body": null}"#).unwrap();
        assert_eq!(cleared.template_id, Some(None));
        assert_eq!(cleared.override_body, Some(None));

        let tid = Uuid::new_v4();
        let set: UpdateNodeReq = serde_json::from_str(&format!(
            r#"{{"template_id": "{tid}", "override_body": ":80 {{}}"}}"#
        ))
        .unwrap();
        assert_eq!(set.template_id, Some(Some(tid)));
        assert_eq!(set.override_body, Some(Some(":80 {}".to_owned())));

        let cert_omitted: UpdateCertificateReq = serde_json::from_str("{}").unwrap();
        assert_eq!(cert_omitted.provider_id, None);

        let cert_cleared: UpdateCertificateReq =
            serde_json::from_str(r#"{"provider_id": null}"#).unwrap();
        assert_eq!(cert_cleared.provider_id, Some(None));
    }

    #[test]
    fn m02_csrf_origin_matching() {
        assert!(origin_matches_host(
            "http://10.164.0.8:3000",
            "10.164.0.8:3000"
        ));
        assert!(origin_matches_host(
            "https://panel.example.com",
            "panel.example.com"
        ));
        assert!(origin_matches_host(
            "https://panel.example.com",
            "panel.example.com:443"
        ));
        assert!(origin_matches_host(
            "https://panel.example.com/nodes",
            "panel.example.com"
        ));
        assert!(!origin_matches_host(
            "https://evil.example.com",
            "panel.example.com"
        ));
        assert!(!origin_matches_host("null", "panel.example.com"));
        assert!(!origin_matches_host(
            "http://10.164.0.8:9999",
            "10.164.0.8:3000"
        ));
    }

    #[test]
    fn bootstrap_password_is_random_and_unambiguous() {
        let p1 = crate::auth::generate_bootstrap_password();
        let p2 = crate::auth::generate_bootstrap_password();
        assert_eq!(p1.len(), 24);
        assert_eq!(p2.len(), 24);
        assert_ne!(p1, p2);
        assert!(p1.chars().all(|c| c.is_ascii_alphanumeric()));
        assert!(!p1.contains(['0', 'O', 'I', 'l', '1']));
    }

    #[test]
    fn node_compose_yaml_embeds_port_cert_and_host_network_with_unix_metrics() {
        let yaml = crate::api::build_node_compose_yaml(9481, "TEST_BASE64_CERT==", "caddyfile");
        assert!(yaml.contains(crate::api::DEFAULT_RADDY_IMAGE));
        assert!(yaml.contains(crate::api::DEFAULT_AGENT_IMAGE));
        assert!(yaml.contains("ghcr.io/raddyserver/raddy:v0.6.1"));
        assert!(yaml.contains("ghcr.io/raddyserver/agent:v0.1.0-rc.9"));
        assert!(yaml.contains("AGENT_PORT: \"9481\""));
        assert!(yaml.contains("NODE_CERT: \"TEST_BASE64_CERT==\""));
        assert!(!yaml.contains("init:"));
        assert_eq!(yaml.matches("network_mode: host").count(), 2);
        assert_eq!(yaml.matches("soft: 1000000").count(), 2);
        assert_eq!(yaml.matches("hard: 1000000").count(), 2);
        assert_eq!(yaml.matches("max-size: \"10m\"").count(), 2);
        assert!(yaml.contains("pid: \"service:raddy\""));

        let json_yaml = crate::api::build_node_compose_yaml(9481, "TEST_BASE64_CERT==", "json");
        assert!(json_yaml.contains("RADDY_CONFIG_PATH: /etc/raddy/raddy.json"));
        assert!(json_yaml.contains("--config\", \"/etc/raddy/raddy.json"));
        assert!(!json_yaml.contains("init:"));
    }

    #[test]
    fn dedup_uuids_preserves_order_and_drops_duplicates() {
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let c = Uuid::new_v4();
        assert_eq!(crate::api::dedup_uuids(&[b, a, b, c, a]), vec![b, a, c]);
        assert!(crate::api::dedup_uuids(&[]).is_empty());
    }

    #[test]
    fn issue07_file_kind_inference_and_validation() {
        use crate::api::{infer_file_kind, resolve_file_kind};

        assert_eq!(infer_file_kind("tls/manual.key", None), "tls_key");
        assert_eq!(
            infer_file_kind("secrets/k.txt", Some("-----BEGIN PRIVATE KEY-----\nabc")),
            "tls_key"
        );
        assert_eq!(infer_file_kind("tls/manual.crt", None), "tls_cert");
        assert_eq!(
            infer_file_kind("certs/fullchain.pem", Some("-----BEGIN CERTIFICATE-----")),
            "tls_cert"
        );
        assert_eq!(infer_file_kind("edge-waf.rules", None), "waf_rules");
        assert_eq!(infer_file_kind("cloudflare-ips.txt", None), "cidr_list");
        assert_eq!(infer_file_kind("snippets/headers.conf", None), "snippet");

        assert_eq!(
            resolve_file_kind("", "tls/site.key", None).unwrap(),
            "tls_key"
        );
        assert_eq!(
            resolve_file_kind("snippet", "tls/site.key", None).unwrap(),
            "snippet"
        );
        assert!(resolve_file_kind("invalid_kind", "a.txt", None).is_err());
    }

    #[test]
    fn issue10_json_template_renderer_escapes_strings_and_types_bare_values() {
        use crate::template::{render_config_for_format, render_json_for_validation_preview};

        let raw = r#"{
  "http_addr": {{listen}},
  "workers": {{workers}},
  "debug": {{debug}},
  "banner": "node={{node.name}} msg={{greeting}}"
}"#;
        let rendered = render_config_for_format(
            "json",
            raw,
            "eu-fra-1",
            "10.0.0.5",
            "DE",
            Some(&json!({ "listen": ":8080", "workers": "4", "debug": "false" })),
            &json!({ "greeting": "hi \"world\"\nline2" }),
        );
        assert!(rendered.unresolved.is_empty());
        let parsed: serde_json::Value = serde_json::from_str(&rendered.rendered).unwrap();
        assert_eq!(parsed["http_addr"], ":8080");
        assert_eq!(parsed["workers"], 4);
        assert_eq!(parsed["debug"], false);
        assert_eq!(parsed["banner"], "node=eu-fra-1 msg=hi \"world\"\nline2");

        // Validation preview substitutes dummy valid JSON tokens for unresolved variables while still reporting them.
        let preview = render_json_for_validation_preview(
            raw,
            "preview-node",
            "127.0.0.1",
            "DE",
            None,
            &json!({}),
        );
        assert_eq!(
            preview.unresolved,
            vec!["debug", "greeting", "listen", "workers"]
        );
        assert!(serde_json::from_str::<serde_json::Value>(&preview.rendered).is_ok());
    }

    #[test]
    fn issue11_trusted_proxy_ip_extraction_and_failed_only_rate_limiting() {
        use axum::http::{HeaderMap, HeaderValue};

        use crate::auth::{extract_client_ip, parse_trusted_proxies};

        let trusted =
            parse_trusted_proxies(&["127.0.0.1".to_owned(), "10.0.0.0/8".to_owned()]).unwrap();

        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.2.3.4, 198.51.100.42, 10.1.2.3"),
        );

        // Untrusted peer cannot spoof X-Forwarded-For!
        let untrusted_peer: IpAddr = "203.0.113.9".parse().unwrap();
        assert_eq!(
            extract_client_ip(untrusted_peer, &headers, &trusted),
            untrusted_peer
        );

        // Trusted reverse proxy selects right-most untrusted hop (198.51.100.42), ignoring spoofed 1.2.3.4!
        let trusted_peer: IpAddr = "127.0.0.1".parse().unwrap();
        let expected_client: IpAddr = "198.51.100.42".parse().unwrap();
        assert_eq!(
            extract_client_ip(trusted_peer, &headers, &trusted),
            expected_client
        );

        // Rate limiter: 25 valid logins in a row NEVER lock out the admin!
        let limiter = LoginRateLimiter::new(3);
        for _ in 0..25 {
            assert!(limiter.reserve(expected_client, "admin").is_ok());
            limiter.release_on_success(expected_client, "admin");
        }

        // 3 failed logins for "admin" trigger 429 on the 4th attempt for "admin",
        // while "ops" from the same NAT IP can still log in!
        assert!(limiter.reserve(expected_client, "admin").is_ok());
        assert!(limiter.reserve(expected_client, "admin").is_ok());
        assert!(limiter.reserve(expected_client, "admin").is_ok());
        assert!(limiter.reserve(expected_client, "admin").is_err());

        assert!(limiter.reserve(expected_client, "ops").is_ok());
        limiter.release_on_success(expected_client, "ops");
    }

    #[tokio::test]
    async fn issue09_and_31_csrf_http2_authority_cookie_rejection_and_csp_headers() {
        use axum::{Router, middleware, routing::post};

        let app = Router::new()
            .route("/mutate", post(|| async { "ok" }))
            .layer(middleware::from_fn(crate::auth::csrf_origin_guard))
            .layer(middleware::from_fn(crate::security_headers));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let origin = format!("http://{addr}");
        let cookie = format!("{}=test-jwt", crate::auth::SESSION_COOKIE);

        // 1. Cookie-authenticated mutation WITHOUT Origin/Referer must be rejected 403!
        let h1 = reqwest::Client::new();
        let resp_no_origin = h1
            .post(format!("http://{addr}/mutate"))
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(resp_no_origin.status(), reqwest::StatusCode::FORBIDDEN);
        assert_eq!(
            resp_no_origin
                .headers()
                .get("content-security-policy")
                .unwrap()
                .to_str()
                .unwrap(),
            crate::PANEL_CSP
        );

        // 2. Cookie-authenticated mutation over HTTP/2 (`h2c`, :authority without Host header) WITH same-origin Origin succeeds!
        let h2 = reqwest::Client::builder()
            .http2_prior_knowledge()
            .build()
            .unwrap();
        let resp_h2_ok = h2
            .post(format!("http://{addr}/mutate"))
            .header("Cookie", &cookie)
            .header("Origin", &origin)
            .send()
            .await
            .unwrap();
        assert_eq!(resp_h2_ok.status(), reqwest::StatusCode::OK);
        assert_eq!(resp_h2_ok.version(), reqwest::Version::HTTP_2);

        // 3. Cross-origin over HTTP/2 is rejected 403!
        let resp_h2_evil = h2
            .post(format!("http://{addr}/mutate"))
            .header("Cookie", &cookie)
            .header("Origin", "https://evil.example.com")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_h2_evil.status(), reqwest::StatusCode::FORBIDDEN);

        srv.abort();
    }

    #[tokio::test]
    async fn issue19_agent_bounded_response_cap_and_client_cert_rotation() {
        use axum::{Router, routing::get};

        use crate::agent_client::read_bounded_bytes;

        let pki = PanelPki::generate().unwrap();
        let s1 = pki.status_summary();
        assert!(s1.ok);
        let rotated = pki.with_rotated_client_cert().unwrap();
        let s2 = rotated.status_summary();
        assert!(s2.ok);
        assert_eq!(s1.ca_sha256, s2.ca_sha256);
        assert_ne!(s1.client_sha256, s2.client_sha256);
        assert!(AgentClient::from_pki(&rotated).is_ok());

        let app = Router::new()
            .route("/small", get(|| async { "hello" }))
            .route("/oversized", get(|| async { vec![b'x'; 16 * 1024] }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let http = reqwest::Client::new();
        let ok_resp = http
            .get(format!("http://{addr}/small"))
            .send()
            .await
            .unwrap();
        assert_eq!(read_bounded_bytes(ok_resp, 1024).await.unwrap(), b"hello");

        let big_resp = http
            .get(format!("http://{addr}/oversized"))
            .send()
            .await
            .unwrap();
        assert!(read_bounded_bytes(big_resp, 1024).await.is_err());

        srv.abort();
    }

    #[test]
    fn issue18_and_30_line_diff_bundle_hash_and_systemd_snippet() {
        use crate::{
            agent_client::AgentManagedFile,
            api::{build_agent_env_snippet, build_systemd_snippet, compute_payload_files_sha256},
            template::compute_line_diff,
        };

        let diff = compute_line_diff(
            ":80 {\n  respond \"v1\" 200\n}\n",
            ":80 {\n  respond \"v2\" 200\n}\n",
        );
        assert!(diff.has_changes);
        assert_eq!(diff.added_count, 1);
        assert_eq!(diff.removed_count, 1);

        let h1 = compute_payload_files_sha256(&[
            AgentManagedFile {
                rel_path: "b.txt".into(),
                content: "2".into(),
                is_secret: false,
            },
            AgentManagedFile {
                rel_path: "a.txt".into(),
                content: "1".into(),
                is_secret: true,
            },
        ]);
        let h2 = compute_payload_files_sha256(&[
            AgentManagedFile {
                rel_path: "a.txt".into(),
                content: "1".into(),
                is_secret: true,
            },
            AgentManagedFile {
                rel_path: "b.txt".into(),
                content: "2".into(),
                is_secret: false,
            },
        ]);
        assert_eq!(h1, h2);

        let env_snip = build_agent_env_snippet(8481, "CERT==", "caddyfile");
        assert!(!env_snip.contains("\nRADDY_METRICS_URL="));
        let sys_snip = build_systemd_snippet(8481, "CERT==", "json");
        assert!(sys_snip.contains("User=raddy"));
        assert!(sys_snip.contains("RADDY_CONFIG_PATH=/etc/raddy/raddy.json"));
        assert!(sys_snip.contains("systemctl enable --now raddy-agent.service"));
    }

    #[test]
    fn self_signed_certificates_and_starter_templates_work_without_acme_provider() {
        use x509_parser::pem::parse_x509_pem;

        use crate::{
            acme::issue_self_signed_certificate,
            api::{
                DEFAULT_STARTER_CADDYFILE, DEFAULT_STARTER_JSON, normalize_and_validate_cert_sans,
            },
        };

        // Starter templates match minimal `:80` "Hello world from Raddy!" specification.
        assert_eq!(
            DEFAULT_STARTER_CADDYFILE,
            ":80 {\n    respond \"Hello world from Raddy!\"\n}\n"
        );
        let starter_json: serde_json::Value = serde_json::from_str(DEFAULT_STARTER_JSON).unwrap();
        assert_eq!(
            starter_json["sites"][0]["responses"][0]["body"],
            "Hello world from Raddy!"
        );

        // ACME mode rejects IP literals and single-label hosts; Self-Signed mode accepts them.
        assert!(normalize_and_validate_cert_sans(&["10.0.0.5".into()], false).is_err());
        assert!(normalize_and_validate_cert_sans(&["localhost".into()], false).is_err());
        let sans = normalize_and_validate_cert_sans(
            &[
                "Edge.Internal.".into(),
                "*.edge.internal".into(),
                "10.0.0.5".into(),
                "[::1]".into(),
                "localhost".into(),
            ],
            true,
        )
        .unwrap();
        assert_eq!(
            sans,
            vec![
                "edge.internal",
                "*.edge.internal",
                "10.0.0.5",
                "::1",
                "localhost"
            ]
        );

        // Self-signed certificate is CA:FALSE with DigitalSignature + ServerAuth and all SANs.
        let issued = issue_self_signed_certificate(&sans, 90).unwrap();
        assert_eq!(issued.issuer, "Self-Signed (ECDSA P-256)");
        assert_eq!(issued.sha256.len(), 64);
        assert!(issued.key_pem.contains("BEGIN PRIVATE KEY"));

        let (_, pem) = parse_x509_pem(issued.cert_pem.as_bytes()).unwrap();
        let x509 = pem.parse_x509().unwrap();
        assert!(!x509.is_ca(), "self-signed TLS leaf must have CA:FALSE");
        let extracted = extract_cert_sans(&issued.cert_pem);
        for expected in &sans {
            assert!(
                extracted.contains(expected),
                "missing SAN {expected} in {extracted:?}"
            );
        }
    }

    #[test]
    fn mcp_api_token_generation_and_tool_catalog_invariants() {
        use crate::{
            auth::{API_TOKEN_PREFIX_TAG, generate_api_token},
            mcp::{ToolScope, classify_tool, normalize_mcp_endpoint_url, tool_definitions},
            template::sha256_str,
        };

        let (tok1, pre1, sha1) = generate_api_token();
        let (tok2, pre2, sha2) = generate_api_token();
        assert!(tok1.starts_with(API_TOKEN_PREFIX_TAG));
        assert_eq!(tok1.len(), 68);
        assert_eq!(pre1, &tok1[..12]);
        assert_eq!(sha1, sha256_str(&tok1));
        assert_ne!(tok1, tok2);
        assert_ne!(pre1, pre2);
        assert_ne!(sha1, sha2);

        assert_eq!(
            normalize_mcp_endpoint_url("https://panel.example.com/"),
            "https://panel.example.com/api/v1/mcp"
        );
        assert_eq!(
            normalize_mcp_endpoint_url("http://127.0.0.1:8480/api/v1/mcp"),
            "http://127.0.0.1:8480/api/v1/mcp"
        );
        assert_eq!(
            normalize_mcp_endpoint_url("http://127.0.0.1:8480/mcp/"),
            "http://127.0.0.1:8480/mcp"
        );

        let defs = tool_definitions();
        assert_eq!(defs.len(), 43);
        let mut read_count = 0usize;
        let mut admin_count = 0usize;
        let mut seen_names = std::collections::HashSet::new();

        for def in &defs {
            let name = def["name"].as_str().expect("tool name");
            assert!(seen_names.insert(name), "duplicate MCP tool name: {name}");
            assert!(
                !def["description"].as_str().unwrap_or("").is_empty(),
                "missing description on {name}"
            );
            let schema = &def["inputSchema"];
            assert_eq!(schema["type"], "object", "schema type on {name}");
            assert!(
                schema["properties"].is_object(),
                "properties object on {name}"
            );
            assert_eq!(
                schema["additionalProperties"], false,
                "additionalProperties:false on {name}"
            );

            let ann = &def["annotations"];
            let ro = ann["readOnlyHint"].as_bool().expect("readOnlyHint");
            let scope = classify_tool(name).expect("classified tool");
            match scope {
                ToolScope::Read => {
                    assert!(ro, "Read-scoped tool {name} must have readOnlyHint=true");
                    read_count += 1;
                }
                ToolScope::Admin => {
                    assert!(!ro, "Admin-scoped tool {name} must have readOnlyHint=false");
                    admin_count += 1;
                }
            }
        }
        assert_eq!(read_count, 20);
        assert_eq!(admin_count, 23);
        assert_eq!(classify_tool("nonexistent_tool"), None);
    }

    #[test]
    fn phase8_restart_safe_deltas_percentiles_and_site_rates() {
        use crate::stats::{
            StatsRange, estimate_histogram_quantile_ms, normalize_latency_buckets,
            process_polled_metrics, safe_counter_delta,
        };
        use chrono::{TimeZone, Utc};
        use serde_json::json;

        // 1. Restart-safe counter delta: never spikes when uptime drops or counter resets
        assert_eq!(safe_counter_delta(150, 100, Some(60), Some(50)), 50);
        assert_eq!(safe_counter_delta(12, 999_999, Some(5), Some(3600)), 0);
        // Even if new process counter already surpassed previous counter, uptime drop catches restart!
        assert_eq!(safe_counter_delta(500, 100, Some(10), Some(3600)), 0);

        // 2. Histogram normalization & percentile interpolation
        let interval_b = [30, 10, 8, 2, 0, 0, 0];
        assert_eq!(normalize_latency_buckets(interval_b, 50), interval_b);
        let p50 = estimate_histogram_quantile_ms(interval_b, 0.50);
        let p95 = estimate_histogram_quantile_ms(interval_b, 0.95);
        assert!((0.8..=0.9).contains(&p50), "unexpected p50: {p50}");
        assert!((18.0..=25.0).contains(&p95), "unexpected p95: {p95}");

        // Cumulative le_* representation also normalizes cleanly
        let cumulative_b = [30, 40, 48, 50, 50, 50, 0];
        assert_eq!(normalize_latency_buckets(cumulative_b, 50), interval_b);

        // 3. Full poller delta + live rate injection (with per-site & L4 stream telemetry)
        let t0 = Utc.with_ymd_and_hms(2026, 12, 21, 12, 0, 0).unwrap();
        let t1 = Utc.with_ymd_and_hms(2026, 12, 21, 12, 0, 10).unwrap();
        let t2 = Utc.with_ymd_and_hms(2026, 12, 21, 12, 0, 20).unwrap();

        let mut p0 = json!({
            "host": { "cpu_usage_percent": 12.5, "memory_used_bytes": 1000, "memory_total_bytes": 4000, "host_uptime_secs": 1000 },
            "raddy": {
                "uptime_seconds": 500,
                "http_requests": { "2xx": 100, "3xx": 0, "4xx": 5, "5xx": 1 },
                "http_bytes_in_total": 10_000,
                "http_bytes_out_total": 50_000,
                "stream": { "connections": 10, "bytes_in": 20_000, "bytes_out": 40_000 },
                "sites": [{
                    "site": "edge.example.com",
                    "tls": true,
                    "active_requests": 2,
                    "requests": { "2xx": 100, "3xx": 0, "4xx": 5, "5xx": 1 },
                    "bytes_in": 10_000,
                    "bytes_out": 50_000,
                    "upstream_errors": 0,
                    "rate_limited": 0,
                    "waf_blocked": 0,
                    "duration_micros_sum": 100_000,
                    "duration_count": 100,
                    "latency_buckets_ms": { "le_1": 80, "le_5": 15, "le_25": 5, "le_100": 0, "le_500": 0, "le_2000": 0, "gt_2000": 0 }
                }],
                "streams": [{
                    "listener": "0.0.0.0:9443",
                    "sni": "vpn.example.com",
                    "mode": "tls_passthrough",
                    "active_conns": 3,
                    "total_conns": 10,
                    "bytes_in": 20_000,
                    "bytes_out": 40_000,
                    "dial_errors": 0
                }]
            }
        });
        let b0 = process_polled_metrics(&mut p0, None, t0);
        assert_eq!(b0.node.req_2xx, 0, "baseline poll must not spike counters");

        let mut p1 = json!({
            "host": { "cpu_usage_percent": 18.0, "memory_used_bytes": 1200, "memory_total_bytes": 4000, "host_uptime_secs": 1010 },
            "raddy": {
                "uptime_seconds": 510,
                "http_requests": { "2xx": 200, "3xx": 0, "4xx": 15, "5xx": 6 },
                "http_bytes_in_total": 30_000,
                "http_bytes_out_total": 150_000,
                "stream": { "connections": 15, "bytes_in": 70_000, "bytes_out": 140_000 },
                "sites": [{
                    "site": "edge.example.com",
                    "tls": true,
                    "active_requests": 4,
                    "requests": { "2xx": 200, "3xx": 0, "4xx": 15, "5xx": 6 },
                    "bytes_in": 30_000,
                    "bytes_out": 150_000,
                    "upstream_errors": 1,
                    "rate_limited": 2,
                    "waf_blocked": 1,
                    "duration_micros_sum": 330_000,
                    "duration_count": 215,
                    "latency_buckets_ms": { "le_1": 160, "le_5": 45, "le_25": 10, "le_100": 0, "le_500": 0, "le_2000": 0, "gt_2000": 0 }
                }],
                "streams": [{
                    "listener": "0.0.0.0:9443",
                    "sni": "vpn.example.com",
                    "mode": "tls_passthrough",
                    "active_conns": 4,
                    "total_conns": 15,
                    "bytes_in": 70_000,
                    "bytes_out": 140_000,
                    "dial_errors": 1
                }]
            }
        });
        let b1 = process_polled_metrics(&mut p1, Some((Some(t0), Some(p0))), t1);
        assert_eq!(b1.node.req_2xx, 100);
        assert_eq!(b1.node.req_4xx, 10);
        assert_eq!(b1.node.req_5xx, 5);
        assert_eq!(b1.node.http_bytes_in, 20_000);
        assert_eq!(b1.node.http_bytes_out, 100_000);
        assert_eq!(p1["rates"]["http_rps"], 11.5);
        assert_eq!(p1["rates"]["http_rx_bps"], 2_000);
        assert_eq!(p1["rates"]["http_tx_bps"], 10_000);
        assert_eq!(p1["raddy"]["sites"][0]["rps"], 11.5);
        assert_eq!(p1["raddy"]["sites"][0]["avg_ms"], 2.0);

        // Simulate Raddy restart at t2 (`uptime_seconds` drops 510 -> 4): zero spike!
        let mut p2 = json!({
            "host": { "cpu_usage_percent": 9.0, "memory_used_bytes": 1100, "memory_total_bytes": 4000, "host_uptime_secs": 1020 },
            "raddy": {
                "uptime_seconds": 4,
                "http_requests": { "2xx": 8, "3xx": 0, "4xx": 0, "5xx": 0 },
                "http_bytes_in_total": 1024,
                "http_bytes_out_total": 4096,
                "stream": { "connections": 1, "bytes_in": 500, "bytes_out": 900 }
            }
        });
        let b2 = process_polled_metrics(&mut p2, Some((Some(t1), Some(p1))), t2);
        assert_eq!(b2.node.req_2xx, 0);
        assert_eq!(b2.node.http_bytes_out, 0);
        assert_eq!(b2.node.stream_bytes_out, 0);

        assert_eq!(StatsRange::parse(Some("6h")).unwrap().bucket_count(), 72);
        assert!(StatsRange::parse(Some("99y")).is_err());
    }

    #[test]
    fn phase10_flexible_stats_time_windows_and_granularity() {
        use crate::stats::{ResolvedStatsWindow, StatsQuery, parse_duration_range};
        use chrono::{Duration, TimeZone, Utc};

        let now = Utc.with_ymd_and_hms(2026, 12, 21, 16, 0, 0).unwrap();

        // 1. All 13 presets + arbitrary Nm / Nh / Nd + [1m .. 90d] clamping
        for preset in [
            "5m", "15m", "30m", "1h", "3h", "6h", "12h", "24h", "2d", "7d", "14d", "30d", "90d",
        ] {
            let q = StatsQuery {
                range: Some(preset.into()),
                ..Default::default()
            };
            let w = ResolvedStatsWindow::resolve(&q, now).expect(preset);
            assert_eq!(w.range_label, preset);
            assert!(
                (5..=120).contains(&w.bucket_count),
                "{preset} bucket_count={} outside 5..=120",
                w.bucket_count
            );
        }

        assert_eq!(
            parse_duration_range(Some("45m")).unwrap(),
            (45 * 60, "45m".into())
        );
        assert_eq!(
            parse_duration_range(Some("4h")).unwrap(),
            (4 * 3600, "4h".into())
        );
        assert_eq!(
            parse_duration_range(Some("10d")).unwrap(),
            (10 * 86_400, "10d".into())
        );
        assert_eq!(parse_duration_range(Some("0m")).unwrap(), (60, "1m".into()));
        assert_eq!(
            parse_duration_range(Some("365d")).unwrap(),
            (90 * 86_400, "90d".into())
        );
        assert!(parse_duration_range(Some("invalid")).is_err());
        assert!(parse_duration_range(Some("-5m")).is_err());

        // 2. Explicit ISO-8601 UTC from/to takes precedence over range
        let q_custom = StatsQuery {
            range: Some("7d".into()),
            from: Some("2026-12-20T14:00:00Z".into()),
            to: Some("2026-12-20T17:30:00Z".into()),
            ..Default::default()
        };
        let w_custom = ResolvedStatsWindow::resolve(&q_custom, now).unwrap();
        assert_eq!(w_custom.range_label, "custom");
        assert_eq!(w_custom.granularity, "1m"); // <= 48h and within recent 48h
        assert_eq!(w_custom.span_secs, 3 * 3600 + 30 * 60);
        assert_eq!(w_custom.bucket_secs, 120);
        assert_eq!(w_custom.bucket_count, 105);

        // 3. `from` alone defaults `to = now`
        let q_from_only = StatsQuery {
            from: Some("2026-12-21T15:15:00Z".into()),
            ..Default::default()
        };
        let w_from_only = ResolvedStatsWindow::resolve(&q_from_only, now).unwrap();
        assert_eq!(w_from_only.to, now);
        assert_eq!(w_from_only.span_secs, 45 * 60);
        assert_eq!(w_from_only.granularity, "1m");

        // 4. Granularity switches to '1h' when span > 48h OR when historical `from < now - 48h`
        let w_2d = ResolvedStatsWindow::resolve(
            &StatsQuery {
                range: Some("2d".into()),
                ..Default::default()
            },
            now,
        )
        .unwrap();
        assert_eq!(w_2d.granularity, "1m");

        let w_7d = ResolvedStatsWindow::resolve(
            &StatsQuery {
                range: Some("7d".into()),
                ..Default::default()
            },
            now,
        )
        .unwrap();
        assert_eq!(w_7d.granularity, "1h");

        // Short 2-hour window 4 days ago (`from < now - 48h`) -> must use '1h' buckets!
        let old_from = (now - Duration::days(4)).to_rfc3339();
        let old_to = (now - Duration::days(4) + Duration::hours(2)).to_rfc3339();
        let w_old = ResolvedStatsWindow::resolve(
            &StatsQuery {
                from: Some(old_from),
                to: Some(old_to),
                ..Default::default()
            },
            now,
        )
        .unwrap();
        assert_eq!(w_old.granularity, "1h");
        assert_eq!(w_old.bucket_secs, 3600);

        // 5. Validation errors: `from >= to`, `> 90d`, and malformed ISO timestamps
        assert!(
            ResolvedStatsWindow::resolve(
                &StatsQuery {
                    from: Some("2026-12-20T18:00:00Z".into()),
                    to: Some("2026-12-20T14:00:00Z".into()),
                    ..Default::default()
                },
                now,
            )
            .is_err()
        );
        assert!(
            ResolvedStatsWindow::resolve(
                &StatsQuery {
                    from: Some("2026-12-20T18:00:00Z".into()),
                    to: Some("2026-12-20T18:00:00Z".into()),
                    ..Default::default()
                },
                now,
            )
            .is_err()
        );
        assert!(
            ResolvedStatsWindow::resolve(
                &StatsQuery {
                    from: Some((now - Duration::days(95)).to_rfc3339()),
                    to: Some(now.to_rfc3339()),
                    ..Default::default()
                },
                now,
            )
            .is_err()
        );
        assert!(
            ResolvedStatsWindow::resolve(
                &StatsQuery {
                    from: Some("not-a-timestamp".into()),
                    ..Default::default()
                },
                now,
            )
            .is_err()
        );
    }

    #[test]
    fn four_layer_variable_cascade_and_secret_diff_redaction() {
        use crate::template::{
            NodeBuiltinVars, SECRET_VAR_MASK, VarLayerSource, compute_line_diff,
            redact_secrets_in_diff, render_config_with_vars, resolve_layered_vars,
        };
        use serde_json::json;
        use std::collections::BTreeMap;

        let mut global_vars = BTreeMap::new();
        global_vars.insert("only_global".into(), ("g_val".into(), false));
        global_vars.insert("global_secret".into(), ("S3CR3T_GLOBAL_TOKEN".into(), true));
        global_vars.insert("tier".into(), ("from_global".into(), false));
        global_vars.insert("region_upstream".into(), ("from_global".into(), false));
        global_vars.insert("edge_port".into(), ("8000".into(), false));

        let profile_defaults = json!({
            "tier": "from_profile",
            "region_upstream": "from_profile",
            "edge_port": "8080",
        });

        let mut group_vars = BTreeMap::new();
        group_vars.insert("region_upstream".into(), ("from_group".into(), false));
        group_vars.insert("edge_port".into(), ("8443".into(), false));
        group_vars.insert("group_secret".into(), ("GROUP_KEY_XYZ987".into(), true));

        let node_vars = json!({
            "edge_port": "9443",
            "node.group": "shadow_attempt_ignored",
        });

        let tpl = ":{{edge_port}} {\n  header X-Global {{only_global}}\n  header X-Tier {{tier}}\n  header X-Up {{region_upstream}}\n  header X-Group {{node.group}}\n  header X-GSec {{global_secret}}\n  header X-KSec {{group_secret}}\n  header X-Miss {{missing_var}}\n}\n";

        let res = resolve_layered_vars(
            Some(tpl),
            &global_vars,
            Some(&profile_defaults),
            Some(&group_vars),
            &node_vars,
            NodeBuiltinVars {
                name: "nl-edge-1",
                host: "10.0.0.2",
                region: "NL",
                group: "eu-prod",
            },
        );

        assert_eq!(res.unresolved_vars, vec!["missing_var".to_string()]);
        assert_eq!(
            res.real_vars.get("only_global").map(String::as_str),
            Some("g_val")
        );
        assert_eq!(
            res.real_vars.get("tier").map(String::as_str),
            Some("from_profile")
        );
        assert_eq!(
            res.real_vars.get("region_upstream").map(String::as_str),
            Some("from_group")
        );
        assert_eq!(
            res.real_vars.get("edge_port").map(String::as_str),
            Some("9443")
        );
        assert_eq!(
            res.real_vars.get("node.group").map(String::as_str),
            Some("eu-prod")
        );

        // Verify effective entries mask secrets and record overridden layers accurately
        let by_key: BTreeMap<&str, _> = res.effective.iter().map(|e| (e.key.as_str(), e)).collect();
        assert_eq!(by_key["global_secret"].value, SECRET_VAR_MASK);
        assert!(by_key["global_secret"].is_secret);
        assert_eq!(by_key["group_secret"].value, SECRET_VAR_MASK);
        assert_eq!(by_key["edge_port"].source, VarLayerSource::Node);
        assert_eq!(
            by_key["edge_port"].overridden_sources,
            vec![
                VarLayerSource::Global,
                VarLayerSource::Profile,
                VarLayerSource::Group
            ]
        );
        assert_eq!(by_key["node.group"].source, VarLayerSource::Builtin);

        // Verify Caddyfile + JSON rendering use real decrypted values while diff redacts secrets!
        let rendered_cf = render_config_with_vars("caddyfile", tpl, &res.real_vars, false);
        assert!(rendered_cf.rendered.contains("S3CR3T_GLOBAL_TOKEN"));
        assert!(rendered_cf.rendered.contains("GROUP_KEY_XYZ987"));
        assert!(rendered_cf.rendered.contains("header X-Group eu-prod"));

        let mut diff = compute_line_diff(":80 {\n}\n", &rendered_cf.rendered);
        redact_secrets_in_diff(&mut diff, &res.secret_values);
        let serialized_diff = serde_json::to_string(&diff).unwrap();
        assert!(!serialized_diff.contains("S3CR3T_GLOBAL_TOKEN"));
        assert!(!serialized_diff.contains("GROUP_KEY_XYZ987"));
        assert!(serialized_diff.contains(SECRET_VAR_MASK));

        let json_tpl =
            r#"{"port": {{edge_port}}, "group": "{{node.group}}", "tok": "{{global_secret}}"}"#;
        let rendered_json = render_config_with_vars("json", json_tpl, &res.real_vars, false);
        let parsed: serde_json::Value = serde_json::from_str(&rendered_json.rendered).unwrap();
        assert_eq!(parsed["port"], 9443);
        assert_eq!(parsed["group"], "eu-prod");
        assert_eq!(parsed["tok"], "S3CR3T_GLOBAL_TOKEN");
    }

    #[test]
    fn v061_tmp_prefix_stripping_and_mcp_reference_parity() {
        let raw_dir = std::path::Path::new("/tmp/rpv-0123456789abcdef");
        let canon_dir = std::path::Path::new("/private/tmp/rpv-0123456789abcdef");
        let diag = "error: /private/tmp/rpv-0123456789abcdef/Raddyfile:12:5: invalid directive\n/tmp/rpv-0123456789abcdef/managed/rules.conf";
        let stripped = crate::api::strip_validation_tmp_prefixes(diag, raw_dir, Some(canon_dir));
        assert_eq!(
            stripped,
            "error: Raddyfile:12:5: invalid directive\nmanaged/rules.conf"
        );

        let mcp_ref = crate::mcp::RADDY_SYNTAX_REFERENCE_MD;
        assert!(!mcp_ref.contains("default_sni_catchall"));
        assert!(!mcp_ref.contains("real_ip_header"));
        assert!(!mcp_ref.contains("bridge_probe off"));
        assert!(mcp_ref.contains("client_ip_headers CF-Connecting-IP"));
        assert!(mcp_ref.contains("bind unix//run/raddy/https-edge.sock|0660"));
        assert!(mcp_ref.contains("\"unix_listen\""));
    }
}
