use std::{
    collections::BTreeSet,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
};

use anyhow::{Context, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, SanType,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use time::{Duration, OffsetDateTime};
use x509_parser::{extensions::GeneralName, pem::parse_x509_pem};

#[derive(Debug, Clone)]
pub struct PanelPki {
    pub ca_cert_pem: String,
    pub ca_key_pem: String,
    pub client_cert_pem: String,
    pub client_key_pem: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeCertBundle {
    pub ca_cert_pem: String,
    pub server_cert_pem: String,
    pub server_key_pem: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PkiStatusSummary {
    pub ok: bool,
    pub ca_sha256: Option<String>,
    pub ca_not_after: Option<chrono::DateTime<chrono::Utc>>,
    pub ca_remaining_secs: Option<i64>,
    pub client_sha256: Option<String>,
    pub client_not_after: Option<chrono::DateTime<chrono::Utc>>,
    pub client_remaining_secs: Option<i64>,
}

const CLIENT_CERT_AUTO_RENEW_SECS: i64 = 30 * 86_400;
pub const NODE_INTERNAL_CN: &str = "raddy-node";
pub const NODE_INTERNAL_SAN: &str = "raddy-agent.internal";

/// Computes the lowercase hex SHA-256 fingerprint of a DER-encoded X.509 certificate.
pub fn cert_der_sha256(der: &[u8]) -> String {
    hex::encode(Sha256::digest(der))
}

/// Computes the lowercase hex SHA-256 fingerprint of a PEM-encoded X.509 certificate.
pub fn pem_cert_sha256(cert_pem: &str) -> Option<String> {
    let (_, pem) = parse_x509_pem(cert_pem.as_bytes()).ok()?;
    Some(cert_der_sha256(&pem.contents))
}

/// Extracts public Subject Alternative Names (DNS names and IP addresses, with Subject CN fallback)
/// from a non-secret PEM certificate so local `raddy validate` can build a matching ephemeral dummy cert.
pub fn extract_cert_sans(cert_pem: &str) -> Vec<String> {
    let Ok((_, pem)) = parse_x509_pem(cert_pem.as_bytes()) else {
        return Vec::new();
    };
    let Ok(x509) = pem.parse_x509() else {
        return Vec::new();
    };

    let mut sans = Vec::new();
    if let Ok(Some(san_ext)) = x509.subject_alternative_name() {
        for name in &san_ext.value.general_names {
            match name {
                GeneralName::DNSName(dns) => sans.push((*dns).to_owned()),
                GeneralName::IPAddress(bytes) => {
                    if let Ok(octets) = <[u8; 4]>::try_from(*bytes) {
                        sans.push(Ipv4Addr::from(octets).to_string());
                    } else if let Ok(octets) = <[u8; 16]>::try_from(*bytes) {
                        sans.push(Ipv6Addr::from(octets).to_string());
                    }
                }
                _ => {}
            }
        }
    }
    if sans.is_empty() {
        for cn in x509.subject().iter_common_name() {
            if let Ok(s) = cn.as_str()
                && !s.trim().is_empty()
            {
                sans.push(s.trim().to_owned());
            }
        }
    }
    sans
}

/// Generates a short-lived throwaway self-signed ECDSA certificate + key PEM pair
/// covering `extra_sans` (plus `validate.invalid` and `localhost`) for safe local
/// `raddy validate` staging without ever exposing real ACME/TLS private keys.
pub fn generate_ephemeral_dummy_cert(extra_sans: &[String]) -> Result<(String, String)> {
    let now = OffsetDateTime::now_utc();
    let mut params = CertificateParams::new(Vec::<String>::new())?;
    params.is_ca = IsCa::ExplicitNoCa;
    params.use_authority_key_identifier_extension = true;
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    params.not_before = now - Duration::hours(1);
    params.not_after = now + Duration::days(1);
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, "raddy-validate-dummy");
    params.distinguished_name = dn;

    let mut unique = BTreeSet::new();
    unique.insert("validate.invalid".to_owned());
    unique.insert("localhost".to_owned());
    for raw in extra_sans {
        let trimmed = raw
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if !trimmed.is_empty() {
            unique.insert(trimmed);
        }
    }

    for san in unique {
        if let Ok(ip) = san.parse::<IpAddr>() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
        } else if let Ok(dns) = san.as_str().try_into() {
            params.subject_alt_names.push(SanType::DnsName(dns));
        }
    }

    let key = KeyPair::generate()?;
    let cert = params.self_signed(&key)?;
    Ok((cert.pem(), key.serialize_pem()))
}

/// Generates a production-grade self-signed ECDSA P-256 end-entity TLS server certificate
/// (`BasicConstraints: CA:FALSE`, `KeyUsage: DigitalSignature`, `ExtendedKeyUsage: ServerAuth`)
/// covering DNS names, wildcard DNS names, and IPv4/IPv6 addresses without requiring ACME/DNS.
pub fn generate_self_signed_tls_cert(
    sans: &[String],
    validity_days: i32,
) -> Result<(String, String)> {
    let mut cleaned: Vec<String> = Vec::new();
    for raw in sans {
        let trimmed = raw
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if !trimmed.is_empty() && !cleaned.contains(&trimmed) {
            cleaned.push(trimmed);
        }
    }
    let Some(first_san) = cleaned.first() else {
        anyhow::bail!("at least one SAN (domain or IP address) is required");
    };

    let days = i64::from(validity_days.clamp(1, 36_500));
    let now = OffsetDateTime::now_utc();
    let mut params = CertificateParams::new(Vec::<String>::new())?;
    params.is_ca = IsCa::ExplicitNoCa;
    params.use_authority_key_identifier_extension = true;
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    params.not_before = now - Duration::minutes(5);
    params.not_after = now + Duration::days(days);

    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, first_san.clone());
    dn.push(DnType::OrganizationName, "Raddy Self-Signed");
    params.distinguished_name = dn;

    for san in &cleaned {
        if let Ok(ip) = san.parse::<IpAddr>() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
        } else {
            let dns = san
                .as_str()
                .try_into()
                .with_context(|| format!("invalid DNS SAN: {san}"))?;
            params.subject_alt_names.push(SanType::DnsName(dns));
        }
    }

    let key = KeyPair::generate()?;
    let cert = params.self_signed(&key)?;
    Ok((cert.pem(), key.serialize_pem()))
}

impl PanelPki {
    /// Loads the singleton Panel Root CA & client identity from PostgreSQL,
    /// generating a fresh ECDSA P-256 PKI on first startup.
    pub async fn load_or_create(pool: &PgPool) -> Result<Self> {
        Self::load_or_create_with_master_key(pool, None).await
    }

    /// Loads or creates the Panel Root CA & mTLS client identity, encrypting `ca_key_pem` and
    /// `client_key_pem` at rest when `panel_master_key` (`PANEL_MASTER_KEY`) is configured and
    /// transparently upgrading legacy plaintext rows.
    pub async fn load_or_create_with_master_key(
        pool: &PgPool,
        panel_master_key: Option<&str>,
    ) -> Result<Self> {
        let master_cipher = panel_master_key
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(crate::crypto::SecretCipher::from_seed);

        let existing: Option<(String, String, String, String)> = sqlx::query_as(
            "SELECT ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem FROM panel_pki WHERE id = 1",
        )
        .fetch_optional(pool)
        .await?;

        if let Some((ca_cert_pem, raw_ca_key, client_cert_pem, raw_client_key)) = existing {
            let ca_was_enc = crate::crypto::SecretCipher::is_encrypted(&raw_ca_key);
            let cli_was_enc = crate::crypto::SecretCipher::is_encrypted(&raw_client_key);

            let ca_key_pem = if ca_was_enc {
                let cipher = master_cipher.as_ref().context(
                    "panel_pki CA private key is encrypted at rest; PANEL_MASTER_KEY must be set",
                )?;
                cipher
                    .decrypt_with_aad(&raw_ca_key, b"panel_pki:ca_key")
                    .context("failed to decrypt panel_pki.ca_key_pem with PANEL_MASTER_KEY")?
            } else {
                raw_ca_key
            };
            let client_key_pem = if cli_was_enc {
                let cipher = master_cipher.as_ref().context(
                    "panel_pki client private key is encrypted at rest; PANEL_MASTER_KEY must be set",
                )?;
                cipher
                    .decrypt_with_aad(&raw_client_key, b"panel_pki:client_key")
                    .context("failed to decrypt panel_pki.client_key_pem with PANEL_MASTER_KEY")?
            } else {
                raw_client_key
            };

            // Transparently upgrade plaintext DB keys to encrypted-at-rest when PANEL_MASTER_KEY is set.
            if let Some(cipher) = &master_cipher
                && (!ca_was_enc || !cli_was_enc)
            {
                let enc_ca = cipher.encrypt_with_aad(&ca_key_pem, b"panel_pki:ca_key")?;
                let enc_cli = cipher.encrypt_with_aad(&client_key_pem, b"panel_pki:client_key")?;
                sqlx::query(
                    "UPDATE panel_pki SET ca_key_pem = $1, client_key_pem = $2 WHERE id = 1",
                )
                .bind(&enc_ca)
                .bind(&enc_cli)
                .execute(pool)
                .await
                .context("failed to upgrade panel_pki private keys to encrypted storage")?;
                tracing::info!(
                    "encrypted panel_pki CA and client private keys at rest with PANEL_MASTER_KEY"
                );
            }

            let pki = Self {
                ca_cert_pem,
                ca_key_pem,
                client_cert_pem,
                client_key_pem,
            };
            let summary = pki.status_summary();
            if summary
                .client_remaining_secs
                .is_none_or(|rem| rem < CLIENT_CERT_AUTO_RENEW_SECS)
            {
                tracing::info!(
                    remaining_secs = ?summary.client_remaining_secs,
                    "panel mTLS client certificate expires in < 30 days (or is expired); rotating automatically"
                );
                return pki
                    .rotate_client_cert_with_master_key(pool, panel_master_key)
                    .await;
            }
            return Ok(pki);
        }

        let generated = Self::generate()?;
        let (stored_ca_key, stored_cli_key) = if let Some(cipher) = &master_cipher {
            (
                cipher.encrypt_with_aad(&generated.ca_key_pem, b"panel_pki:ca_key")?,
                cipher.encrypt_with_aad(&generated.client_key_pem, b"panel_pki:client_key")?,
            )
        } else {
            (
                generated.ca_key_pem.clone(),
                generated.client_key_pem.clone(),
            )
        };
        sqlx::query(
            "INSERT INTO panel_pki (id, ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem)
             VALUES (1, $1, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&generated.ca_cert_pem)
        .bind(&stored_ca_key)
        .bind(&generated.client_cert_pem)
        .bind(&stored_cli_key)
        .execute(pool)
        .await?;

        // Re-read in case two panel instances raced during initial bootstrap.
        let row: (String, String, String, String) = sqlx::query_as(
            "SELECT ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem FROM panel_pki WHERE id = 1",
        )
        .fetch_one(pool)
        .await?;
        let ca_key_pem = if crate::crypto::SecretCipher::is_encrypted(&row.1) {
            let cipher = master_cipher
                .as_ref()
                .context("PANEL_MASTER_KEY required to decrypt panel_pki.ca_key_pem")?;
            cipher.decrypt_with_aad(&row.1, b"panel_pki:ca_key")?
        } else {
            row.1
        };
        let client_key_pem = if crate::crypto::SecretCipher::is_encrypted(&row.3) {
            let cipher = master_cipher
                .as_ref()
                .context("PANEL_MASTER_KEY required to decrypt panel_pki.client_key_pem")?;
            cipher.decrypt_with_aad(&row.3, b"panel_pki:client_key")?
        } else {
            row.3
        };
        Ok(Self {
            ca_cert_pem: row.0,
            ca_key_pem,
            client_cert_pem: row.2,
            client_key_pem,
        })
    }

    fn ca_params() -> Result<CertificateParams> {
        let now = OffsetDateTime::now_utc();
        let mut ca_params = CertificateParams::new(Vec::<String>::new())?;
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        ca_params.use_authority_key_identifier_extension = true;
        ca_params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        ca_params.not_before = now - Duration::hours(1);
        ca_params.not_after = now + Duration::days(365 * 10);
        let mut ca_dn = DistinguishedName::new();
        ca_dn.push(DnType::CommonName, "Raddy Panel Root CA");
        ca_dn.push(DnType::OrganizationName, "raddyserver");
        ca_params.distinguished_name = ca_dn;
        Ok(ca_params)
    }

    pub fn generate() -> Result<Self> {
        let ca_params = Self::ca_params()?;
        let ca_key = KeyPair::generate()?;
        let ca_cert = ca_params.self_signed(&ca_key)?;
        let ca_cert_pem = ca_cert.pem();
        let ca_key_pem = ca_key.serialize_pem();
        let (client_cert_pem, client_key_pem) = Self::issue_client_cert_with_ca_key(&ca_key_pem)?;

        Ok(Self {
            ca_cert_pem,
            ca_key_pem,
            client_cert_pem,
            client_key_pem,
        })
    }

    fn issue_client_cert_with_ca_key(ca_key_pem: &str) -> Result<(String, String)> {
        let ca_key = KeyPair::from_pem(ca_key_pem).context("invalid stored CA key")?;
        let issuer = Issuer::new(Self::ca_params()?, ca_key);

        let now = OffsetDateTime::now_utc();
        let mut client_params = CertificateParams::new(vec!["raddy-panel.internal".to_owned()])?;
        client_params.is_ca = IsCa::ExplicitNoCa;
        client_params.use_authority_key_identifier_extension = true;
        client_params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
        client_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ClientAuth];
        client_params.not_before = now - Duration::hours(1);
        client_params.not_after = now + Duration::days(365 * 2);
        let mut cli_dn = DistinguishedName::new();
        cli_dn.push(DnType::CommonName, "raddy-panel-client");
        client_params.distinguished_name = cli_dn;

        let client_key = KeyPair::generate()?;
        let client_cert = client_params.signed_by(&client_key, &issuer)?;
        Ok((client_cert.pem(), client_key.serialize_pem()))
    }

    /// Signs a fresh 2-year mTLS client certificate + private key using the stored Panel Root CA.
    pub fn issue_client_cert_pair(&self) -> Result<(String, String)> {
        Self::issue_client_cert_with_ca_key(&self.ca_key_pem)
    }

    /// Returns a cloned `PanelPki` with a freshly rotated mTLS client certificate + private key.
    pub fn with_rotated_client_cert(&self) -> Result<Self> {
        let (client_cert_pem, client_key_pem) = self.issue_client_cert_pair()?;
        Ok(Self {
            ca_cert_pem: self.ca_cert_pem.clone(),
            ca_key_pem: self.ca_key_pem.clone(),
            client_cert_pem,
            client_key_pem,
        })
    }

    /// Rotates the Panel mTLS client certificate in PostgreSQL (`panel_pki` row `id = 1`)
    /// without altering the Panel Root CA or invalidating any deployed node `NODE_CERT`s.
    pub async fn rotate_client_cert(&self, pool: &PgPool) -> Result<Self> {
        self.rotate_client_cert_with_master_key(pool, None).await
    }

    pub async fn rotate_client_cert_with_master_key(
        &self,
        pool: &PgPool,
        panel_master_key: Option<&str>,
    ) -> Result<Self> {
        let rotated = self.with_rotated_client_cert()?;
        let stored_cli_key =
            if let Some(mk) = panel_master_key.map(str::trim).filter(|s| !s.is_empty()) {
                crate::crypto::SecretCipher::from_seed(mk)
                    .encrypt_with_aad(&rotated.client_key_pem, b"panel_pki:client_key")?
            } else {
                rotated.client_key_pem.clone()
            };
        sqlx::query(
            "UPDATE panel_pki
             SET client_cert_pem = $1, client_key_pem = $2
             WHERE id = 1",
        )
        .bind(&rotated.client_cert_pem)
        .bind(&stored_cli_key)
        .execute(pool)
        .await
        .context("failed to persist rotated panel client certificate")?;
        Ok(rotated)
    }

    /// Summarizes current Panel Root CA and mTLS client certificate fingerprints and expiry windows.
    pub fn status_summary(&self) -> PkiStatusSummary {
        let now = chrono::Utc::now();
        let ca_meta = crate::acme::parse_cert_metadata(&self.ca_cert_pem).ok();
        let ca_not_after = ca_meta.and_then(|m| m.not_after);
        let ca_remaining_secs = ca_not_after.map(|exp| (exp - now).num_seconds());

        let client_meta = crate::acme::parse_cert_metadata(&self.client_cert_pem).ok();
        let client_not_after = client_meta.and_then(|m| m.not_after);
        let client_remaining_secs = client_not_after.map(|exp| (exp - now).num_seconds());

        let ok = ca_remaining_secs.is_some_and(|s| s > 0)
            && client_remaining_secs.is_some_and(|s| s > 0);

        PkiStatusSummary {
            ok,
            ca_sha256: pem_cert_sha256(&self.ca_cert_pem),
            ca_not_after,
            ca_remaining_secs,
            client_sha256: pem_cert_sha256(&self.client_cert_pem),
            client_not_after,
            client_remaining_secs,
        }
    }

    /// Signs a unique address-independent server certificate for a `raddy-agent` node
    /// (`CN = "raddy-node"`, `SAN = "raddy-agent.internal"`) and returns
    /// `(node_cert_base64, leaf_cert_der_sha256)`.
    ///
    /// Node authentication binds strictly to `Panel Root CA` signature + per-node SHA-256
    /// certificate fingerprint (`nodes.cert_sha256`), decoupling `NODE_CERT` from the node's
    /// IP address, DNS hostname, or display name.
    pub fn issue_node_cert(&self) -> Result<(String, String)> {
        let ca_key = KeyPair::from_pem(&self.ca_key_pem).context("invalid stored CA key")?;
        let issuer = Issuer::new(Self::ca_params()?, ca_key);

        let now = OffsetDateTime::now_utc();
        let mut params = CertificateParams::new(Vec::<String>::new())?;
        params.is_ca = IsCa::ExplicitNoCa;
        params.use_authority_key_identifier_extension = true;
        params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.not_before = now - Duration::hours(1);
        params.not_after = now + Duration::days(365 * 2);
        let mut dn = DistinguishedName::new();
        dn.push(DnType::CommonName, NODE_INTERNAL_CN);
        params.distinguished_name = dn;
        params
            .subject_alt_names
            .push(SanType::DnsName(NODE_INTERNAL_SAN.try_into()?));

        let server_key = KeyPair::generate()?;
        let server_cert = params.signed_by(&server_key, &issuer)?;
        let cert_sha256 = cert_der_sha256(server_cert.der().as_ref());

        let bundle = NodeCertBundle {
            ca_cert_pem: self.ca_cert_pem.clone(),
            server_cert_pem: server_cert.pem(),
            server_key_pem: server_key.serialize_pem(),
        };
        let b64 = STANDARD.encode(serde_json::to_vec(&bundle)?);
        Ok((b64, cert_sha256))
    }

    /// Signs a unique server certificate for a `raddy-agent` node and encodes
    /// `{ ca_cert_pem, server_cert_pem, server_key_pem }` as base64 `NODE_CERT`.
    pub fn issue_node_cert_bundle(&self) -> Result<String> {
        self.issue_node_cert().map(|(b64, _)| b64)
    }
}
