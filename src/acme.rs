use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result, anyhow, bail};
use chrono::{DateTime, Utc};
use instant_acme::{
    Account, AccountCredentials, AuthorizationStatus, ChallengeType, Identifier, LetsEncrypt,
    NewAccount, NewOrder, OrderStatus, RetryPolicy,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tracing::{info, warn};
use uuid::Uuid;
use x509_parser::pem::parse_x509_pem;

use crate::{AppState, models::AcmeProviderRow};

const CF_API_BASE: &str = "https://api.cloudflare.com/client/v4";
const RENEW_CHECK_INTERVAL: Duration = Duration::from_secs(3600);
const FAILED_RETRY_COOLDOWN_HOURS: i64 = 6;

#[derive(Debug, Clone, Serialize)]
pub struct TokenVerifyResult {
    pub ok: bool,
    pub status: String,
    pub zones: Vec<String>,
    pub zone_count: usize,
}

#[derive(Debug, Clone)]
pub struct IssuedCert {
    pub cert_pem: String,
    pub key_pem: String,
    pub sha256: String,
    pub issuer: String,
    pub serial: String,
    pub not_before: Option<DateTime<Utc>>,
    pub not_after: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
struct CfResponse<T> {
    success: bool,
    #[serde(default)]
    errors: Vec<CfApiError>,
    result: Option<T>,
    result_info: Option<CfResultInfo>,
}

#[derive(Debug, Deserialize)]
struct CfApiError {
    code: Option<i64>,
    message: String,
}

#[derive(Debug, Deserialize)]
struct CfResultInfo {
    total_count: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct CfTokenVerify {
    status: String,
}

#[derive(Debug, Deserialize)]
struct CfZone {
    id: String,
    name: String,
    #[serde(default)]
    status: String,
}

#[derive(Debug, Deserialize)]
struct CfDnsRecord {
    id: String,
}

#[derive(Debug, Deserialize)]
struct DohResponse {
    #[serde(rename = "Answer", default)]
    answer: Vec<DohAnswer>,
}

#[derive(Debug, Deserialize)]
struct DohAnswer {
    #[serde(default)]
    data: String,
}

fn cf_client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(format!("raddy-panel/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .context("failed to build HTTP client")
}

fn format_cf_errors(errors: &[CfApiError]) -> String {
    if errors.is_empty() {
        return "unknown Cloudflare API error".to_owned();
    }
    errors
        .iter()
        .map(|e| match e.code {
            Some(code) => format!("[{code}] {}", e.message),
            None => e.message.clone(),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// Verifies a Cloudflare API Token (both User and Account API tokens) and lists accessible DNS zones.
pub async fn verify_cloudflare_token(token: &str) -> Result<TokenVerifyResult> {
    let token = token.trim();
    if token.is_empty() {
        bail!("Cloudflare API token is empty");
    }
    let http = cf_client()?;

    // Account API Tokens do not support /user/tokens/verify, so verify directly via /zones
    // and optionally enrich status from /user/tokens/verify when available.
    let zones_resp: CfResponse<Vec<CfZone>> = http
        .get(format!("{CF_API_BASE}/zones?per_page=50"))
        .bearer_auth(token)
        .send()
        .await
        .context("could not reach Cloudflare API")?
        .json()
        .await
        .context("invalid JSON response from Cloudflare zones endpoint")?;

    if !zones_resp.success {
        bail!(
            "Cloudflare API rejected token (requires Zone:Read + DNS:Edit): {}",
            format_cf_errors(&zones_resp.errors)
        );
    }

    let status = match http
        .get(format!("{CF_API_BASE}/user/tokens/verify"))
        .bearer_auth(token)
        .send()
        .await
    {
        Ok(resp) => resp
            .json::<CfResponse<CfTokenVerify>>()
            .await
            .ok()
            .filter(|r| r.success)
            .and_then(|r| r.result)
            .map(|r| r.status)
            .unwrap_or_else(|| "active".to_owned()),
        Err(_) => "active".to_owned(),
    };

    let zones_list = zones_resp.result.unwrap_or_default();
    let total = zones_resp
        .result_info
        .and_then(|i| i.total_count)
        .unwrap_or(zones_list.len());

    Ok(TokenVerifyResult {
        ok: true,
        status,
        zones: zones_list
            .into_iter()
            .map(|z| {
                if z.status.is_empty() || z.status == "active" {
                    z.name
                } else {
                    format!("{} ({})", z.name, z.status)
                }
            })
            .collect(),
        zone_count: total,
    })
}

async fn find_cloudflare_zone(http: &reqwest::Client, token: &str, domain: &str) -> Result<CfZone> {
    let clean = domain
        .trim()
        .trim_start_matches("*.")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let labels: Vec<&str> = clean.split('.').collect();
    if labels.len() < 2 {
        bail!("invalid domain name: {domain}");
    }

    // 1. Direct lookup by candidate zone names (without restricting status=active).
    for start in 0..=(labels.len() - 2) {
        let candidate = labels[start..].join(".");
        let resp: CfResponse<Vec<CfZone>> = http
            .get(format!("{CF_API_BASE}/zones"))
            .query(&[("name", candidate.as_str())])
            .bearer_auth(token)
            .send()
            .await
            .with_context(|| format!("Cloudflare zone lookup failed for {candidate}"))?
            .json()
            .await
            .context("invalid Cloudflare zones JSON")?;

        if !resp.success {
            bail!(
                "Cloudflare API error while finding zone for {candidate}: {}",
                format_cf_errors(&resp.errors)
            );
        }
        if let Some(zones) = resp.result
            && !zones.is_empty()
        {
            if let Some(active) = zones.iter().find(|z| z.status == "active") {
                return Ok(CfZone {
                    id: active.id.clone(),
                    name: active.name.clone(),
                    status: active.status.clone(),
                });
            }
            return Ok(zones.into_iter().next().unwrap());
        }
    }

    // 2. Fallback: list accessible zones and match the longest suffix, or report exact visible zones.
    let list_resp: CfResponse<Vec<CfZone>> = http
        .get(format!("{CF_API_BASE}/zones?per_page=50"))
        .bearer_auth(token)
        .send()
        .await
        .context("Cloudflare fallback zone list failed")?
        .json()
        .await
        .context("invalid Cloudflare zones list JSON")?;

    if !list_resp.success {
        bail!(
            "Cloudflare API error listing zones: {}",
            format_cf_errors(&list_resp.errors)
        );
    }

    let accessible = list_resp.result.unwrap_or_default();
    let mut best: Option<CfZone> = None;
    for z in &accessible {
        let zname = z.name.trim_end_matches('.').to_ascii_lowercase();
        let matches = clean == zname || clean.ends_with(&format!(".{zname}"));
        if matches
            && best.as_ref().is_none_or(|b| {
                zname.len() > b.name.len() || (zname.len() == b.name.len() && z.status == "active")
            })
        {
            best = Some(CfZone {
                id: z.id.clone(),
                name: z.name.clone(),
                status: z.status.clone(),
            });
        }
    }
    if let Some(found) = best {
        return Ok(found);
    }

    if accessible.is_empty() {
        bail!(
            "Cloudflare token returned 0 accessible zones for {domain} — verify the token has Zone:Read, belongs to the right Cloudflare account, and changes were saved"
        );
    }

    let sample: Vec<String> = accessible.iter().take(5).map(|z| z.name.clone()).collect();
    bail!(
        "no Cloudflare zone found for {domain} (token sees {} zone(s): {})",
        accessible.len(),
        sample.join(", ")
    )
}

async fn create_txt_record(
    http: &reqwest::Client,
    token: &str,
    zone_id: &str,
    name: &str,
    value: &str,
) -> Result<String> {
    let resp: CfResponse<CfDnsRecord> = http
        .post(format!("{CF_API_BASE}/zones/{zone_id}/dns_records"))
        .bearer_auth(token)
        .json(&serde_json::json!({
            "type": "TXT",
            "name": name,
            "content": value,
            "ttl": 120,
            "comment": "raddy-panel ACME DNS-01"
        }))
        .send()
        .await
        .with_context(|| format!("failed to create TXT record {name}"))?
        .json()
        .await
        .context("invalid JSON from Cloudflare create DNS record")?;

    if !resp.success {
        bail!(
            "Cloudflare failed to create TXT {name}: {}",
            format_cf_errors(&resp.errors)
        );
    }

    resp.result
        .map(|r| r.id)
        .ok_or_else(|| anyhow!("Cloudflare returned empty DNS record result for {name}"))
}

async fn delete_txt_record(
    http: &reqwest::Client,
    token: &str,
    zone_id: &str,
    record_id: &str,
) -> Result<()> {
    let resp = http
        .delete(format!(
            "{CF_API_BASE}/zones/{zone_id}/dns_records/{record_id}"
        ))
        .bearer_auth(token)
        .send()
        .await
        .with_context(|| format!("failed to delete TXT record {record_id}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        bail!("Cloudflare DELETE DNS record {record_id} returned {status}: {body}");
    }
    Ok(())
}

/// Polls public DoH resolvers (1.1.1.1 and dns.google) until the TXT record is visible.
async fn wait_for_txt_propagation(
    http: &reqwest::Client,
    fqdn: &str,
    expected: &str,
) -> Result<()> {
    let endpoints = [
        (
            "1.1.1.1",
            format!("https://1.1.1.1/dns-query?name={fqdn}&type=TXT"),
        ),
        (
            "dns.google",
            format!("https://dns.google/resolve?name={fqdn}&type=TXT"),
        ),
    ];

    let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
    let mut attempt = 0u32;

    loop {
        attempt += 1;
        let mut seen = false;
        for (_, url) in &endpoints {
            if let Ok(resp) = http
                .get(url)
                .header("Accept", "application/dns-json")
                .send()
                .await
                && let Ok(parsed) = resp.json::<DohResponse>().await
            {
                let found = parsed.answer.iter().any(|a| {
                    let unquoted = a.data.trim().trim_matches('"');
                    unquoted == expected || a.data.contains(expected)
                });
                if found {
                    seen = true;
                    break;
                }
            }
        }

        if seen {
            // Brief settle pause so Let's Encrypt authoritative lookup sees the record too.
            tokio::time::sleep(Duration::from_secs(4)).await;
            return Ok(());
        }

        if tokio::time::Instant::now() >= deadline {
            // Proceed anyway after 90s; Let's Encrypt queries authoritative NS directly.
            warn!(%fqdn, attempts = attempt, "DoH TXT propagation wait timed out; proceeding to ACME validation");
            return Ok(());
        }

        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

#[derive(Debug, Clone)]
pub struct CertMetadata {
    pub issuer: String,
    pub serial: String,
    pub not_before: Option<DateTime<Utc>>,
    pub not_after: Option<DateTime<Utc>>,
}

/// Parses issuer, serial, not_before, and not_after from the leaf PEM certificate.
pub fn parse_cert_metadata(cert_pem: &str) -> Result<CertMetadata> {
    let (_, pem) =
        parse_x509_pem(cert_pem.as_bytes()).map_err(|e| anyhow!("invalid PEM certificate: {e}"))?;
    let x509 = pem
        .parse_x509()
        .map_err(|e| anyhow!("invalid X.509 certificate: {e}"))?;

    let issuer = x509
        .issuer()
        .iter_common_name()
        .next()
        .and_then(|cn| cn.as_str().ok())
        .or_else(|| {
            x509.issuer()
                .iter_organization()
                .next()
                .and_then(|o| o.as_str().ok())
        })
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| x509.issuer().to_string());

    let serial = x509.raw_serial_as_string();
    let not_before = DateTime::from_timestamp(x509.validity().not_before.timestamp(), 0);
    let not_after = DateTime::from_timestamp(x509.validity().not_after.timestamp(), 0);

    Ok(CertMetadata {
        issuer,
        serial,
        not_before,
        not_after,
    })
}

async fn load_or_create_acme_account(
    state: &AppState,
    provider: &AcmeProviderRow,
    environment: &str,
) -> Result<Account> {
    let (directory_url, cached_enc, column) = match environment {
        "staging" => (
            LetsEncrypt::Staging.url(),
            provider.account_staging_enc.as_deref(),
            "account_staging_enc",
        ),
        _ => (
            LetsEncrypt::Production.url(),
            provider.account_prod_enc.as_deref(),
            "account_prod_enc",
        ),
    };

    let account_aad = format!("acme_provider_account:{}:{environment}", provider.id);
    if let Some(enc) = cached_enc
        && let Ok(json_str) = state.cipher.decrypt_with_aad(enc, account_aad.as_bytes())
        && let Ok(creds) = serde_json::from_str::<AccountCredentials>(&json_str)
    {
        match Account::builder()?.from_credentials(creds).await {
            Ok(account) => return Ok(account),
            Err(err) => {
                warn!(provider = %provider.name, %environment, %err, "cached ACME account unusable; creating fresh account");
            }
        }
    }

    let contact =
        (!provider.email.trim().is_empty()).then(|| format!("mailto:{}", provider.email.trim()));
    let contacts: Vec<&str> = contact.as_deref().into_iter().collect();

    let (account, credentials) = Account::builder()?
        .create(
            &NewAccount {
                contact: &contacts,
                terms_of_service_agreed: true,
                only_return_existing: false,
            },
            directory_url.to_owned(),
            None,
        )
        .await
        .with_context(|| format!("failed to register Let's Encrypt ({environment}) account"))?;

    let creds_json = serde_json::to_string(&credentials)?;
    let creds_enc = state
        .cipher
        .encrypt_with_aad(&creds_json, account_aad.as_bytes())?;
    let sql = format!("UPDATE acme_providers SET {column} = $2, updated_at = NOW() WHERE id = $1");
    sqlx::query(&sql)
        .bind(provider.id)
        .bind(&creds_enc)
        .execute(&state.db)
        .await?;

    Ok(account)
}

async fn set_issue_step(state: &AppState, cert_id: Uuid, step: Option<&str>) {
    let _ =
        sqlx::query("UPDATE certificates SET issue_step = $2, updated_at = NOW() WHERE id = $1")
            .bind(cert_id)
            .bind(step)
            .execute(&state.db)
            .await;
}

/// Normalizes DNS SANs and prunes single-label subdomains covered by a wildcard SAN in the same
/// ACME order (`["*.example.com", "sub.example.com"] -> ["*.example.com"]`), preventing Let's
/// Encrypt `urn:ietf:params:acme:error:malformed` while preserving apex (`example.com`) and
/// deeper multi-label (`a.b.example.com`) SANs.
pub fn prune_wildcard_redundant_domains(domains: &[String]) -> Vec<String> {
    let mut normalized: Vec<String> = Vec::with_capacity(domains.len());
    for raw in domains {
        let clean = raw.trim().trim_end_matches('.').to_ascii_lowercase();
        if !clean.is_empty() && !normalized.contains(&clean) {
            normalized.push(clean);
        }
    }
    let wildcards: Vec<&str> = normalized
        .iter()
        .filter_map(|d| d.strip_prefix("*."))
        .collect();
    if wildcards.is_empty() {
        return normalized;
    }
    normalized
        .iter()
        .filter(|d| {
            if d.starts_with("*.") {
                return true;
            }
            !wildcards.iter().any(|base| {
                d.strip_suffix(base)
                    .and_then(|prefix| prefix.strip_suffix('.'))
                    .is_some_and(|label| !label.is_empty() && !label.contains('.'))
            })
        })
        .cloned()
        .collect()
}

/// Runs a full Let's Encrypt DNS-01 issuance via Cloudflare for the requested domains.
pub async fn issue_certificate_dns01(
    state: &AppState,
    cert_id: Uuid,
    provider: &AcmeProviderRow,
    environment: &str,
    domains: &[String],
) -> Result<IssuedCert> {
    let deduplicated = prune_wildcard_redundant_domains(domains);
    if deduplicated.is_empty() {
        bail!("at least one domain is required");
    }

    set_issue_step(state, cert_id, Some("acme_order")).await;

    let token_aad = format!("acme_provider_token:{}", provider.id);
    let cf_token = state
        .cipher
        .decrypt_with_aad(&provider.api_token_enc, token_aad.as_bytes())
        .context("could not decrypt Cloudflare API token")?;
    let http = cf_client()?;
    let account = load_or_create_acme_account(state, provider, environment).await?;

    let identifiers: Vec<Identifier> = deduplicated.into_iter().map(Identifier::Dns).collect();

    let mut order = account
        .new_order(&NewOrder::new(&identifiers))
        .await
        .context("failed to create ACME order")?;

    let mut created_records: Vec<(String, String)> = Vec::new();

    let flow_res: Result<(String, String)> = async {
        {
            let mut authorizations = order.authorizations();
            while let Some(authz) = authorizations.next().await {
                let mut authz = authz.context("failed to fetch ACME authorization")?;
                if authz.status == AuthorizationStatus::Valid {
                    continue;
                }
                if authz.status != AuthorizationStatus::Pending {
                    bail!("unexpected ACME authorization status: {:?}", authz.status);
                }

                let mut challenge = authz
                    .challenge(ChallengeType::Dns01)
                    .ok_or_else(|| anyhow!("CA did not offer a DNS-01 challenge"))?;
                let identifier = challenge.identifier().to_string();
                let base = identifier.trim_start_matches("*.");
                let txt_name = format!("_acme-challenge.{base}");
                let txt_value = challenge.key_authorization().dns_value();

                set_issue_step(state, cert_id, Some("dns_txt")).await;
                let zone = find_cloudflare_zone(&http, &cf_token, base).await?;
                let record_id =
                    create_txt_record(&http, &cf_token, &zone.id, &txt_name, &txt_value).await?;
                created_records.push((zone.id.clone(), record_id));

                info!(%txt_name, zone = %zone.name, "created Cloudflare TXT record for DNS-01");
                set_issue_step(state, cert_id, Some("dns_wait")).await;
                wait_for_txt_propagation(&http, &txt_name, &txt_value).await?;

                challenge.set_ready().await.with_context(|| {
                    format!("failed to mark DNS-01 challenge ready for {identifier}")
                })?;
            }
        }

        set_issue_step(state, cert_id, Some("finalizing")).await;
        let policy = RetryPolicy::default().timeout(Duration::from_secs(120));
        let status = order
            .poll_ready(&policy)
            .await
            .context("ACME order validation failed")?;
        if status != OrderStatus::Ready {
            bail!("ACME order ended in status {status:?} instead of Ready");
        }

        let key_pem = order
            .finalize()
            .await
            .context("ACME order finalization failed")?;
        let cert_pem = order
            .poll_certificate(&policy)
            .await
            .context("failed to download issued certificate")?;

        Ok((cert_pem, key_pem))
    }
    .await;

    // Always clean up all temporary _acme-challenge TXT records, even on failure.
    for (zone_id, record_id) in created_records {
        if let Err(err) = delete_txt_record(&http, &cf_token, &zone_id, &record_id).await {
            warn!(%zone_id, %record_id, %err, "failed to clean up ACME TXT record");
        }
    }

    let (cert_pem, key_pem) = flow_res?;
    let sha256 = hex::encode(Sha256::digest(cert_pem.as_bytes()));
    let meta = parse_cert_metadata(&cert_pem)?;

    Ok(IssuedCert {
        cert_pem,
        key_pem,
        sha256,
        issuer: meta.issuer,
        serial: meta.serial,
        not_before: meta.not_before,
        not_after: meta.not_after,
    })
}

/// Mints a local ECDSA P-256 self-signed TLS server certificate (`CA:FALSE`, `ServerAuth`)
/// for DNS names, wildcards, and IPv4/IPv6 addresses without any external DNS/ACME provider.
pub fn issue_self_signed_certificate(domains: &[String], validity_days: i32) -> Result<IssuedCert> {
    let (cert_pem, key_pem) = crate::pki::generate_self_signed_tls_cert(domains, validity_days)?;
    let sha256 = hex::encode(Sha256::digest(cert_pem.as_bytes()));
    let meta = parse_cert_metadata(&cert_pem)?;
    Ok(IssuedCert {
        cert_pem,
        key_pem,
        sha256,
        issuer: "Self-Signed (ECDSA P-256)".to_owned(),
        serial: meta.serial,
        not_before: meta.not_before,
        not_after: meta.not_after,
    })
}

/// Executes issuance for a certificate row in PostgreSQL, updates its status,
/// and automatically pushes the new cert+key to all attached Raddy nodes.
pub async fn run_certificate_issuance(state: Arc<AppState>, cert_id: Uuid, actor: String) {
    let cert_row: Option<crate::models::CertificateRow> =
        match sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
            .bind(cert_id)
            .fetch_optional(&state.db)
            .await
        {
            Ok(row) => row,
            Err(err) => {
                warn!(%cert_id, %err, "could not load certificate for issuance");
                return;
            }
        };

    let Some(cert) = cert_row else {
        return;
    };

    let issue_outcome = if cert.mode == "self_signed" {
        let _ = sqlx::query(
            "UPDATE certificates
             SET status = 'issuing', issue_step = 'finalizing', last_error = NULL, last_attempt_at = NOW(), updated_at = NOW()
             WHERE id = $1",
        )
        .bind(cert_id)
        .execute(&state.db)
        .await;
        info!(cert = %cert.name, domains = ?cert.domains, validity_days = cert.validity_days, "generating self-signed TLS certificate");
        issue_self_signed_certificate(&cert.domains, cert.validity_days)
    } else {
        let Some(provider_id) = cert.provider_id else {
            let _ = mark_cert_error(&state, cert_id, "no DNS provider assigned").await;
            return;
        };

        let provider: Option<AcmeProviderRow> =
            match sqlx::query_as("SELECT * FROM acme_providers WHERE id = $1")
                .bind(provider_id)
                .fetch_optional(&state.db)
                .await
            {
                Ok(p) => p,
                Err(err) => {
                    let _ = mark_cert_error(&state, cert_id, &format!("DB error: {err}")).await;
                    return;
                }
            };

        let Some(provider) = provider else {
            let _ = mark_cert_error(&state, cert_id, "assigned DNS provider not found").await;
            return;
        };

        let _ = sqlx::query(
            "UPDATE certificates
             SET status = 'issuing', issue_step = 'acme_order', last_error = NULL, last_attempt_at = NOW(), updated_at = NOW()
             WHERE id = $1",
        )
        .bind(cert_id)
        .execute(&state.db)
        .await;

        info!(cert = %cert.name, domains = ?cert.domains, env = %cert.environment, "starting ACME DNS-01 issuance");
        issue_certificate_dns01(&state, cert_id, &provider, &cert.environment, &cert.domains).await
    };

    match issue_outcome {
        Ok(issued) => {
            let key_aad = format!("certificate_key:{cert_id}");
            let key_enc = match state
                .cipher
                .encrypt_with_aad(&issued.key_pem, key_aad.as_bytes())
            {
                Ok(enc) => enc,
                Err(err) => {
                    let _ =
                        mark_cert_error(&state, cert_id, &format!("failed to encrypt key: {err}"))
                            .await;
                    return;
                }
            };

            let status = compute_cert_status(issued.not_after, cert.renew_before_days);
            if let Err(err) = sqlx::query(
                "UPDATE certificates
                 SET cert_pem = $2,
                     key_pem_enc = $3,
                     sha256 = $4,
                     issuer = $5,
                     serial = $6,
                     not_before = $7,
                     not_after = $8,
                     issue_step = 'pushing',
                     last_error = NULL,
                     last_issued_at = NOW(),
                     updated_at = NOW()
                 WHERE id = $1",
            )
            .bind(cert_id)
            .bind(&issued.cert_pem)
            .bind(&key_enc)
            .bind(&issued.sha256)
            .bind(&issued.issuer)
            .bind(&issued.serial)
            .bind(issued.not_before)
            .bind(issued.not_after)
            .execute(&state.db)
            .await
            {
                warn!(%cert_id, %err, "failed to store issued certificate");
                let _ = mark_cert_error(
                    &state,
                    cert_id,
                    &format!("failed to store issued certificate: {err}"),
                )
                .await;
                return;
            }

            info!(cert = %cert.name, issuer = %issued.issuer, "certificate issued; pushing to attached nodes");
            let _ = crate::api::push_certificate_to_nodes(&state, cert_id, &actor).await;
            let _ = sqlx::query(
                "UPDATE certificates SET status = $2, issue_step = NULL, updated_at = NOW() WHERE id = $1",
            )
            .bind(cert_id)
            .bind(status)
            .execute(&state.db)
            .await;
        }
        Err(err) => {
            let msg = format!("{err:#}");
            warn!(cert = %cert.name, error = %msg, "ACME certificate issuance failed");
            let _ = mark_cert_error(&state, cert_id, &msg).await;
        }
    }
}

async fn mark_cert_error(state: &AppState, cert_id: Uuid, error: &str) -> Result<()> {
    // Keep existing valid cert usable if renewal failed, while recording last_error.
    sqlx::query(
        "UPDATE certificates
         SET status = CASE
                 WHEN cert_pem IS NOT NULL AND not_after IS NOT NULL AND not_after > NOW()
                     THEN CASE
                         WHEN not_after <= NOW() + (renew_before_days || ' days')::interval THEN 'expiring'
                         ELSE 'valid'
                     END
                 ELSE 'error'
             END,
             issue_step = NULL,
             last_error = $2,
             updated_at = NOW()
         WHERE id = $1",
    )
    .bind(cert_id)
    .bind(error)
    .execute(&state.db)
    .await?;
    Ok(())
}

pub fn compute_cert_status(
    not_after: Option<DateTime<Utc>>,
    renew_before_days: i32,
) -> &'static str {
    let Some(exp) = not_after else {
        return "pending";
    };
    let now = Utc::now();
    if exp <= now {
        "expired"
    } else if exp <= now + chrono::Duration::days(renew_before_days.max(1) as i64) {
        "expiring"
    } else {
        "valid"
    }
}

/// Spawns the background auto-renewal loop (runs hourly).
pub fn spawn_renewer(state: Arc<AppState>) {
    tokio::spawn(async move {
        // Recover any rows stuck in 'issuing' from an abrupt restart with expiry-aware status.
        let _ = sqlx::query(
            "UPDATE certificates
             SET status = CASE
                     WHEN cert_pem IS NOT NULL AND not_after IS NOT NULL AND not_after <= NOW() THEN 'expired'
                     WHEN cert_pem IS NOT NULL AND not_after IS NOT NULL AND not_after <= NOW() + (renew_before_days || ' days')::interval THEN 'expiring'
                     WHEN cert_pem IS NOT NULL THEN 'valid'
                     ELSE 'error'
                 END,
                 issue_step = NULL,
                 last_error = COALESCE(last_error, 'interrupted by panel restart'),
                 updated_at = NOW()
             WHERE status = 'issuing'",
        )
        .execute(&state.db)
        .await;

        tokio::time::sleep(Duration::from_secs(30)).await;

        loop {
            if let Err(err) = refresh_statuses_and_renew(&state).await {
                warn!(error = %format_args!("{err:#}"), "certificate auto-renewal pass failed");
            }
            tokio::time::sleep(RENEW_CHECK_INTERVAL).await;
        }
    });
}

async fn refresh_statuses_and_renew(state: &Arc<AppState>) -> Result<()> {
    // 1. Keep expiry statuses accurate even when auto_renew is disabled.
    let _ = sqlx::query(
        "UPDATE certificates
         SET status = CASE
                 WHEN not_after <= NOW() THEN 'expired'
                 WHEN not_after <= NOW() + (renew_before_days || ' days')::interval THEN 'expiring'
                 ELSE 'valid'
             END,
             updated_at = NOW()
         WHERE cert_pem IS NOT NULL
           AND not_after IS NOT NULL
           AND status IN ('valid', 'expiring', 'expired')",
    )
    .execute(&state.db)
    .await;

    // 2. Find due auto-renew certificates (both ACME with a provider and self-signed).
    let due_ids: Vec<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM certificates
         WHERE auto_renew = TRUE
           AND (mode = 'self_signed' OR provider_id IS NOT NULL)
           AND status IN ('valid', 'expiring', 'expired', 'error')
           AND (not_after IS NULL OR not_after <= NOW() + (renew_before_days || ' days')::interval)
           AND (last_attempt_at IS NULL OR last_attempt_at <= NOW() - ($1 || ' hours')::interval)
         ORDER BY not_after ASC NULLS FIRST",
    )
    .bind(FAILED_RETRY_COOLDOWN_HOURS)
    .fetch_all(&state.db)
    .await?;

    for (cert_id,) in due_ids {
        // Atomically claim the certificate so auto-renew never races with a manual issue request.
        let claimed: Option<(Uuid,)> = sqlx::query_as(
            "UPDATE certificates
             SET status = 'issuing',
                 issue_step = CASE WHEN mode = 'self_signed' THEN 'finalizing' ELSE 'acme_order' END,
                 last_error = NULL,
                 last_attempt_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1 AND status != 'issuing'
             RETURNING id",
        )
        .bind(cert_id)
        .fetch_optional(&state.db)
        .await?;
        if claimed.is_some() {
            run_certificate_issuance(state.clone(), cert_id, "auto-renew".to_owned()).await;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::prune_wildcard_redundant_domains;

    #[test]
    fn wildcard_deduplication_prunes_single_label_subdomains_only() {
        let input = vec![
            "example.com".to_owned(),
            "*.example.com.".to_owned(),
            "API.example.com".to_owned(),
            "cdn.example.com".to_owned(),
            "deep.sub.example.com".to_owned(),
            "other.org".to_owned(),
        ];
        let pruned = prune_wildcard_redundant_domains(&input);
        assert_eq!(
            pruned,
            vec![
                "example.com".to_owned(),
                "*.example.com".to_owned(),
                "deep.sub.example.com".to_owned(),
                "other.org".to_owned(),
            ]
        );
    }
}
