use std::net::IpAddr;

use anyhow::{Context, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, SanType,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;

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

impl PanelPki {
    /// Loads the singleton Panel Root CA & client identity from PostgreSQL,
    /// generating a fresh ECDSA P-256 PKI on first startup.
    pub async fn load_or_create(pool: &PgPool) -> Result<Self> {
        let existing: Option<(String, String, String, String)> = sqlx::query_as(
            "SELECT ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem FROM panel_pki WHERE id = 1",
        )
        .fetch_optional(pool)
        .await?;

        if let Some((ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem)) = existing {
            return Ok(Self {
                ca_cert_pem,
                ca_key_pem,
                client_cert_pem,
                client_key_pem,
            });
        }

        let generated = Self::generate()?;
        sqlx::query(
            "INSERT INTO panel_pki (id, ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem)
             VALUES (1, $1, $2, $3, $4)
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(&generated.ca_cert_pem)
        .bind(&generated.ca_key_pem)
        .bind(&generated.client_cert_pem)
        .bind(&generated.client_key_pem)
        .execute(pool)
        .await?;

        // Re-read in case two panel instances raced during initial bootstrap.
        let row: (String, String, String, String) = sqlx::query_as(
            "SELECT ca_cert_pem, ca_key_pem, client_cert_pem, client_key_pem FROM panel_pki WHERE id = 1",
        )
        .fetch_one(pool)
        .await?;
        Ok(Self {
            ca_cert_pem: row.0,
            ca_key_pem: row.1,
            client_cert_pem: row.2,
            client_key_pem: row.3,
        })
    }

    fn ca_params() -> Result<CertificateParams> {
        let mut ca_params = CertificateParams::new(Vec::<String>::new())?;
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca_params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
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
        let issuer = Issuer::new(Self::ca_params()?, ca_key);

        let mut client_params = CertificateParams::new(vec!["raddy-panel.internal".to_owned()])?;
        client_params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ClientAuth];
        let mut cli_dn = DistinguishedName::new();
        cli_dn.push(DnType::CommonName, "raddy-panel-client");
        client_params.distinguished_name = cli_dn;

        let client_key = KeyPair::generate()?;
        let client_cert = client_params.signed_by(&client_key, &issuer)?;

        Ok(Self {
            ca_cert_pem,
            ca_key_pem,
            client_cert_pem: client_cert.pem(),
            client_key_pem: client_key.serialize_pem(),
        })
    }

    /// Signs a unique server certificate for a `raddy-agent` node and encodes
    /// `{ ca_cert_pem, server_cert_pem, server_key_pem }` as base64 `NODE_CERT`.
    pub fn issue_node_cert_bundle(&self, node_name: &str, host: &str) -> Result<String> {
        let ca_key = KeyPair::from_pem(&self.ca_key_pem).context("invalid stored CA key")?;
        let issuer = Issuer::new(Self::ca_params()?, ca_key);

        let mut params = CertificateParams::new(Vec::<String>::new())?;
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        let mut dn = DistinguishedName::new();
        dn.push(DnType::CommonName, format!("raddy-node-{node_name}"));
        params.distinguished_name = dn;

        let trimmed = host.trim().trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = trimmed.parse::<IpAddr>() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
        } else {
            params
                .subject_alt_names
                .push(SanType::DnsName(trimmed.try_into()?));
        }

        let server_key = KeyPair::generate()?;
        let server_cert = params.signed_by(&server_key, &issuer)?;

        let bundle = NodeCertBundle {
            ca_cert_pem: self.ca_cert_pem.clone(),
            server_cert_pem: server_cert.pem(),
            server_key_pem: server_key.serialize_pem(),
        };
        Ok(STANDARD.encode(serde_json::to_vec(&bundle)?))
    }
}
