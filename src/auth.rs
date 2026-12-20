use std::{
    collections::{HashMap, VecDeque},
    net::IpAddr,
    sync::{Arc, Mutex, OnceLock},
    time::Instant,
};

use anyhow::{Context, Result, anyhow, bail};
use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{SaltString, rand_core::OsRng},
};
use axum::{
    Json,
    body::Body,
    extract::{FromRequestParts, OptionalFromRequestParts},
    http::{
        HeaderMap, Method, Request, StatusCode, Uri,
        header::{AUTHORIZATION, HOST, ORIGIN, REFERER},
        request::Parts,
    },
    middleware::Next,
    response::{IntoResponse, Response},
};
use axum_extra::extract::cookie::{Cookie, CookieJar};
use chrono::{Duration, Utc};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::AppState;

pub const SESSION_COOKIE: &str = "raddy_panel_session";
pub const SETUP_ADVISORY_LOCK_KEY: i64 = 0x5241_4444_595F_4144;
pub const API_TOKEN_PREFIX_TAG: &str = "rpk_";

/// Generates a 256-bit cryptographically random scoped API/MCP bearer token (`rpk_<64-hex>`),
/// returning `(plaintext_token, display_prefix, sha256_hex)`.
pub fn generate_api_token() -> (String, String, String) {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = format!("{API_TOKEN_PREFIX_TAG}{}", hex::encode(bytes));
    let prefix = token[..12].to_owned();
    let sha = crate::template::sha256_str(&token);
    (token, prefix, sha)
}

#[derive(Debug, Clone)]
pub struct ApiTokenPrincipal {
    pub id: Uuid,
    pub name: String,
    pub token_prefix: String,
    pub scope: String,
}

impl ApiTokenPrincipal {
    pub fn is_admin(&self) -> bool {
        self.scope == "admin"
    }
}

/// Generates a 24-character cryptographically random bootstrap password (~140 bits of entropy)
/// using an unambiguous alphanumeric alphabet safe to double-click copy from terminal logs.
pub fn generate_bootstrap_password() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const LEN: usize = 24;
    // Largest multiple of ALPHABET.len() (57) <= 256 is 228; reject >= 228 to avoid modulo bias.
    const LIMIT: u8 = (256usize - (256usize % ALPHABET.len())) as u8;

    let mut out = String::with_capacity(LEN);
    let mut buf = [0u8; 32];
    while out.len() < LEN {
        OsRng.fill_bytes(&mut buf);
        for &b in &buf {
            if b < LIMIT {
                out.push(ALPHABET[(b as usize) % ALPHABET.len()] as char);
                if out.len() == LEN {
                    break;
                }
            }
        }
    }
    out
}

static ARGON2_SEMAPHORE: OnceLock<Arc<Semaphore>> = OnceLock::new();
static DUMMY_PASSWORD_HASH: OnceLock<String> = OnceLock::new();

fn argon2_semaphore() -> Arc<Semaphore> {
    ARGON2_SEMAPHORE
        .get_or_init(|| {
            let cpus = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(2);
            let permits = (cpus / 2).clamp(2, 4);
            Arc::new(Semaphore::new(permits))
        })
        .clone()
}

/// Returns a precomputed Argon2id password hash used to equalize login latency
/// when a submitted username does not exist.
pub fn dummy_password_hash() -> &'static str {
    DUMMY_PASSWORD_HASH
        .get_or_init(|| {
            hash_password("raddy-panel-dummy-password-for-timing-equalization")
                .expect("failed to generate dummy Argon2id hash")
        })
        .as_str()
}

/// Validates a configured `JWT_SECRET`, rejecting empty, short (< 32 bytes), or known placeholder values.
pub fn validate_jwt_secret(secret: &str) -> Result<String> {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        bail!(
            "JWT_SECRET cannot be empty; generate at least 32 random bytes (e.g. `openssl rand -hex 32`)"
        );
    }
    if trimmed.len() < 32 {
        bail!(
            "JWT_SECRET must be at least 32 bytes (got {} bytes); generate with `openssl rand -hex 32`",
            trimmed.len()
        );
    }
    let lower = trimmed.to_ascii_lowercase();
    const FORBIDDEN_PATTERNS: &[&str] = &[
        "replace-with",
        "replace_with",
        "changeme",
        "change-me",
        "change_me",
        "your-secret",
        "your_secret",
        "example-secret",
        "placeholder",
    ];
    if FORBIDDEN_PATTERNS.iter().any(|p| lower.contains(p))
        || matches!(lower.as_str(), "secret" | "default" | "password")
    {
        bail!(
            "JWT_SECRET appears to be a default placeholder; generate a unique secret with `openssl rand -hex 32`"
        );
    }
    Ok(trimmed.to_owned())
}

/// IPv4 or IPv6 CIDR network used for trusted reverse-proxy matching (`PANEL_TRUSTED_PROXIES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IpCidr {
    V4 { net: u32, mask: u32 },
    V6 { net: u128, mask: u128 },
}

pub fn canonical_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        IpAddr::V4(_) => ip,
    }
}

fn parse_ip_token(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    unbracketed.parse::<IpAddr>().ok().map(canonical_ip)
}

impl IpCidr {
    pub fn parse(raw: &str) -> Result<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            bail!("empty IP/CIDR entry");
        }
        if let Some((addr_part, prefix_part)) = trimmed.split_once('/') {
            let ip = parse_ip_token(addr_part)
                .with_context(|| format!("invalid IP address in CIDR {trimmed:?}"))?;
            let prefix: u8 = prefix_part
                .trim()
                .parse()
                .with_context(|| format!("invalid prefix length in CIDR {trimmed:?}"))?;
            match ip {
                IpAddr::V4(v4) => {
                    if prefix > 32 {
                        bail!("IPv4 CIDR prefix out of range (0..=32) in {trimmed:?}");
                    }
                    let mask = if prefix == 0 {
                        0
                    } else {
                        u32::MAX << (32 - prefix)
                    };
                    Ok(Self::V4 {
                        net: u32::from(v4) & mask,
                        mask,
                    })
                }
                IpAddr::V6(v6) => {
                    if prefix > 128 {
                        bail!("IPv6 CIDR prefix out of range (0..=128) in {trimmed:?}");
                    }
                    let mask = if prefix == 0 {
                        0
                    } else {
                        u128::MAX << (128 - prefix)
                    };
                    Ok(Self::V6 {
                        net: u128::from(v6) & mask,
                        mask,
                    })
                }
            }
        } else {
            let ip = parse_ip_token(trimmed).with_context(|| format!("invalid IP {trimmed:?}"))?;
            match ip {
                IpAddr::V4(v4) => Ok(Self::V4 {
                    net: u32::from(v4),
                    mask: u32::MAX,
                }),
                IpAddr::V6(v6) => Ok(Self::V6 {
                    net: u128::from(v6),
                    mask: u128::MAX,
                }),
            }
        }
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        match (self, canonical_ip(ip)) {
            (Self::V4 { net, mask }, IpAddr::V4(v4)) => (u32::from(v4) & mask) == *net,
            (Self::V6 { net, mask }, IpAddr::V6(v6)) => (u128::from(v6) & mask) == *net,
            _ => false,
        }
    }
}

pub fn parse_trusted_proxies(entries: &[String]) -> Result<Vec<IpCidr>> {
    let mut out = Vec::new();
    for entry in entries {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        out.push(IpCidr::parse(trimmed)?);
    }
    Ok(out)
}

/// Resolves the effective client IP address for rate limiting and audit logging.
///
/// `X-Forwarded-For` (right-to-left untrusted hop selection) and `X-Real-IP` are consulted
/// **only** when the direct TCP `peer_ip` matches `trusted_proxies`. Direct connections from
/// untrusted peers cannot spoof forwarded headers.
pub fn extract_client_ip(peer_ip: IpAddr, headers: &HeaderMap, trusted: &[IpCidr]) -> IpAddr {
    let peer = canonical_ip(peer_ip);
    let is_trusted = |ip: IpAddr| trusted.iter().any(|cidr| cidr.contains(ip));
    if trusted.is_empty() || !is_trusted(peer) {
        return peer;
    }

    let mut xff_tokens: Vec<&str> = Vec::new();
    for val in headers.get_all("x-forwarded-for") {
        if let Ok(s) = val.to_str() {
            for part in s.split(',') {
                let t = part.trim();
                if !t.is_empty() {
                    xff_tokens.push(t);
                }
            }
        }
    }

    if !xff_tokens.is_empty() {
        let mut fallback_trusted: Option<IpAddr> = None;
        for raw_hop in xff_tokens.iter().rev() {
            let Some(hop_ip) = parse_ip_token(raw_hop) else {
                break;
            };
            if !is_trusted(hop_ip) {
                return hop_ip;
            }
            fallback_trusted = Some(hop_ip);
        }
        if let Some(ip) = fallback_trusted {
            return ip;
        }
    }

    if let Some(real_ip) = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_ip_token)
    {
        return real_ip;
    }

    peer
}

#[derive(Default)]
struct RateLimitState {
    by_ip_user: HashMap<(IpAddr, String), VecDeque<Instant>>,
    by_ip: HashMap<IpAddr, VecDeque<Instant>>,
}

/// Sliding-window failed-login rate limiter keyed by `(client_ip, username)` with an aggregate
/// per-IP spray ceiling (`5 * max_per_min`).
///
/// `reserve` checks and tentatively claims a slot before PostgreSQL / Argon2id work begins so
/// concurrent brute-force floods are shed in O(1); `release_on_success` refunds the slot whenever
/// credentials verify, ensuring valid logins never lock out legitimate administrators.
pub struct LoginRateLimiter {
    max_per_min: u32,
    state: Mutex<RateLimitState>,
}

impl LoginRateLimiter {
    pub fn new(max_per_min: u32) -> Self {
        Self {
            max_per_min,
            state: Mutex::new(RateLimitState::default()),
        }
    }

    fn normalize_username(username: &str) -> String {
        username
            .trim()
            .to_ascii_lowercase()
            .chars()
            .take(64)
            .collect()
    }

    fn prune_queue(q: &mut VecDeque<Instant>, now: Instant, window: std::time::Duration) {
        while q
            .front()
            .is_some_and(|&ts| now.duration_since(ts) >= window)
        {
            q.pop_front();
        }
    }

    /// Tentatively reserves a failure slot for `(ip, username)`.
    /// Call `release_on_success` if the login succeeds so only failed logins accumulate penalties.
    pub fn reserve(&self, ip: IpAddr, username: &str) -> std::result::Result<(), u64> {
        if self.max_per_min == 0 {
            return Ok(());
        }
        let ip = canonical_ip(ip);
        let norm_user = Self::normalize_username(username);
        let now = Instant::now();
        let window = std::time::Duration::from_secs(60);
        let user_limit = self.max_per_min as usize;
        let ip_limit = user_limit.saturating_mul(5);

        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());

        if guard.by_ip_user.len() > 2048 {
            guard.by_ip_user.retain(|_, q| {
                Self::prune_queue(q, now, window);
                !q.is_empty()
            });
        }
        if guard.by_ip.len() > 1024 {
            guard.by_ip.retain(|_, q| {
                Self::prune_queue(q, now, window);
                !q.is_empty()
            });
        }

        let user_retry = {
            let uq = guard.by_ip_user.entry((ip, norm_user.clone())).or_default();
            Self::prune_queue(uq, now, window);
            if uq.len() >= user_limit {
                let oldest = uq.front().copied().unwrap_or(now);
                Some(
                    window
                        .saturating_sub(now.duration_since(oldest))
                        .as_secs()
                        .max(1),
                )
            } else {
                None
            }
        };
        if let Some(retry_after) = user_retry {
            return Err(retry_after);
        }

        let ip_retry = {
            let iq = guard.by_ip.entry(ip).or_default();
            Self::prune_queue(iq, now, window);
            if iq.len() >= ip_limit {
                let oldest = iq.front().copied().unwrap_or(now);
                Some(
                    window
                        .saturating_sub(now.duration_since(oldest))
                        .as_secs()
                        .max(1),
                )
            } else {
                None
            }
        };
        if let Some(retry_after) = ip_retry {
            return Err(retry_after);
        }

        guard
            .by_ip_user
            .entry((ip, norm_user))
            .or_default()
            .push_back(now);
        guard.by_ip.entry(ip).or_default().push_back(now);
        Ok(())
    }

    /// Refunds a tentatively reserved slot after a successful login (or transient DB error).
    pub fn release_on_success(&self, ip: IpAddr, username: &str) {
        if self.max_per_min == 0 {
            return;
        }
        let ip = canonical_ip(ip);
        let norm_user = Self::normalize_username(username);
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let key = (ip, norm_user);
        if let Some(uq) = guard.by_ip_user.get_mut(&key) {
            uq.pop_back();
            if uq.is_empty() {
                guard.by_ip_user.remove(&key);
            }
        }
        if let Some(iq) = guard.by_ip.get_mut(&ip) {
            iq.pop_back();
            if iq.is_empty() {
                guard.by_ip.remove(&ip);
            }
        }
    }

    /// Backwards-compatible per-IP failure check+record helper.
    pub fn check_and_record(&self, ip: IpAddr) -> std::result::Result<(), u64> {
        self.reserve(ip, "")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub username: String,
    pub role: String,
    #[serde(default)]
    pub ver: i64,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: Uuid,
    pub username: String,
    pub role: String,
    pub ver: i64,
    pub must_change_credentials: bool,
}

/// Authenticated admin extractor that also permits sessions awaiting mandatory first-login setup.
/// Only used by `/api/v1/auth/status`, `/api/v1/auth/complete-setup`, and `/api/v1/auth/logout`.
#[derive(Debug, Clone)]
pub struct AnyAuthUser(pub AuthUser);

pub fn hash_password(password: &str) -> Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|err| anyhow!("failed to hash password: {err}"))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

/// Offloads Argon2id password hashing to Tokio's blocking pool bounded by a shared semaphore
/// so concurrent auth requests cannot starve async worker threads.
pub async fn hash_password_async(password: String) -> Result<String> {
    let _permit = argon2_semaphore()
        .acquire_owned()
        .await
        .map_err(|_| anyhow!("password hashing semaphore closed"))?;
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|err| anyhow!("password hashing task failed: {err}"))?
}

/// Offloads Argon2id password verification to Tokio's blocking pool bounded by a shared semaphore.
pub async fn verify_password_async(password: String, hash: String) -> bool {
    let Ok(_permit) = argon2_semaphore().acquire_owned().await else {
        return false;
    };
    tokio::task::spawn_blocking(move || verify_password(&password, &hash))
        .await
        .unwrap_or(false)
}

pub fn issue_jwt(
    secret: &str,
    id: Uuid,
    username: &str,
    role: &str,
    token_version: i64,
) -> Result<String> {
    let exp = (Utc::now() + Duration::days(7)).timestamp().max(0) as usize;
    let claims = Claims {
        sub: id.to_string(),
        username: username.to_owned(),
        role: role.to_owned(),
        ver: token_version,
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .context("failed to encode session JWT")
}

pub fn decode_jwt(secret: &str, token: &str) -> Result<AuthUser> {
    let data = decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .context("invalid or expired session token")?;
    let id = Uuid::parse_str(&data.claims.sub).context("invalid subject UUID in token")?;
    Ok(AuthUser {
        id,
        username: data.claims.username,
        role: data.claims.role,
        ver: data.claims.ver,
        must_change_credentials: false,
    })
}

pub fn session_cookie(token: String, secure: bool) -> Cookie<'static> {
    let secure_attr = if secure { "; Secure" } else { "" };
    Cookie::parse(format!(
        "{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800{secure_attr}"
    ))
    .expect("valid session cookie")
}

pub fn clear_session_cookie(secure: bool) -> Cookie<'static> {
    let secure_attr = if secure { "; Secure" } else { "" };
    Cookie::parse(format!(
        "{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure_attr}"
    ))
    .expect("valid clear cookie")
}

/// Ensures an initial administrator exists on first deployment.
///
/// If the `admins` table is empty, creates a bootstrap administrator account with
/// `must_change_credentials = TRUE` using `ADMIN_PASSWORD` (if provided) or a freshly generated
/// cryptographically random 24-character password (logged once on startup). Immediately after the
/// first sign-in, the panel requires setting a permanent username and password.
pub async fn bootstrap_admin_if_configured(
    pool: &PgPool,
    username: Option<&str>,
    password: Option<&str>,
) -> Result<()> {
    let existing: (i64, Option<bool>) =
        sqlx::query_as("SELECT COUNT(*), BOOL_OR(must_change_credentials) FROM admins")
            .fetch_one(pool)
            .await?;
    if existing.0 > 0 {
        if existing.1.unwrap_or(false) {
            tracing::warn!(
                "initial administrator onboarding is still pending; sign in with the bootstrap credentials to choose your permanent username and password"
            );
        }
        return Ok(());
    }

    let initial_username = username
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("admin")
        .to_owned();

    let (initial_password, generated) = match password.map(str::trim).filter(|s| !s.is_empty()) {
        Some(env_pw) => (env_pw.to_owned(), false),
        None => (generate_bootstrap_password(), true),
    };

    // Hash password outside the advisory-locked transaction.
    let hash = hash_password_async(initial_password.clone()).await?;

    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(SETUP_ADVISORY_LOCK_KEY)
        .execute(&mut *tx)
        .await?;

    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(&mut *tx)
        .await?;
    if count.0 > 0 {
        return Ok(());
    }

    sqlx::query(
        "INSERT INTO admins (id, username, password_hash, role, token_version, must_change_credentials)
         VALUES ($1, $2, $3, 'admin', 0, TRUE)",
    )
    .bind(Uuid::new_v4())
    .bind(&initial_username)
    .bind(hash)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    if generated {
        tracing::warn!(
            "\n================================================================\n\
             FIRST-TIME SETUP CREDENTIALS (valid for initial sign-in only)\n\
               Username: {initial_username}\n\
               Password: {initial_password}\n\
             Sign in once to choose your permanent username and password.\n\
             ================================================================"
        );
    } else {
        tracing::info!(
            username = %initial_username,
            "bootstrapped initial administrator from ADMIN_PASSWORD (must set permanent username and password on first sign-in)"
        );
    }
    Ok(())
}

/// Checks whether a browser `Origin` or `Referer` URL belongs to the same host/port as the `Host` header.
pub fn origin_matches_host(origin_or_referer: &str, host_header: &str) -> bool {
    let origin = origin_or_referer.trim();
    let host_hdr = host_header.trim();
    if origin.is_empty() || host_hdr.is_empty() || origin.eq_ignore_ascii_case("null") {
        return false;
    }
    let Ok(origin_uri) = origin.parse::<Uri>() else {
        return false;
    };
    let Some(scheme) = origin_uri.scheme_str() else {
        return false;
    };
    let default_port = match scheme.to_ascii_lowercase().as_str() {
        "http" => 80u16,
        "https" => 443u16,
        _ => return false,
    };
    let Some(origin_host) = origin_uri.host() else {
        return false;
    };
    let origin_port = origin_uri.port_u16().unwrap_or(default_port);

    let Ok(host_uri) = format!("{scheme}://{host_hdr}").parse::<Uri>() else {
        return false;
    };
    let Some(expected_host) = host_uri.host() else {
        return false;
    };
    let expected_port = host_uri.port_u16().unwrap_or(default_port);

    origin_host.eq_ignore_ascii_case(expected_host) && origin_port == expected_port
}

/// Middleware enforcing same-origin `Origin`/`Referer` verification on cookie-authenticated
/// state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) when `Authorization: Bearer` is absent.
///
/// Supports both HTTP/1.1 (`Host` header) and HTTP/2 (`:authority` pseudo-header in `req.uri()`),
/// and rejects cookie-authenticated mutations that omit both `Origin` and `Referer`.
pub async fn csrf_origin_guard(req: Request<Body>, next: Next) -> Response {
    let is_mutation = matches!(
        *req.method(),
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    );
    if is_mutation {
        let has_bearer = req
            .headers()
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|s| {
                let t = s.trim_start();
                t.len() > 7 && t[..7].eq_ignore_ascii_case("bearer ")
            });

        if !has_bearer {
            let host_hdr = req
                .headers()
                .get(HOST)
                .and_then(|v| v.to_str().ok())
                .filter(|s| !s.trim().is_empty())
                .or_else(|| req.uri().authority().map(|a| a.as_str()))
                .unwrap_or("");

            if let Some(origin_raw) = req.headers().get(ORIGIN) {
                let valid = origin_raw
                    .to_str()
                    .is_ok_and(|origin_val| origin_matches_host(origin_val, host_hdr));
                if !valid {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "cross-origin request rejected" })),
                    )
                        .into_response();
                }
            } else if let Some(referer_raw) = req.headers().get(REFERER) {
                let valid = referer_raw
                    .to_str()
                    .is_ok_and(|referer_val| origin_matches_host(referer_val, host_hdr));
                if !valid {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "cross-origin request rejected" })),
                    )
                        .into_response();
                }
            } else if CookieJar::from_headers(req.headers())
                .get(SESSION_COOKIE)
                .is_some()
            {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({
                        "error": "missing Origin or Referer header on cookie-authenticated request"
                    })),
                )
                    .into_response();
            }
        }
    }
    next.run(req).await
}

async fn verify_admin_session(state: &AppState, mut user: AuthUser) -> Option<AuthUser> {
    let row: Option<(String, String, i64, bool)> = sqlx::query_as(
        "SELECT username, role, token_version, must_change_credentials FROM admins WHERE id = $1",
    )
    .bind(user.id)
    .fetch_optional(&state.db)
    .await
    .ok()
    .flatten();
    match row {
        Some((db_username, db_role, db_ver, must_change)) if db_ver == user.ver => {
            user.username = db_username;
            user.role = db_role;
            user.must_change_credentials = must_change;
            Some(user)
        }
        _ => None,
    }
}

impl OptionalFromRequestParts<Arc<AppState>> for AnyAuthUser {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> std::result::Result<Option<Self>, Self::Rejection> {
        Ok(
            <Self as FromRequestParts<Arc<AppState>>>::from_request_parts(parts, state)
                .await
                .ok(),
        )
    }
}

impl FromRequestParts<Arc<AppState>> for AnyAuthUser {
    type Rejection = (StatusCode, &'static str);

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> std::result::Result<Self, Self::Rejection> {
        // 1. Check Authorization: Bearer <jwt> (scoped `rpk_` API/MCP tokens are never accepted
        //    as interactive admin JWT sessions).
        if let Some(auth_hdr) = parts.headers.get(AUTHORIZATION)
            && let Ok(text) = auth_hdr.to_str()
            && let Some(raw_token) = text
                .trim_start()
                .get(..7)
                .filter(|p| p.eq_ignore_ascii_case("bearer "))
                .and_then(|_| text.trim_start().get(7..))
            && !raw_token.trim().starts_with(API_TOKEN_PREFIX_TAG)
            && let Ok(user) = decode_jwt(&state.jwt_secret, raw_token.trim())
            && let Some(valid) = verify_admin_session(state, user).await
        {
            return Ok(Self(valid));
        }
        // 2. Check HttpOnly session cookie
        let jar = CookieJar::from_headers(&parts.headers);
        if let Some(cookie) = jar.get(SESSION_COOKIE)
            && let Ok(user) = decode_jwt(&state.jwt_secret, cookie.value())
            && let Some(valid) = verify_admin_session(state, user).await
        {
            return Ok(Self(valid));
        }
        Err((StatusCode::UNAUTHORIZED, "authentication required"))
    }
}

impl OptionalFromRequestParts<Arc<AppState>> for AuthUser {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> std::result::Result<Option<Self>, Self::Rejection> {
        Ok(
            <Self as FromRequestParts<Arc<AppState>>>::from_request_parts(parts, state)
                .await
                .ok(),
        )
    }
}

impl FromRequestParts<Arc<AppState>> for AuthUser {
    type Rejection = (StatusCode, &'static str);

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> std::result::Result<Self, Self::Rejection> {
        let AnyAuthUser(user) =
            <AnyAuthUser as FromRequestParts<Arc<AppState>>>::from_request_parts(parts, state)
                .await?;
        if user.must_change_credentials {
            return Err((
                StatusCode::FORBIDDEN,
                "initial setup required: change username and password",
            ));
        }
        Ok(user)
    }
}
