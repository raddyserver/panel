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

use std::sync::Arc;

use anyhow::{Context, Result};
use rand::RngCore;
use sqlx::postgres::PgPoolOptions;
use tower_http::{limit::RequestBodyLimitLayer, trace::TraceLayer};
use tracing::info;

use crate::{
    agent_client::AgentClient, auth::bootstrap_admin_if_configured, config::PanelConfig,
    crypto::SecretCipher, pki::PanelPki,
};

pub struct AppState {
    pub config: PanelConfig,
    pub db: sqlx::PgPool,
    pub pki: PanelPki,
    pub agent: AgentClient,
    pub cipher: SecretCipher,
    pub jwt_secret: String,
}

pub async fn run(config: PanelConfig) -> Result<()> {
    let _ = crate::agent_client::ring_provider().install_default();

    let db = PgPoolOptions::new()
        .max_connections(16)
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
    let cipher = SecretCipher::from_seed(&pki.ca_key_pem);
    let agent = AgentClient::from_pki(&pki)?;
    let jwt_secret = config.jwt_secret.clone().unwrap_or_else(|| {
        let mut bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        tracing::warn!("JWT_SECRET not set; using ephemeral secret (sessions reset on restart)");
        hex::encode(bytes)
    });

    let listen = config.listen;
    let state = Arc::new(AppState {
        config,
        db,
        pki,
        agent,
        cipher,
        jwt_secret,
    });

    poller::spawn_poller(state.clone());
    acme::spawn_renewer(state.clone());

    let app = api::router(state)
        .fallback(ui::serve_spa)
        .layer(RequestBodyLimitLayer::new(10 * 1024 * 1024))
        .layer(TraceLayer::new_for_http());

    let listener = tokio::net::TcpListener::bind(listen)
        .await
        .with_context(|| format!("could not bind panel listener on {listen}"))?;
    info!(%listen, "raddy-panel listening");

    axum::serve(listener, app)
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
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::json;
    use uuid::Uuid;

    use crate::{
        agent_client::AgentClient,
        auth::{decode_jwt, hash_password, issue_jwt, verify_password},
        pki::{NodeCertBundle, PanelPki},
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
    fn pki_generates_valid_ca_client_and_node_bundles() {
        let _ = crate::agent_client::ring_provider().install_default();
        let pki = PanelPki::generate().unwrap();
        let _client = AgentClient::from_pki(&pki).unwrap();

        let ip_bundle_b64 = pki.issue_node_cert_bundle("node-1", "127.0.0.1").unwrap();
        let ip_bundle: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(ip_bundle_b64).unwrap()).unwrap();
        assert_eq!(ip_bundle.ca_cert_pem, pki.ca_cert_pem);
        assert!(ip_bundle.server_cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(ip_bundle.server_key_pem.contains("BEGIN PRIVATE KEY"));

        let dns_bundle_b64 = pki
            .issue_node_cert_bundle("node-2", "eu1.nodes.example.com")
            .unwrap();
        let dns_bundle: NodeCertBundle =
            serde_json::from_slice(&STANDARD.decode(dns_bundle_b64).unwrap()).unwrap();
        assert!(dns_bundle.server_cert_pem.contains("BEGIN CERTIFICATE"));
    }

    #[test]
    fn argon2_and_jwt_roundtrip() {
        let hash = hash_password("super-secret-password").unwrap();
        assert!(verify_password("super-secret-password", &hash));
        assert!(!verify_password("wrong-password", &hash));

        let id = Uuid::new_v4();
        let token = issue_jwt("test-secret-key", id, "admin", "admin").unwrap();
        let user = decode_jwt("test-secret-key", &token).unwrap();
        assert_eq!(user.id, id);
        assert_eq!(user.username, "admin");
        assert!(decode_jwt("other-secret-key", &token).is_err());
    }

    #[test]
    fn secret_cipher_roundtrip_and_mask() {
        let cipher = crate::crypto::SecretCipher::from_seed("test-ca-key-seed");
        let enc = cipher.encrypt("cf_secret_token_123456").unwrap();
        assert!(enc.starts_with("v1:"));
        assert_ne!(enc, "cf_secret_token_123456");
        assert_eq!(cipher.decrypt(&enc).unwrap(), "cf_secret_token_123456");
        assert_eq!(crate::crypto::mask_token("cf_secret_token_123456"), "••••3456");
    }
}
