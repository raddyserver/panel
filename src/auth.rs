use anyhow::{Context, Result, anyhow};
use argon2::{
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
    password_hash::{SaltString, rand_core::OsRng},
};
use axum::{
    extract::{FromRequestParts, OptionalFromRequestParts},
    http::{StatusCode, header::AUTHORIZATION, request::Parts},
};
use axum_extra::extract::cookie::{Cookie, CookieJar};
use chrono::{Duration, Utc};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use crate::AppState;

pub const SESSION_COOKIE: &str = "raddy_panel_session";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub username: String,
    pub role: String,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub id: Uuid,
    pub username: String,
    pub role: String,
}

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

pub fn issue_jwt(secret: &str, id: Uuid, username: &str, role: &str) -> Result<String> {
    let exp = (Utc::now() + Duration::days(7)).timestamp().max(0) as usize;
    let claims = Claims {
        sub: id.to_string(),
        username: username.to_owned(),
        role: role.to_owned(),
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

pub async fn bootstrap_admin_if_configured(
    pool: &PgPool,
    username: Option<&str>,
    password: Option<&str>,
) -> Result<()> {
    let (Some(username), Some(password)) = (username, password) else {
        return Ok(());
    };
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(pool)
        .await?;
    if count.0 > 0 {
        return Ok(());
    }
    let hash = hash_password(password)?;
    sqlx::query(
        "INSERT INTO admins (id, username, password_hash, role) VALUES ($1, $2, $3, 'admin')",
    )
    .bind(Uuid::new_v4())
    .bind(username.trim())
    .bind(hash)
    .execute(pool)
    .await?;
    tracing::info!(username = %username.trim(), "bootstrapped initial panel administrator");
    Ok(())
}

impl OptionalFromRequestParts<std::sync::Arc<AppState>> for AuthUser {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &std::sync::Arc<AppState>,
    ) -> std::result::Result<Option<Self>, Self::Rejection> {
        Ok(
            <Self as FromRequestParts<std::sync::Arc<AppState>>>::from_request_parts(parts, state)
                .await
                .ok(),
        )
    }
}

impl FromRequestParts<std::sync::Arc<AppState>> for AuthUser {
    type Rejection = (StatusCode, &'static str);

    async fn from_request_parts(
        parts: &mut Parts,
        state: &std::sync::Arc<AppState>,
    ) -> std::result::Result<Self, Self::Rejection> {
        // 1. Check Authorization: Bearer <token>
        if let Some(auth_hdr) = parts.headers.get(AUTHORIZATION)
            && let Ok(text) = auth_hdr.to_str()
            && let Some(token) = text.strip_prefix("Bearer ")
            && let Ok(user) = decode_jwt(&state.jwt_secret, token.trim())
        {
            return Ok(user);
        }
        // 2. Check HttpOnly session cookie
        let jar = CookieJar::from_headers(&parts.headers);
        if let Some(cookie) = jar.get(SESSION_COOKIE)
            && let Ok(user) = decode_jwt(&state.jwt_secret, cookie.value())
        {
            return Ok(user);
        }
        Err((StatusCode::UNAUTHORIZED, "authentication required"))
    }
}
