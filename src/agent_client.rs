use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result};
use rustls::{
    ClientConfig, RootCertStore,
    pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::pki::PanelPki;

#[allow(deprecated)]
pub fn ring_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

#[derive(Clone)]
pub struct AgentClient {
    http: reqwest::Client,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentHealth {
    pub ok: bool,
    pub agent_version: String,
    pub raddy_version: Option<String>,
    pub raddy_healthy: bool,
    pub active_config_sha256: Option<String>,
    pub uptime_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentMetrics {
    pub agent_version: String,
    pub raddy_version: Option<String>,
    pub raddy_healthy: bool,
    pub active_config_sha256: Option<String>,
    pub agent_uptime_secs: u64,
    pub host: Value,
    pub raddy: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentLiveConfig {
    pub path: String,
    pub exists: bool,
    pub content: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentManagedFile {
    pub rel_path: String,
    pub content: String,
    pub is_secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDeployRequest {
    pub revision_id: Option<String>,
    pub format: String,
    pub content: String,
    pub files: Vec<AgentManagedFile>,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentDeployResponse {
    pub ok: bool,
    pub stage: String,
    pub dry_run: bool,
    pub rolled_back: bool,
    pub active_config_sha256: Option<String>,
    pub stdout: String,
    pub stderr: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentReloadResponse {
    pub ok: bool,
    pub raddy_healthy: bool,
    pub error: Option<String>,
}

impl AgentClient {
    /// Builds a strict TLS 1.3 mTLS HTTP client that trusts ONLY our Panel Root CA
    /// and authenticates to every `raddy-agent` using the Panel client certificate.
    pub fn from_pki(pki: &PanelPki) -> Result<Self> {
        let provider = Arc::new(ring_provider());
        let ca_certs: Vec<CertificateDer<'static>> =
            CertificateDer::pem_slice_iter(pki.ca_cert_pem.as_bytes())
                .collect::<std::result::Result<Vec<_>, _>>()
                .context("could not parse Panel CA cert")?;
        let mut roots = RootCertStore::empty();
        roots.add_parsable_certificates(ca_certs);

        let client_certs: Vec<CertificateDer<'static>> =
            CertificateDer::pem_slice_iter(pki.client_cert_pem.as_bytes())
                .collect::<std::result::Result<Vec<_>, _>>()
                .context("could not parse Panel client cert")?;
        let client_key = PrivateKeyDer::from_pem_slice(pki.client_key_pem.as_bytes())
            .context("could not parse Panel client key")?;

        let tls_cfg = ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])
            .context("could not configure TLS 1.3 client")?
            .with_root_certificates(roots)
            .with_client_auth_cert(client_certs, client_key)
            .context("invalid Panel client certificate/key")?;

        let http = reqwest::Client::builder()
            .use_preconfigured_tls(tls_cfg)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(20))
            .build()
            .context("could not build mTLS reqwest client")?;

        Ok(Self { http })
    }

    fn base_url(host: &str, port: i32) -> String {
        let trimmed = host.trim();
        if trimmed.contains(':') && !trimmed.starts_with('[') {
            format!("https://[{trimmed}]:{port}")
        } else {
            format!("https://{trimmed}:{port}")
        }
    }

    pub async fn health(&self, host: &str, port: i32) -> Result<AgentHealth> {
        let url = format!("{}/v1/health", Self::base_url(host, port));
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("mTLS request to {url} failed"))?;
        Ok(resp.error_for_status()?.json().await?)
    }

    pub async fn metrics(&self, host: &str, port: i32) -> Result<AgentMetrics> {
        let url = format!("{}/v1/metrics", Self::base_url(host, port));
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("mTLS metrics request to {url} failed"))?;
        Ok(resp.error_for_status()?.json().await?)
    }

    pub async fn live_config(&self, host: &str, port: i32) -> Result<AgentLiveConfig> {
        let url = format!("{}/v1/config", Self::base_url(host, port));
        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("mTLS config read from {url} failed"))?;
        Ok(resp.error_for_status()?.json().await?)
    }

    pub async fn deploy(
        &self,
        host: &str,
        port: i32,
        req: &AgentDeployRequest,
    ) -> Result<AgentDeployResponse> {
        let url = format!("{}/v1/deploy", Self::base_url(host, port));
        let resp = self
            .http
            .post(&url)
            .json(req)
            .send()
            .await
            .with_context(|| format!("mTLS deploy to {url} failed"))?;
        Ok(resp.json().await?)
    }

    pub async fn reload(&self, host: &str, port: i32) -> Result<AgentReloadResponse> {
        let url = format!("{}/v1/reload", Self::base_url(host, port));
        let resp = self
            .http
            .post(&url)
            .send()
            .await
            .with_context(|| format!("mTLS reload to {url} failed"))?;
        Ok(resp.json().await?)
    }
}
