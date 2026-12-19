pub mod acme;
pub mod agent_client;
pub mod api;
pub mod auth;
pub mod config;
pub mod crypto;
pub mod models;
pub mod pki;
pub mod poller;
pub mod template;
pub mod ui;

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use anyhow::{Context, Result};
use axum::{
    body::Body,
    extract::DefaultBodyLimit,
    http::{
        HeaderValue, Request,
        header::{REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS},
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
        LoginRateLimiter, bootstrap_admin_if_configured, csrf_origin_guard, dummy_password_hash,
        validate_jwt_secret,
    },
    config::PanelConfig,
    crypto::SecretCipher,
    pki::PanelPki,
};

pub struct AppState {
    pub config: PanelConfig,
    pub db: sqlx::PgPool,
    pub pki: PanelPki,
    pub agent: AgentClient,
    pub cipher: SecretCipher,
    pub jwt_secret: String,
    pub login_limiter: LoginRateLimiter,
    deploy_locks: Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>,
}

impl AppState {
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
}

async fn security_headers(req: Request<Body>, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    resp
}

pub async fn run(config: PanelConfig) -> Result<()> {
    let _ = crate::agent_client::ring_provider().install_default();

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

    let pki = PanelPki::load_or_create(&db).await?;
    let cipher = SecretCipher::from_master_key_and_fallback(
        config.panel_master_key.as_deref(),
        &pki.ca_key_pem,
    );
    let agent = AgentClient::from_pki(&pki)?;
    let login_limiter = LoginRateLimiter::new(config.login_rate_limit_per_min);

    let listen = config.listen;
    let state = Arc::new(AppState {
        config,
        db,
        pki,
        agent,
        cipher,
        jwt_secret,
        login_limiter,
        deploy_locks: Mutex::new(HashMap::new()),
    });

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

        let (ip_bundle_b64, ip_sha) = pki.issue_node_cert("node-1", "127.0.0.1").unwrap();
        assert_eq!(ip_sha.len(), 64);
        let ip_bundle: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(ip_bundle_b64).unwrap()).unwrap();
        assert_eq!(ip_bundle.ca_cert_pem, pki.ca_cert_pem);
        assert!(ip_bundle.server_cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(ip_bundle.server_key_pem.contains("BEGIN PRIVATE KEY"));

        let leaf_meta = parse_cert_metadata(&ip_bundle.server_cert_pem).unwrap();
        let leaf_after = leaf_meta.not_after.expect("leaf not_after");
        assert!(leaf_after > now + chrono::Duration::days(365));
        assert!(leaf_after < now + chrono::Duration::days(365 * 3));

        let dns_bundle_b64 = pki
            .issue_node_cert_bundle("node-2", "eu1.nodes.example.com")
            .unwrap();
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
        let (b1, sha1) = pki.issue_node_cert("node-1", "127.0.0.1").unwrap();
        let (b2, sha2) = pki.issue_node_cert("node-1", "127.0.0.1").unwrap();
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

        // Verifier pinned to rotated cert2 accepts cert2 and rejects old cert1.
        let verifier = PinnedServerCertVerifier::new(web_pki, sha2);
        assert!(
            verifier
                .verify_server_cert(&cert2, &[], &server_name, &[], now)
                .is_ok()
        );
        assert!(
            verifier
                .verify_server_cert(&cert1, &[], &server_name, &[], now)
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
        assert!(validate_node_fields("eu-1", "10.164.0.9", 2222, "caddyfile").is_ok());
        assert!(validate_node_fields("eu-2", "node-1.example.com", 443, "json").is_ok());
        assert!(validate_node_fields("v6", "::1", 2222, "caddyfile").is_ok());
        assert!(validate_node_fields("v6b", "[2001:db8::1]", 2222, "caddyfile").is_ok());

        // Invalid names / ports / formats
        assert!(validate_node_fields("", "10.0.0.1", 2222, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "", 2222, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 0, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 99999, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "10.0.0.1", 2222, "yaml").is_err());

        // URL / authority injection & metadata IP
        assert!(validate_node_fields("n1", "127.0.0.1:9100/metrics#", 2222, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "user@10.0.0.1", 2222, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "example.com:8443", 2222, "caddyfile").is_err());
        assert!(validate_node_fields("n1", "169.254.169.254", 2222, "caddyfile").is_err());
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
        assert!(yaml.contains("AGENT_PORT: \"9481\""));
        assert!(yaml.contains("NODE_CERT: \"TEST_BASE64_CERT==\""));
        assert!(yaml.contains("RADDY_CONFIG_PATH: /etc/raddy/Raddyfile"));
        assert!(yaml.contains("metrics_addr unix:///etc/raddy/metrics.sock"));
        assert!(yaml.contains("RADDY_METRICS_URL: unix:///etc/raddy/metrics.sock"));
        assert_eq!(yaml.matches("network_mode: host").count(), 2);
        assert!(yaml.contains("pid: \"service:raddy\""));

        let json_yaml = crate::api::build_node_compose_yaml(9481, "TEST_BASE64_CERT==", "json");
        assert!(json_yaml.contains("RADDY_CONFIG_PATH: /etc/raddy/raddy.json"));
        assert!(json_yaml.contains("--config\", \"/etc/raddy/raddy.json"));
        assert!(json_yaml.contains("\"metrics_addr\":\"unix:///etc/raddy/metrics.sock\""));
    }
}
