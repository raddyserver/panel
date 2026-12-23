use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::{Arc, RwLock},
    time::Duration,
};

use anyhow::{Context, Result, bail};
use rustls::{
    ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme,
    client::{
        WebPkiServerVerifier,
        danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    },
    pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime, pem::PemObject},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use x509_parser::{extensions::GeneralName, parse_x509_certificate};

use crate::pki::{NODE_INTERNAL_SAN, PanelPki, cert_der_sha256};

/// Hard upper bound (18 MiB, above `raddy-agent`'s 16 MiB metrics cap) on any HTTP response body
/// read from a `raddy-agent` node so multi-range 1024-port metrics succeed while preventing OOM.
pub const MAX_AGENT_RESPONSE_BYTES: usize = 18 * 1024 * 1024;
const AGENT_DEPLOY_TIMEOUT: Duration = Duration::from_secs(95);

pub(crate) async fn read_bounded_bytes(
    mut resp: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>> {
    if let Some(len) = resp.content_length()
        && len > limit as u64
    {
        bail!("agent response Content-Length ({len} bytes) exceeds {limit}-byte limit");
    }
    let initial_cap = resp
        .content_length()
        .map(|l| (l as usize).min(limit))
        .unwrap_or(4096);
    let mut buf = Vec::with_capacity(initial_cap);
    while let Some(chunk) = resp
        .chunk()
        .await
        .context("failed to read agent response body chunk")?
    {
        if buf.len().saturating_add(chunk.len()) > limit {
            bail!("agent response body exceeds {limit}-byte limit");
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

#[allow(deprecated)]
pub fn ring_provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::ring::default_provider()
}

/// Extracts a `ServerName` matching the leaf certificate's own first SAN (or `"raddy-agent.internal"`
/// fallback) so `WebPkiServerVerifier` validates cryptographic signature chain to `Panel Root CA`,
/// validity timestamps, and `ExtendedKeyUsage::ServerAuth` without tying `NODE_CERT` to `node.host`.
///
/// This supports both `v0.1.0-rc.6+` address-independent `NODE_CERT`s (`SAN = raddy-agent.internal`)
/// and pre-`rc.6` deployed `NODE_CERT`s even after a node's IP address or DNS hostname is changed.
pub(crate) fn extract_cert_verification_server_name(
    end_entity: &CertificateDer<'_>,
) -> ServerName<'static> {
    if let Ok((_, x509)) = parse_x509_certificate(end_entity.as_ref())
        && let Ok(Some(san_ext)) = x509.subject_alternative_name()
    {
        for name in &san_ext.value.general_names {
            match name {
                GeneralName::DNSName(dns) => {
                    if let Ok(sn) = ServerName::try_from((*dns).to_owned()) {
                        return sn;
                    }
                }
                GeneralName::IPAddress(bytes) => {
                    if let Ok(octets) = <[u8; 4]>::try_from(*bytes) {
                        return ServerName::IpAddress(IpAddr::V4(Ipv4Addr::from(octets)).into());
                    } else if let Ok(octets) = <[u8; 16]>::try_from(*bytes) {
                        return ServerName::IpAddress(IpAddr::V6(Ipv6Addr::from(octets)).into());
                    }
                }
                _ => {}
            }
        }
    }
    ServerName::try_from(NODE_INTERNAL_SAN.to_owned()).expect("valid static internal SAN")
}

/// Custom rustls `ServerCertVerifier` wrapping `WebPkiServerVerifier` (Panel Root CA chain +
/// validity timestamps + `ExtendedKeyUsage::ServerAuth`) and pinning the exact per-node SHA-256
/// certificate fingerprint (`nodes.cert_sha256`), decoupled from `node.host` and `node.name`.
#[derive(Debug)]
pub(crate) struct PinnedServerCertVerifier {
    inner: Arc<dyn ServerCertVerifier>,
    expected_sha256: Option<String>,
}

impl PinnedServerCertVerifier {
    pub(crate) fn new(inner: Arc<dyn ServerCertVerifier>, expected_sha256: String) -> Self {
        Self {
            inner,
            expected_sha256: Some(expected_sha256),
        }
    }

    pub(crate) fn ca_only(inner: Arc<dyn ServerCertVerifier>) -> Self {
        Self {
            inner,
            expected_sha256: None,
        }
    }
}

impl ServerCertVerifier for PinnedServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        let cert_server_name = extract_cert_verification_server_name(end_entity);
        let verified = self.inner.verify_server_cert(
            end_entity,
            intermediates,
            &cert_server_name,
            ocsp_response,
            now,
        )?;
        if let Some(expected) = self.expected_sha256.as_deref() {
            let actual = cert_der_sha256(end_entity.as_ref());
            if !actual.eq_ignore_ascii_case(expected) {
                let exp_prefix = &expected[..12.min(expected.len())];
                let got_prefix = &actual[..12.min(actual.len())];
                return Err(rustls::Error::General(format!(
                    "node certificate fingerprint mismatch (expected {exp_prefix}..., got {got_prefix}... — certificate may have been rotated)"
                )));
            }
        }
        Ok(verified)
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

#[derive(Clone)]
pub struct AgentClient {
    default_http: reqwest::Client,
    pinned_clients: Arc<RwLock<HashMap<String, reqwest::Client>>>,
    provider: Arc<rustls::crypto::CryptoProvider>,
    web_pki_verifier: Arc<dyn ServerCertVerifier>,
    client_certs: Vec<CertificateDer<'static>>,
    client_key_pem: String,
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
    /// Builds a strict TLS 1.3 mTLS HTTP client that trusts ONLY our Panel Root CA,
    /// authenticates to every `raddy-agent` using the Panel client certificate, disables HTTP
    /// redirects, and supports per-node SHA-256 certificate pinning.
    pub fn from_pki(pki: &PanelPki) -> Result<Self> {
        let provider = Arc::new(ring_provider());
        let ca_certs: Vec<CertificateDer<'static>> =
            CertificateDer::pem_slice_iter(pki.ca_cert_pem.as_bytes())
                .collect::<std::result::Result<Vec<_>, _>>()
                .context("could not parse Panel CA cert")?;
        let mut roots = RootCertStore::empty();
        roots.add_parsable_certificates(ca_certs);

        let web_pki_verifier: Arc<dyn ServerCertVerifier> =
            WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider.clone())
                .build()
                .context("could not build WebPkiServerVerifier")?;

        let client_certs: Vec<CertificateDer<'static>> =
            CertificateDer::pem_slice_iter(pki.client_cert_pem.as_bytes())
                .collect::<std::result::Result<Vec<_>, _>>()
                .context("could not parse Panel client cert")?;
        let client_key_pem = pki.client_key_pem.clone();
        let default_verifier =
            Arc::new(PinnedServerCertVerifier::ca_only(web_pki_verifier.clone()));
        let default_http = Self::build_reqwest_client(
            &provider,
            default_verifier,
            &client_certs,
            &client_key_pem,
        )?;

        Ok(Self {
            default_http,
            pinned_clients: Arc::new(RwLock::new(HashMap::new())),
            provider,
            web_pki_verifier,
            client_certs,
            client_key_pem,
        })
    }

    fn build_reqwest_client(
        provider: &Arc<rustls::crypto::CryptoProvider>,
        verifier: Arc<dyn ServerCertVerifier>,
        client_certs: &[CertificateDer<'static>],
        client_key_pem: &str,
    ) -> Result<reqwest::Client> {
        let client_key = PrivateKeyDer::from_pem_slice(client_key_pem.as_bytes())
            .context("could not parse Panel client key")?;
        let tls_cfg = ClientConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(&[&rustls::version::TLS13])
            .context("could not configure TLS 1.3 client")?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_client_auth_cert(client_certs.to_vec(), client_key)
            .context("invalid Panel client certificate/key")?;

        reqwest::Client::builder()
            .use_preconfigured_tls(tls_cfg)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(20))
            .build()
            .context("could not build mTLS reqwest client")
    }

    /// Evicts any cached HTTP/TLS connection pool for an old/rotated node certificate fingerprint.
    pub fn evict_pinned_cert(&self, cert_sha256: &str) {
        if let Ok(mut map) = self.pinned_clients.write() {
            map.remove(cert_sha256);
        }
    }

    fn client_for(&self, expected_cert_sha256: Option<&str>) -> Result<reqwest::Client> {
        let Some(pin) = expected_cert_sha256
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return Ok(self.default_http.clone());
        };
        if let Ok(map) = self.pinned_clients.read()
            && let Some(client) = map.get(pin)
        {
            return Ok(client.clone());
        }
        let verifier = Arc::new(PinnedServerCertVerifier::new(
            self.web_pki_verifier.clone(),
            pin.to_owned(),
        ));
        let client = Self::build_reqwest_client(
            &self.provider,
            verifier,
            &self.client_certs,
            &self.client_key_pem,
        )?;
        if let Ok(mut map) = self.pinned_clients.write() {
            map.insert(pin.to_owned(), client.clone());
        }
        Ok(client)
    }

    fn base_url(host: &str, port: i32) -> String {
        let trimmed = host.trim();
        if trimmed.contains(':') && !trimmed.starts_with('[') {
            format!("https://[{trimmed}]:{port}")
        } else {
            format!("https://{trimmed}:{port}")
        }
    }

    pub async fn health(
        &self,
        host: &str,
        port: i32,
        expected_cert_sha256: Option<&str>,
    ) -> Result<AgentHealth> {
        let url = format!("{}/v1/health", Self::base_url(host, port));
        let http = self.client_for(expected_cert_sha256)?;
        let resp = http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("mTLS request to {url} failed"))?
            .error_for_status()?;
        let bytes = read_bounded_bytes(resp, MAX_AGENT_RESPONSE_BYTES).await?;
        serde_json::from_slice(&bytes).with_context(|| format!("invalid JSON from {url}"))
    }

    pub async fn metrics(
        &self,
        host: &str,
        port: i32,
        expected_cert_sha256: Option<&str>,
    ) -> Result<AgentMetrics> {
        let url = format!("{}/v1/metrics", Self::base_url(host, port));
        let http = self.client_for(expected_cert_sha256)?;
        let resp = http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("mTLS metrics request to {url} failed"))?
            .error_for_status()?;
        let bytes = read_bounded_bytes(resp, MAX_AGENT_RESPONSE_BYTES).await?;
        serde_json::from_slice(&bytes).with_context(|| format!("invalid JSON from {url}"))
    }

    pub async fn live_config(
        &self,
        host: &str,
        port: i32,
        expected_cert_sha256: Option<&str>,
    ) -> Result<AgentLiveConfig> {
        let url = format!("{}/v1/config", Self::base_url(host, port));
        let http = self.client_for(expected_cert_sha256)?;
        let resp = http
            .get(&url)
            .send()
            .await
            .with_context(|| format!("mTLS config read from {url} failed"))?
            .error_for_status()?;
        let bytes = read_bounded_bytes(resp, MAX_AGENT_RESPONSE_BYTES).await?;
        serde_json::from_slice(&bytes).with_context(|| format!("invalid JSON from {url}"))
    }

    pub async fn deploy(
        &self,
        host: &str,
        port: i32,
        expected_cert_sha256: Option<&str>,
        req: &AgentDeployRequest,
    ) -> Result<AgentDeployResponse> {
        let url = format!("{}/v1/deploy", Self::base_url(host, port));
        let http = self.client_for(expected_cert_sha256)?;
        let resp = http
            .post(&url)
            .timeout(AGENT_DEPLOY_TIMEOUT)
            .json(req)
            .send()
            .await
            .with_context(|| format!("mTLS deploy to {url} failed"))?;
        let status = resp.status();
        let bytes = read_bounded_bytes(resp, MAX_AGENT_RESPONSE_BYTES)
            .await
            .context("failed to read agent deploy response body")?;
        if !status.is_success() {
            if let Ok(parsed) = serde_json::from_slice::<AgentDeployResponse>(&bytes) {
                return Ok(parsed);
            }
            let body = String::from_utf8_lossy(&bytes);
            bail!("agent deploy returned HTTP {status}: {}", body.trim());
        }
        serde_json::from_slice(&bytes)
            .with_context(|| format!("invalid JSON from agent deploy (HTTP {status})"))
    }

    pub async fn reload(
        &self,
        host: &str,
        port: i32,
        expected_cert_sha256: Option<&str>,
    ) -> Result<AgentReloadResponse> {
        let url = format!("{}/v1/reload", Self::base_url(host, port));
        let http = self.client_for(expected_cert_sha256)?;
        let resp = http
            .post(&url)
            .timeout(AGENT_DEPLOY_TIMEOUT)
            .send()
            .await
            .with_context(|| format!("mTLS reload to {url} failed"))?;
        let status = resp.status();
        let bytes = read_bounded_bytes(resp, MAX_AGENT_RESPONSE_BYTES)
            .await
            .context("failed to read agent reload response body")?;
        if !status.is_success() {
            if let Ok(parsed) = serde_json::from_slice::<AgentReloadResponse>(&bytes) {
                return Ok(parsed);
            }
            let body = String::from_utf8_lossy(&bytes);
            bail!("agent reload returned HTTP {status}: {}", body.trim());
        }
        serde_json::from_slice(&bytes)
            .with_context(|| format!("invalid JSON from agent reload (HTTP {status})"))
    }
}
