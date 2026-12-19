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
        Method, Request, StatusCode, Uri,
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

/// Sliding-window per-IP login rate limiter.
pub struct LoginRateLimiter {
    max_per_min: u32,
    buckets: Mutex<HashMap<IpAddr, VecDeque<Instant>>>,
}

impl LoginRateLimiter {
    pub fn new(max_per_min: u32) -> Self {
        Self {
            max_per_min,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    /// Checks whether `ip` is within its per-minute allowance and records the attempt.
    /// Returns `Err(retry_after_secs)` when the limit is exceeded.
    pub fn check_and_record(&self, ip: IpAddr) -> std::result::Result<(), u64> {
        if self.max_per_min == 0 {
            return Ok(());
        }
        let now = Instant::now();
        let window = std::time::Duration::from_secs(60);
        let mut map = self.buckets.lock().unwrap_or_else(|e| e.into_inner());

        // Prevent unbounded memory growth under distributed IP sprays.
        if map.len() > 1024 {
            map.retain(|_, q| {
                while q
                    .front()
                    .is_some_and(|&ts| now.duration_since(ts) >= window)
                {
                    q.pop_front();
                }
                !q.is_empty()
            });
        }

        let entry = map.entry(ip).or_default();
        while entry
            .front()
            .is_some_and(|&ts| now.duration_since(ts) >= window)
        {
            entry.pop_front();
        }
        if entry.len() >= self.max_per_min as usize {
            let oldest = entry.front().copied().unwrap_or(now);
            let elapsed = now.duration_since(oldest);
            let retry_after = window.saturating_sub(elapsed).as_secs().max(1);
            return Err(retry_after);
        }
        entry.push_back(now);
        Ok(())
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
            .is_some_and(|s| s.starts_with("Bearer "));

        if !has_bearer {
            let source = req
                .headers()
                .get(ORIGIN)
                .or_else(|| req.headers().get(REFERER))
                .and_then(|v| v.to_str().ok());

            if let Some(source_val) = source {
                let host_hdr = req
                    .headers()
                    .get(HOST)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if !origin_matches_host(source_val, host_hdr) {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "cross-origin request rejected" })),
                    )
                        .into_response();
                }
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
        // 1. Check Authorization: Bearer <token>
        if let Some(auth_hdr) = parts.headers.get(AUTHORIZATION)
            && let Ok(text) = auth_hdr.to_str()
            && let Some(token) = text.strip_prefix("Bearer ")
            && let Ok(user) = decode_jwt(&state.jwt_secret, token.trim())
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
