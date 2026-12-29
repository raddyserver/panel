use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::{Arc, LazyLock},
    time::Duration,
};

use axum::{
    Json, Router,
    extract::{ConnectInfo, FromRequestParts, Path, Query, State},
    http::{StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post, put},
};
use axum_extra::extract::cookie::CookieJar;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::{
    AppState,
    acme::{compute_cert_status, run_certificate_issuance, verify_cloudflare_token},
    agent_client::{AgentDeployRequest, AgentManagedFile},
    auth::{
        AnyAuthUser, AuthUser, SETUP_ADVISORY_LOCK_KEY, clear_session_cookie, dummy_password_hash,
        extract_client_ip, generate_api_token, hash_password_async, issue_jwt, session_cookie,
        verify_password_async,
    },
    crypto::{SecretCipher, mask_token},
    models::{
        AcmeProviderRow, ApiTokenRow, AuditRow, CertificateRow, CertificateSummaryRow,
        ChangePasswordReq, CompleteSetupReq, CreateAcmeProviderReq, CreateApiTokenReq,
        CreateCertificateReq, CreateNodeGroupReq, CreateNodeReq, CredentialsReq, GlobalVarRow,
        GlobalVarView, ManagedFileRow, MetricPointRow, NodeCertificateRow, NodeGroupRow, NodeRow,
        ReorderReq, RevisionRow, TemplateRow, UpdateAcmeProviderReq, UpdateCertificateReq,
        UpdateFileReq, UpdateNodeGroupReq, UpdateNodeReq, UpsertFileReq, UpsertGlobalVarReq,
        UpsertTemplateReq, ValidateTemplateReq, VerifyCloudflareTokenReq,
    },
    pki::{NodeCertBundle, extract_cert_sans, generate_ephemeral_dummy_cert},
    poller::poll_one_node,
    template::{
        NodeBuiltinVars, SECRET_VAR_MASK, compute_line_diff, redact_secrets_in_diff,
        redact_secrets_in_text, render_config_with_vars, resolve_layered_vars, sha256_str,
    },
};

const SECRET_MASK_PLACEHOLDER: &str = "•••••••• (secret — write-only)";
pub const VALID_FILE_KINDS: &[&str] = &["snippet", "cidr_list", "waf_rules", "tls_cert", "tls_key"];
pub const VALID_GROUP_COLORS: &[&str] = &[
    "indigo", "emerald", "amber", "sky", "rose", "violet", "slate",
];

pub(crate) struct ClientIp(pub(crate) IpAddr);

impl FromRequestParts<Arc<AppState>> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> std::result::Result<Self, Self::Rejection> {
        let peer_ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ci| ci.0.ip())
            .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED));
        let ip = extract_client_ip(peer_ip, &parts.headers, &state.trusted_proxies);
        Ok(Self(ip))
    }
}

#[derive(Debug)]
pub struct ApiError(pub StatusCode, pub String);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(err: sqlx::Error) -> Self {
        match &err {
            sqlx::Error::RowNotFound => Self(StatusCode::NOT_FOUND, "resource not found".into()),
            sqlx::Error::Database(db_err) => match db_err.code().as_deref() {
                Some("23505") => Self(StatusCode::CONFLICT, "resource already exists".into()),
                Some("23503") => Self(
                    StatusCode::BAD_REQUEST,
                    "referenced resource does not exist".into(),
                ),
                Some("23514") => Self(
                    StatusCode::BAD_REQUEST,
                    "invalid field value violates constraint".into(),
                ),
                _ => {
                    tracing::error!(error = %err, "database query error");
                    Self(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal database error".into(),
                    )
                }
            },
            _ => {
                tracing::error!(error = %err, "database error");
                Self(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal database error".into(),
                )
            }
        }
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        Self(StatusCode::BAD_REQUEST, format!("{err:#}"))
    }
}

type ApiResult<T> = Result<T, ApiError>;

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/v1/healthz", get(healthz))
        .route("/api/v1/readyz", get(readyz))
        // Auth
        .route("/api/v1/auth/status", get(auth_status))
        .route("/api/v1/auth/setup", post(auth_setup))
        .route("/api/v1/auth/complete-setup", post(auth_complete_setup))
        .route("/api/v1/auth/change-password", post(auth_change_password))
        .route("/api/v1/auth/login", post(auth_login))
        .route("/api/v1/auth/logout", post(auth_logout))
        // PKI status & zero-downtime client certificate rotation
        .route("/api/v1/pki/status", get(pki_status))
        .route(
            "/api/v1/pki/rotate-client-cert",
            post(rotate_panel_client_cert),
        )
        // Dashboard, Statistics & Audit
        .route("/api/v1/dashboard", get(dashboard))
        .route("/api/v1/stats/overview", get(stats_overview))
        .route("/api/v1/stats/nodes", get(stats_nodes))
        .route("/api/v1/stats/sites", get(stats_sites))
        .route("/api/v1/stats/streams", get(stats_streams))
        .route("/api/v1/audit", get(list_audit))
        // Nodes
        .route("/api/v1/nodes", get(list_nodes).post(create_node))
        .route("/api/v1/nodes/reorder", put(reorder_nodes))
        .route("/api/v1/nodes/sync-drifted", post(sync_drifted_nodes))
        .route(
            "/api/v1/nodes/{id}",
            get(get_node).patch(update_node).delete(delete_node),
        )
        .route("/api/v1/nodes/{id}/rotate-cert", post(rotate_node_cert))
        .route("/api/v1/nodes/{id}/setup", get(get_node_setup))
        .route("/api/v1/nodes/{id}/poll", post(poll_node_now))
        .route("/api/v1/nodes/{id}/metrics", get(node_metrics))
        .route("/api/v1/nodes/{id}/render", get(render_node_config))
        .route(
            "/api/v1/nodes/{id}/effective-vars",
            get(node_effective_vars),
        )
        .route("/api/v1/nodes/{id}/diff", get(diff_node_config))
        .route("/api/v1/nodes/{id}/live-config", get(fetch_live_config))
        .route("/api/v1/nodes/{id}/validate", post(validate_node_config))
        .route("/api/v1/nodes/{id}/deploy", post(deploy_node_config))
        .route("/api/v1/nodes/{id}/reload", post(reload_node))
        .route("/api/v1/nodes/{id}/revisions", get(list_revisions))
        .route(
            "/api/v1/nodes/{id}/revisions/{rev_id}/rollback",
            post(rollback_revision),
        )
        // Templates
        .route(
            "/api/v1/templates",
            get(list_templates).post(create_template),
        )
        .route("/api/v1/templates/validate", post(validate_template_local))
        .route("/api/v1/templates/reorder", put(reorder_templates))
        .route(
            "/api/v1/templates/{id}",
            get(get_template)
                .patch(update_template)
                .delete(delete_template),
        )
        .route("/api/v1/templates/{id}/deploy", post(deploy_template_nodes))
        // Managed files
        .route("/api/v1/files", get(list_files).post(create_file))
        .route("/api/v1/files/reorder", put(reorder_files))
        .route(
            "/api/v1/files/{id}",
            get(get_file).patch(update_file).delete(delete_file),
        )
        // ACME DNS providers & managed TLS certificates (built-in CertWarden)
        .route(
            "/api/v1/acme-providers",
            get(list_acme_providers).post(create_acme_provider),
        )
        .route("/api/v1/acme-providers/verify", post(verify_acme_provider))
        .route(
            "/api/v1/acme-providers/{id}/verify",
            post(verify_saved_acme_provider),
        )
        .route(
            "/api/v1/acme-providers/{id}",
            patch(update_acme_provider).delete(delete_acme_provider),
        )
        .route(
            "/api/v1/certificates",
            get(list_certificates).post(create_certificate),
        )
        .route(
            "/api/v1/certificates/{id}",
            get(get_certificate)
                .patch(update_certificate)
                .delete(delete_certificate),
        )
        .route("/api/v1/certificates/{id}/issue", post(issue_certificate))
        .route("/api/v1/certificates/{id}/push", post(push_certificate))
        // Global Variables & Node Groups (4-layer variable cascade)
        .route("/api/v1/global-vars", get(list_global_vars))
        .route(
            "/api/v1/global-vars/{key}",
            put(upsert_global_var).delete(delete_global_var),
        )
        .route(
            "/api/v1/node-groups",
            get(list_node_groups).post(create_node_group),
        )
        .route(
            "/api/v1/node-groups/{id}",
            patch(update_node_group).delete(delete_node_group),
        )
        .route("/api/v1/node-groups/{id}/deploy", post(deploy_node_group))
        // Scoped API / MCP tokens (interactive admin JWT session only)
        .route(
            "/api/v1/tokens",
            get(list_api_tokens).post(create_api_token),
        )
        .route("/api/v1/tokens/{id}", delete(delete_api_token))
        // Native Model Context Protocol (Streamable HTTP JSON-RPC 2.0)
        .route(
            "/api/v1/mcp",
            post(crate::mcp::handle_mcp_post)
                .get(crate::mcp::handle_mcp_get)
                .delete(crate::mcp::handle_mcp_delete),
        )
        .route(
            "/mcp",
            post(crate::mcp::handle_mcp_post)
                .get(crate::mcp::handle_mcp_get)
                .delete(crate::mcp::handle_mcp_delete),
        )
        .with_state(state)
}

pub(crate) async fn record_audit(
    state: &AppState,
    actor: &str,
    action: &str,
    target_type: &str,
    target_id: &str,
    details: Value,
) {
    let _ = sqlx::query(
        "INSERT INTO audit_logs (actor, action, target_type, target_id, details) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(actor)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(details)
    .execute(&state.db)
    .await;
}

// ---------------------------------------------------------------------------
// Health, Readiness & PKI
// ---------------------------------------------------------------------------

async fn healthz() -> Json<Value> {
    Json(json!({
        "ok": true,
        "version": env!("CARGO_PKG_VERSION"),
        "git_commit": env!("RADDY_PANEL_GIT_COMMIT"),
    }))
}

async fn readyz(State(state): State<Arc<AppState>>) -> Response {
    let db_ok = tokio::time::timeout(
        Duration::from_secs(3),
        sqlx::query("SELECT 1").execute(&state.db),
    )
    .await
    .is_ok_and(|res| res.is_ok());

    let pki_summary = state.pki_snapshot().status_summary();
    let pki_ok = pki_summary.ok;
    let ready = db_ok && pki_ok;
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };

    (
        status,
        Json(json!({
            "ok": ready,
            "db": db_ok,
            "pki": pki_ok,
            "client_cert_remaining_secs": pki_summary.client_remaining_secs,
            "version": env!("CARGO_PKG_VERSION"),
            "git_commit": env!("RADDY_PANEL_GIT_COMMIT"),
        })),
    )
        .into_response()
}

pub(crate) async fn pki_status(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let summary = state.pki_snapshot().status_summary();
    Ok(Json(serde_json::to_value(summary).unwrap_or_default()))
}

async fn rotate_panel_client_cert(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
) -> ApiResult<Json<Value>> {
    let current = state.pki_snapshot();
    let rotated = current
        .rotate_client_cert_with_master_key(&state.db, state.config.panel_master_key.as_deref())
        .await?;
    let new_agent = crate::agent_client::AgentClient::from_pki(&rotated)?;
    let summary = rotated.status_summary();
    state.swap_pki_and_agent(rotated, new_agent);

    record_audit(
        &state,
        &user.username,
        "pki.rotate_client_cert",
        "panel_pki",
        "1",
        json!({
            "client_sha256": summary.client_sha256,
            "client_not_after": summary.client_not_after,
        }),
    )
    .await;

    Ok(Json(json!({
        "ok": true,
        "pki": summary,
    })))
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

async fn auth_status(
    State(state): State<Arc<AppState>>,
    user: Option<AnyAuthUser>,
) -> ApiResult<Json<Value>> {
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({
        "needs_setup": count.0 == 0,
        "authenticated": user.is_some(),
        "username": user.as_ref().map(|u| u.0.username.as_str()),
        "must_change_credentials": user.as_ref().is_some_and(|u| u.0.must_change_credentials),
        "panel_version": env!("CARGO_PKG_VERSION"),
        "git_commit": env!("RADDY_PANEL_GIT_COMMIT"),
    })))
}

async fn auth_setup(
    State(state): State<Arc<AppState>>,
    jar: CookieJar,
    Json(req): Json<CredentialsReq>,
) -> ApiResult<(CookieJar, Json<Value>)> {
    let username = req.username.trim().to_owned();
    if username.len() < 3 || req.password.len() < 8 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "username must be >= 3 chars and password >= 8 chars".into(),
        ));
    }

    // Fast pre-check so post-setup spam does not waste Argon2id CPU.
    let pre_count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(&state.db)
        .await?;
    if pre_count.0 > 0 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "panel administrator already exists".into(),
        ));
    }

    // Hash password outside the DB transaction so locks are held only for microseconds.
    let hash = hash_password_async(req.password).await?;

    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(SETUP_ADVISORY_LOCK_KEY)
        .execute(&mut *tx)
        .await?;

    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(&mut *tx)
        .await?;
    if count.0 > 0 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "panel administrator already exists".into(),
        ));
    }

    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO admins (id, username, password_hash, role, token_version) VALUES ($1, $2, $3, 'admin', 0)",
    )
    .bind(id)
    .bind(&username)
    .bind(hash)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let token = issue_jwt(&state.jwt_secret, id, &username, "admin", 0)?;
    record_audit(
        &state,
        &username,
        "admin.setup",
        "admin",
        &id.to_string(),
        json!({}),
    )
    .await;
    Ok((
        jar.add(session_cookie(token.clone(), state.config.cookie_secure)),
        Json(json!({ "ok": true, "username": username, "token": token })),
    ))
}

async fn auth_login(
    State(state): State<Arc<AppState>>,
    ClientIp(client_ip): ClientIp,
    jar: CookieJar,
    Json(req): Json<CredentialsReq>,
) -> Response {
    let login_user_key = req.username.trim().to_owned();
    if let Err(retry_after) = state.login_limiter.reserve(client_ip, &login_user_key) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, retry_after.to_string())],
            Json(json!({ "error": "too many failed login attempts; please retry later" })),
        )
            .into_response();
    }

    let row: Option<(Uuid, String, String, String, i64, bool)> = match sqlx::query_as(
        "SELECT id, username, password_hash, role, token_version, must_change_credentials FROM admins WHERE username = $1",
    )
    .bind(&login_user_key)
    .fetch_optional(&state.db)
    .await
    {
        Ok(row) => row,
        Err(err) => {
            state
                .login_limiter
                .release_on_success(client_ip, &login_user_key);
            return ApiError::from(err).into_response();
        }
    };

    // Always run Argon2id verification (against a precomputed dummy hash when user is absent)
    // so invalid-username and wrong-password latency are indistinguishable.
    let (target_hash, matched_admin) = match row {
        Some((id, username, hash, role, token_version, must_change_credentials)) => (
            hash,
            Some((id, username, role, token_version, must_change_credentials)),
        ),
        None => (dummy_password_hash().to_owned(), None),
    };

    let password_ok = verify_password_async(req.password, target_hash).await;
    let Some((id, username, role, token_version, must_change_credentials)) =
        matched_admin.filter(|_| password_ok)
    else {
        return ApiError(
            StatusCode::UNAUTHORIZED,
            "invalid username or password".into(),
        )
        .into_response();
    };

    // Valid credentials must never accumulate rate-limit penalties against legitimate admins.
    state
        .login_limiter
        .release_on_success(client_ip, &login_user_key);

    let token = match issue_jwt(&state.jwt_secret, id, &username, &role, token_version) {
        Ok(token) => token,
        Err(err) => return ApiError::from(err).into_response(),
    };
    (
        jar.add(session_cookie(token.clone(), state.config.cookie_secure)),
        Json(json!({
            "ok": true,
            "username": username,
            "token": token,
            "must_change_credentials": must_change_credentials,
        })),
    )
        .into_response()
}

async fn auth_complete_setup(
    State(state): State<Arc<AppState>>,
    AnyAuthUser(user): AnyAuthUser,
    jar: CookieJar,
    Json(req): Json<CompleteSetupReq>,
) -> ApiResult<(CookieJar, Json<Value>)> {
    let new_username = req.username.trim().to_owned();
    if new_username.len() < 3
        || new_username.len() > 64
        || new_username
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "username must be 3–64 characters with no spaces".into(),
        ));
    }
    if req.password.len() < 8 || req.password.len() > 256 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "password must be 8–256 characters".into(),
        ));
    }

    let row: Option<(String, bool)> =
        sqlx::query_as("SELECT password_hash, must_change_credentials FROM admins WHERE id = $1")
            .bind(user.id)
            .fetch_optional(&state.db)
            .await?;
    let Some((current_hash, must_change)) = row else {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "administrator account not found".into(),
        ));
    };
    if !must_change {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "initial setup has already been completed".into(),
        ));
    }

    if verify_password_async(req.password.clone(), current_hash).await {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "new password must be different from the one-time setup password".into(),
        ));
    }

    let new_hash = hash_password_async(req.password).await?;
    let updated: Result<(i64,), sqlx::Error> = sqlx::query_as(
        "UPDATE admins
         SET username = $2,
             password_hash = $3,
             must_change_credentials = FALSE,
             token_version = token_version + 1
         WHERE id = $1 AND must_change_credentials = TRUE
         RETURNING token_version",
    )
    .bind(user.id)
    .bind(&new_username)
    .bind(&new_hash)
    .fetch_one(&state.db)
    .await;

    let new_token_version = match updated {
        Ok((ver,)) => ver,
        Err(sqlx::Error::RowNotFound) => {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "initial setup has already been completed".into(),
            ));
        }
        Err(sqlx::Error::Database(db_err)) if db_err.code().as_deref() == Some("23505") => {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "username is already taken".into(),
            ));
        }
        Err(err) => return Err(ApiError::from(err)),
    };

    let token = issue_jwt(
        &state.jwt_secret,
        user.id,
        &new_username,
        &user.role,
        new_token_version,
    )?;
    record_audit(
        &state,
        &new_username,
        "admin.complete_setup",
        "admin",
        &user.id.to_string(),
        json!({ "previous_username": user.username }),
    )
    .await;
    Ok((
        jar.add(session_cookie(token.clone(), state.config.cookie_secure)),
        Json(json!({
            "ok": true,
            "username": new_username,
            "token": token,
            "must_change_credentials": false,
        })),
    ))
}

async fn auth_logout(
    State(state): State<Arc<AppState>>,
    user: Option<AnyAuthUser>,
    jar: CookieJar,
) -> (CookieJar, Json<Value>) {
    if let Some(AnyAuthUser(u)) = user
        && let Err(err) =
            sqlx::query("UPDATE admins SET token_version = token_version + 1 WHERE id = $1")
                .bind(u.id)
                .execute(&state.db)
                .await
    {
        tracing::error!(admin_id = %u.id, error = %err, "failed to revoke admin token version on logout");
    }
    (
        jar.add(clear_session_cookie(state.config.cookie_secure)),
        Json(json!({ "ok": true })),
    )
}

async fn auth_change_password(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    jar: CookieJar,
    Json(req): Json<ChangePasswordReq>,
) -> ApiResult<(CookieJar, Json<Value>)> {
    if req.new_password.len() < 8 || req.new_password.len() > 256 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "new password must be 8–256 characters".into(),
        ));
    }

    let current_hash: Option<(String,)> =
        sqlx::query_as("SELECT password_hash FROM admins WHERE id = $1")
            .bind(user.id)
            .fetch_optional(&state.db)
            .await?;
    let Some((current_hash,)) = current_hash else {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "administrator account not found".into(),
        ));
    };

    if !verify_password_async(req.current_password.clone(), current_hash).await {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "current password is incorrect".into(),
        ));
    }
    if req.new_password == req.current_password {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "new password must be different from current password".into(),
        ));
    }

    let new_hash = hash_password_async(req.new_password).await?;
    let (new_token_version,): (i64,) = sqlx::query_as(
        "UPDATE admins
         SET password_hash = $2,
             token_version = token_version + 1
         WHERE id = $1
         RETURNING token_version",
    )
    .bind(user.id)
    .bind(&new_hash)
    .fetch_one(&state.db)
    .await?;

    let token = issue_jwt(
        &state.jwt_secret,
        user.id,
        &user.username,
        &user.role,
        new_token_version,
    )?;
    record_audit(
        &state,
        &user.username,
        "admin.change_password",
        "admin",
        &user.id.to_string(),
        json!({}),
    )
    .await;
    Ok((
        jar.add(session_cookie(token.clone(), state.config.cookie_secure)),
        Json(json!({
            "ok": true,
            "username": user.username,
            "token": token,
        })),
    ))
}

// ---------------------------------------------------------------------------
// Fleet Drift Computation
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
struct NodeDriftState {
    drifted: bool,
    drift_reasons: Vec<&'static str>,
    desired_config_sha256: Option<String>,
    desired_files_sha256: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct NodeView {
    #[serde(flatten)]
    node: NodeRow,
    group_name: Option<String>,
    group_color: Option<String>,
    has_stored_cert: bool,
    drifted: bool,
    drift_reasons: Vec<&'static str>,
    desired_config_sha256: Option<String>,
    desired_files_sha256: String,
}

impl NodeView {
    fn from_parts(node: NodeRow, drift: NodeDriftState, drift_ctx: &FleetDriftContext) -> Self {
        let has_stored_cert = node.node_cert_enc.is_some();
        let (group_name, group_color) = node
            .group_id
            .and_then(|gid| drift_ctx.node_groups.get(&gid))
            .map(|g| (Some(g.name.clone()), Some(g.color.clone())))
            .unwrap_or((None, None));
        Self {
            node,
            group_name,
            group_color,
            has_stored_cert,
            drifted: drift.drifted,
            drift_reasons: drift.drift_reasons,
            desired_config_sha256: drift.desired_config_sha256,
            desired_files_sha256: drift.desired_files_sha256,
        }
    }
}

pub(crate) fn compute_canonical_files_bundle_sha256(
    mut entries: Vec<(String, String, bool)>,
) -> String {
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut canonical = String::new();
    for (path, sha, is_secret) in entries {
        canonical.push_str(&path);
        canonical.push('\t');
        canonical.push_str(&sha);
        canonical.push('\t');
        canonical.push_str(if is_secret { "1" } else { "0" });
        canonical.push('\n');
    }
    sha256_str(&canonical)
}

pub(crate) fn compute_payload_files_sha256(files: &[AgentManagedFile]) -> String {
    let entries = files
        .iter()
        .map(|f| (f.rel_path.clone(), sha256_str(&f.content), f.is_secret))
        .collect();
    compute_canonical_files_bundle_sha256(entries)
}

struct ResolvedGroupContext {
    name: String,
    color: String,
    vars: BTreeMap<String, (String, bool)>,
}

fn json_obj_to_plain_map(val: &Value) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Value::Object(map) = val {
        for (k, v) in map {
            match v {
                Value::String(s) => {
                    out.insert(k.clone(), s.clone());
                }
                Value::Number(n) => {
                    out.insert(k.clone(), n.to_string());
                }
                Value::Bool(b) => {
                    out.insert(k.clone(), b.to_string());
                }
                _ => {}
            }
        }
    }
    out
}

fn decrypt_global_var_map(
    cipher: &SecretCipher,
    rows: &[GlobalVarRow],
) -> BTreeMap<String, (String, bool)> {
    let mut out = BTreeMap::new();
    for row in rows {
        if row.is_secret {
            let aad = format!("global_var:{}", row.key);
            if let Ok(plain) = cipher.decrypt_with_aad(&row.value_text, aad.as_bytes()) {
                out.insert(row.key.clone(), (plain, true));
            } else {
                tracing::error!(key = %row.key, "failed to decrypt secret global variable");
            }
        } else {
            out.insert(row.key.clone(), (row.value_text.clone(), false));
        }
    }
    out
}

fn decrypt_node_group_var_map(
    cipher: &SecretCipher,
    group: &NodeGroupRow,
) -> BTreeMap<String, (String, bool)> {
    let mut out = BTreeMap::new();
    for (k, v) in json_obj_to_plain_map(&group.vars) {
        out.insert(k, (v, false));
    }
    if let Value::Object(sec_map) = &group.secret_vars {
        for (k, v) in sec_map {
            if let Some(enc) = v.as_str() {
                let aad = format!("node_group:{}:{k}", group.id);
                if let Ok(plain) = cipher.decrypt_with_aad(enc, aad.as_bytes()) {
                    out.insert(k.clone(), (plain, true));
                } else {
                    tracing::error!(group_id = %group.id, key = %k, "failed to decrypt node group secret variable");
                }
            }
        }
    }
    out
}

fn decrypt_revision_content(cipher: &SecretCipher, rev_id: Uuid, raw: &str) -> String {
    if raw.starts_with("v2:") || raw.starts_with("v1:") {
        let aad = format!("config_revision:{rev_id}");
        match cipher.decrypt_with_aad(raw, aad.as_bytes()) {
            Ok(plain) => plain,
            Err(err) => {
                tracing::error!(rev_id = %rev_id, error = %err, "failed to decrypt config revision");
                String::new()
            }
        }
    } else {
        raw.to_owned()
    }
}

async fn archive_rotated_secret(state: &AppState, plain: &str) {
    if plain.is_empty() {
        return;
    }
    let Ok(ciphertext) = state
        .cipher
        .encrypt_with_aad(plain, b"secret_redaction_history")
    else {
        return;
    };
    let _ = sqlx::query("INSERT INTO secret_redaction_history (ciphertext) VALUES ($1)")
        .bind(ciphertext)
        .execute(&state.db)
        .await;
    let _ = sqlx::query(
        "DELETE FROM secret_redaction_history
         WHERE id NOT IN (SELECT id FROM secret_redaction_history ORDER BY id DESC LIMIT 500)",
    )
    .execute(&state.db)
    .await;
}

struct FleetDriftContext {
    templates: HashMap<Uuid, TemplateRow>,
    global_vars: BTreeMap<String, (String, bool)>,
    node_groups: HashMap<Uuid, ResolvedGroupContext>,
    historical_secrets: Vec<String>,
    file_meta: HashMap<Uuid, (String, String, bool)>,
    node_files: HashMap<Uuid, Vec<Uuid>>,
    cert_entries: HashMap<Uuid, [(String, String, bool); 2]>,
    node_certs: HashMap<Uuid, Vec<Uuid>>,
}

impl FleetDriftContext {
    async fn load(state: &AppState) -> Result<Self, sqlx::Error> {
        type FileMetaRow = (Uuid, String, String, bool);
        type CertBundleRow = (Uuid, String, String, String);
        type LinkRow = (Uuid, Uuid);
        type DriftQueryRows = (
            Vec<TemplateRow>,
            Vec<GlobalVarRow>,
            Vec<NodeGroupRow>,
            Vec<(String,)>,
            Vec<FileMetaRow>,
            Vec<LinkRow>,
            Vec<CertBundleRow>,
            Vec<LinkRow>,
        );

        let (
            tpl_rows,
            gvar_rows,
            group_rows,
            hist_rows,
            file_rows,
            nf_rows,
            cert_rows,
            nc_rows,
        ): DriftQueryRows = tokio::try_join!(
            sqlx::query_as("SELECT * FROM templates").fetch_all(&state.db),
            sqlx::query_as("SELECT * FROM global_vars").fetch_all(&state.db),
            sqlx::query_as("SELECT * FROM node_groups").fetch_all(&state.db),
            sqlx::query_as(
                "SELECT ciphertext FROM secret_redaction_history ORDER BY id DESC LIMIT 500"
            )
            .fetch_all(&state.db),
            sqlx::query_as("SELECT id, rel_path, sha256, is_secret FROM managed_files")
                .fetch_all(&state.db),
            sqlx::query_as("SELECT node_id, file_id FROM node_files").fetch_all(&state.db),
            sqlx::query_as(
                "SELECT id, name, cert_pem, key_pem_enc
                 FROM certificates
                 WHERE cert_pem IS NOT NULL AND key_pem_enc IS NOT NULL"
            )
            .fetch_all(&state.db),
            sqlx::query_as("SELECT node_id, cert_id FROM node_certificates")
                .fetch_all(&state.db),
        )?;

        let historical_secrets = hist_rows
            .into_iter()
            .filter_map(|(enc,)| {
                state
                    .cipher
                    .decrypt_with_aad(&enc, b"secret_redaction_history")
                    .ok()
                    .filter(|s| !s.is_empty())
            })
            .collect();

        let templates = tpl_rows.into_iter().map(|t| (t.id, t)).collect();
        let global_vars = decrypt_global_var_map(&state.cipher, &gvar_rows);
        let node_groups = group_rows
            .into_iter()
            .map(|g| {
                let vars = decrypt_node_group_var_map(&state.cipher, &g);
                (
                    g.id,
                    ResolvedGroupContext {
                        name: g.name,
                        color: g.color,
                        vars,
                    },
                )
            })
            .collect();

        let file_meta = file_rows
            .into_iter()
            .map(|(id, rel_path, sha, is_secret)| (id, (rel_path, sha, is_secret)))
            .collect();

        let mut node_files: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        for (nid, fid) in nf_rows {
            node_files.entry(nid).or_default().push(fid);
        }

        let mut cert_entries: HashMap<Uuid, [(String, String, bool); 2]> = HashMap::new();
        for (cid, name, cert_pem, key_enc) in cert_rows {
            let key_aad = format!("certificate_key:{cid}");
            if let Ok(key_pem) = state.cipher.decrypt_with_aad(&key_enc, key_aad.as_bytes()) {
                cert_entries.insert(
                    cid,
                    [
                        (format!("certs/{name}.crt"), sha256_str(&cert_pem), false),
                        (format!("certs/{name}.key"), sha256_str(&key_pem), true),
                    ],
                );
            }
        }

        let mut node_certs: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        for (nid, cid) in nc_rows {
            node_certs.entry(nid).or_default().push(cid);
        }

        Ok(Self {
            templates,
            global_vars,
            node_groups,
            historical_secrets,
            file_meta,
            node_files,
            cert_entries,
            node_certs,
        })
    }

    fn all_secret_values(&self) -> Vec<String> {
        let mut set = BTreeSet::new();
        for (val, is_sec) in self.global_vars.values() {
            if *is_sec && !val.is_empty() {
                set.insert(val.clone());
            }
        }
        for grp in self.node_groups.values() {
            for (val, is_sec) in grp.vars.values() {
                if *is_sec && !val.is_empty() {
                    set.insert(val.clone());
                }
            }
        }
        for hist in &self.historical_secrets {
            if !hist.is_empty() {
                set.insert(hist.clone());
            }
        }
        let mut out: Vec<String> = set.into_iter().collect();
        out.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        out
    }

    fn resolve_vars_for_node(
        &self,
        node: &NodeRow,
        tpl: Option<&TemplateRow>,
        body: Option<&str>,
    ) -> crate::template::LayeredVarResolution {
        let grp = node.group_id.and_then(|gid| self.node_groups.get(&gid));
        resolve_layered_vars(
            body,
            &self.global_vars,
            tpl.map(|t| &t.default_vars),
            grp.map(|g| &g.vars),
            &node.vars,
            NodeBuiltinVars {
                name: &node.name,
                host: &node.host,
                region: &node.region,
                group: grp.map(|g| g.name.as_str()).unwrap_or(""),
            },
        )
    }

    fn evaluate_node(&self, node: &NodeRow) -> NodeDriftState {
        let tpl = node.template_id.and_then(|tid| self.templates.get(&tid));
        let desired_config_sha256 = if let Some(override_body) = node
            .override_body
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            let layered = self.resolve_vars_for_node(node, tpl, Some(override_body));
            Some(
                render_config_with_vars(&node.format, override_body, &layered.real_vars, false)
                    .sha256,
            )
        } else {
            tpl.map(|t| {
                let layered = self.resolve_vars_for_node(node, Some(t), Some(&t.body));
                render_config_with_vars(&t.format, &t.body, &layered.real_vars, false).sha256
            })
        };

        let mut bundle_entries: Vec<(String, String, bool)> = Vec::new();
        if let Some(fids) = self.node_files.get(&node.id) {
            for fid in fids {
                if let Some(entry) = self.file_meta.get(fid) {
                    bundle_entries.push(entry.clone());
                }
            }
        }
        if let Some(cids) = self.node_certs.get(&node.id) {
            for cid in cids {
                if let Some(pair) = self.cert_entries.get(cid) {
                    bundle_entries.push(pair[0].clone());
                    bundle_entries.push(pair[1].clone());
                }
            }
        }
        let has_attached_files = !bundle_entries.is_empty();
        let desired_files_sha256 = compute_canonical_files_bundle_sha256(bundle_entries);

        let mut reasons: Vec<&'static str> = Vec::new();
        if let (Some(active), Some(deployed)) =
            (&node.active_config_sha256, &node.last_deployed_sha256)
            && active != deployed
        {
            reasons.push("disk");
        }

        if let Some(desired) = &desired_config_sha256 {
            if let Some(deployed) = &node.last_deployed_sha256 {
                if deployed != desired {
                    reasons.push("config");
                }
            } else if matches!(node.status.as_str(), "online" | "degraded")
                && node.active_config_sha256.as_deref() != Some(desired.as_str())
            {
                reasons.push("config");
            }
        }

        if node.last_deployed_sha256.is_some() {
            match &node.last_deployed_files_sha256 {
                Some(deployed_files) if deployed_files != &desired_files_sha256 => {
                    reasons.push("files");
                }
                None if has_attached_files => {
                    reasons.push("files");
                }
                _ => {}
            }
        }

        NodeDriftState {
            drifted: node.enabled && !reasons.is_empty(),
            drift_reasons: if node.enabled { reasons } else { Vec::new() },
            desired_config_sha256,
            desired_files_sha256,
        }
    }
}

// ---------------------------------------------------------------------------
// Dashboard & Audit
// ---------------------------------------------------------------------------

pub(crate) async fn dashboard(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let (nodes, recent_audit, drift_ctx): (Vec<NodeRow>, Vec<AuditRow>, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes ORDER BY sort_order ASC, name ASC")
            .fetch_all(&state.db),
        sqlx::query_as("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 20")
            .fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;

    let mut online = 0usize;
    let mut offline = 0usize;
    let mut degraded = 0usize;
    let mut drifted = 0usize;
    let mut total_active_conns = 0i64;
    let mut total_pool_streams = 0i64;
    let mut total_pool_waiters = 0i64;
    let mut total_stream_bytes_in = 0u64;
    let mut total_stream_bytes_out = 0u64;
    let mut total_stream_bps_in = 0u64;
    let mut total_stream_bps_out = 0u64;
    let mut total_http_bps_in = 0u64;
    let mut total_http_bps_out = 0u64;
    let mut total_http_rps = 0.0_f64;
    let mut expiring_certs = Vec::new();

    for n in &nodes {
        let is_live = matches!(n.status.as_str(), "online" | "degraded");
        match n.status.as_str() {
            "online" => online += 1,
            "degraded" => degraded += 1,
            _ => offline += 1,
        }
        if drift_ctx.evaluate_node(n).drifted {
            drifted += 1;
        }
        if let Some(m) = &n.last_metrics
            && let Some(raddy) = m.get("raddy")
        {
            if is_live {
                if let Some(ac) = raddy.get("active_connections") {
                    for k in ["http", "https", "stream", "websocket"] {
                        total_active_conns += ac.get(k).and_then(Value::as_i64).unwrap_or(0);
                    }
                }
                if let Some(pool) = raddy.get("pool") {
                    total_pool_streams += pool
                        .get("active_streams")
                        .and_then(Value::as_i64)
                        .unwrap_or(0);
                    total_pool_waiters += pool.get("waiters").and_then(Value::as_i64).unwrap_or(0);
                }
                total_http_bps_in += raddy
                    .get("http_rx_bps")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                total_http_bps_out += raddy
                    .get("http_tx_bps")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                total_http_rps += raddy.get("http_rps").and_then(Value::as_f64).unwrap_or(0.0);
            }
            if let Some(st) = raddy.get("stream") {
                total_stream_bytes_in += st.get("bytes_in").and_then(Value::as_u64).unwrap_or(0);
                total_stream_bytes_out += st.get("bytes_out").and_then(Value::as_u64).unwrap_or(0);
                if is_live {
                    total_stream_bps_in += st
                        .get("bytes_in_per_sec")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    total_stream_bps_out += st
                        .get("bytes_out_per_sec")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                }
            }
            if is_live
                && let Some(certs) = raddy.get("cert_expiry_seconds").and_then(Value::as_object)
            {
                for (host, secs) in certs {
                    if let Some(remaining) = secs.as_i64()
                        && remaining < 14 * 86_400
                    {
                        expiring_certs.push(json!({
                            "node_id": n.id,
                            "node_name": n.name,
                            "host": host,
                            "remaining_secs": remaining,
                        }));
                    }
                }
            }
        }
        if let Some(ref enc) = n.node_cert_enc
            && let Ok(b64) = decrypt_node_cert(&state.cipher, n.id, enc)
            && let Ok(raw_json) = STANDARD.decode(b64.trim())
            && let Ok(bundle) = serde_json::from_slice::<NodeCertBundle>(&raw_json)
            && let Ok(meta) = crate::acme::parse_cert_metadata(&bundle.server_cert_pem)
            && let Some(not_after) = meta.not_after
        {
            let remaining = (not_after - chrono::Utc::now()).num_seconds();
            if remaining < 30 * 86_400 {
                expiring_certs.push(json!({
                    "node_id": n.id,
                    "node_name": n.name,
                    "host": "NODE_CERT (mTLS)",
                    "remaining_secs": remaining,
                }));
            }
        }
    }

    Ok(Json(json!({
        "fleet": {
            "total": nodes.len(),
            "online": online,
            "degraded": degraded,
            "offline": offline,
            "drifted": drifted,
            "active_connections": total_active_conns,
            "pool_active_streams": total_pool_streams,
            "pool_waiters": total_pool_waiters,
            "stream_bytes_in": total_stream_bytes_in,
            "stream_bytes_out": total_stream_bytes_out,
            "stream_bps_in": total_stream_bps_in,
            "stream_bps_out": total_stream_bps_out,
            "http_bps_in": total_http_bps_in,
            "http_bps_out": total_http_bps_out,
            "http_rps": (total_http_rps * 100.0).round() / 100.0,
        },
        "expiring_certs": expiring_certs,
        "recent_audit": recent_audit,
    })))
}

async fn list_audit(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<AuditRow>>> {
    let rows: Vec<AuditRow> =
        sqlx::query_as("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100")
            .fetch_all(&state.db)
            .await?;
    Ok(Json(rows))
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

pub(crate) async fn list_nodes(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<NodeView>>> {
    let (rows, drift_ctx): (Vec<NodeRow>, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes ORDER BY sort_order ASC, name ASC")
            .fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let out = rows
        .into_iter()
        .map(|node| {
            let drift = drift_ctx.evaluate_node(&node);
            NodeView::from_parts(node, drift, &drift_ctx)
        })
        .collect();
    Ok(Json(out))
}

async fn reorder_nodes(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<ReorderReq>,
) -> ApiResult<Json<Value>> {
    let ids = dedup_uuids(&req.ids);
    if ids.is_empty() || ids.len() > MAX_REORDER_ITEMS {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!("ids must contain between 1 and {MAX_REORDER_ITEMS} items"),
        ));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE nodes AS n
         SET sort_order = (u.ord - 1)::INT
         FROM UNNEST($1::UUID[]) WITH ORDINALITY AS u(id, ord)
         WHERE n.id = u.id",
    )
    .bind(&ids)
    .execute(&mut *tx)
    .await?;

    let offset = ids.len() as i32;
    sqlx::query(
        "WITH rest AS (
             SELECT id, (ROW_NUMBER() OVER (ORDER BY sort_order ASC, name ASC) - 1)::INT AS rn
             FROM nodes
             WHERE NOT (id = ANY($1::UUID[]))
         )
         UPDATE nodes AS n
         SET sort_order = $2 + rest.rn
         FROM rest
         WHERE n.id = rest.id",
    )
    .bind(&ids)
    .bind(offset)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "node.reorder",
        "node",
        "list",
        json!({ "count": ids.len() }),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn get_node(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (node, file_ids, cert_ids, drift_ctx): (
        NodeRow,
        Vec<(Uuid,)>,
        Vec<(Uuid,)>,
        FleetDriftContext,
    ) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db),
        sqlx::query_as("SELECT file_id FROM node_files WHERE node_id = $1")
            .bind(id)
            .fetch_all(&state.db),
        sqlx::query_as("SELECT cert_id FROM node_certificates WHERE node_id = $1")
            .bind(id)
            .fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let drift = drift_ctx.evaluate_node(&node);
    let view = NodeView::from_parts(node, drift, &drift_ctx);
    let mut val = serde_json::to_value(&view).unwrap_or_default();
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "file_ids".to_owned(),
            json!(file_ids.into_iter().map(|(fid,)| fid).collect::<Vec<_>>()),
        );
        obj.insert(
            "cert_ids".to_owned(),
            json!(cert_ids.into_iter().map(|(cid,)| cid).collect::<Vec<_>>()),
        );
    }
    Ok(Json(val))
}

fn is_safe_identifier_token(s: &str, max_len: usize) -> bool {
    !s.is_empty()
        && s.len() <= max_len
        && s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// Validates node name, region, host (strict IPv4/IPv6 or RFC hostname without URL/port/userinfo
/// injection), agent port (`1..=65535`), and config format (`caddyfile` or `json`).
///
/// `name` and `region` are interpolated into `{{node.name}}` and `{{node.region}}` in both
/// Raddyfile and JSON templates, so quotes, whitespace, braces, comments, and control characters
/// are strictly rejected.
pub(crate) fn validate_node_fields(
    name: &str,
    host: &str,
    agent_port: i32,
    region: &str,
    format: &str,
) -> Result<(), ApiError> {
    let trimmed_name = name.trim();
    if !is_safe_identifier_token(trimmed_name, 64) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "name must be 1..=64 chars starting with a letter/digit and using only [A-Za-z0-9._-]"
                .into(),
        ));
    }
    let trimmed_region = region.trim();
    if !trimmed_region.is_empty() && !is_safe_identifier_token(trimmed_region, 64) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "region must be empty or 1..=64 chars starting with a letter/digit and using only [A-Za-z0-9._-]"
                .into(),
        ));
    }
    validate_node_host(host)?;
    if !(1..=65535).contains(&agent_port) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "agent_port must be 1..=65535".into(),
        ));
    }
    if format != "caddyfile" && format != "json" {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "format must be 'caddyfile' or 'json'".into(),
        ));
    }
    Ok(())
}

fn validate_node_host(host: &str) -> Result<(), ApiError> {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.len() > 253 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "host must be a non-empty IP address or hostname".into(),
        ));
    }
    if trimmed.chars().any(|c| {
        c.is_whitespace() || c.is_control() || matches!(c, '/' | '@' | '?' | '#' | '\\' | '%')
    }) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "host contains forbidden URL characters".into(),
        ));
    }

    // Allow bracketed IPv6 only when the inner value parses strictly as an IPv6 address.
    let candidate = if trimmed.starts_with('[') || trimmed.ends_with(']') {
        let Some(inner) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) else {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "invalid bracketed IPv6 host".into(),
            ));
        };
        if inner.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "invalid bracketed IPv6 host".into(),
            ));
        }
        inner
    } else {
        trimmed
    };

    if let Ok(ip) = candidate.parse::<IpAddr>() {
        // Block cloud instance metadata endpoints (169.254.169.254 and IPv4-mapped ::ffff:169.254.169.254).
        let is_metadata = match ip {
            IpAddr::V4(v4) => v4.octets() == [169, 254, 169, 254],
            IpAddr::V6(v6) => v6
                .to_ipv4_mapped()
                .is_some_and(|v4| v4.octets() == [169, 254, 169, 254]),
        };
        if is_metadata {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "cloud metadata IP address is not allowed as node host".into(),
            ));
        }
        return Ok(());
    }

    // Not a valid IP address: reject any embedded `:port` and validate as RFC 1123 hostname.
    if candidate.contains(':') {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "host must not include an embedded port; use agent_port instead".into(),
        ));
    }
    let valid_hostname = !candidate.starts_with('.')
        && !candidate.ends_with('.')
        && !candidate.contains("..")
        && candidate.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        });
    if !valid_hostname {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "host must be a valid IP address or DNS hostname".into(),
        ));
    }
    Ok(())
}

pub(crate) const DEFAULT_RADDY_IMAGE: &str = "ghcr.io/raddyserver/raddy:v0.6.1";
pub(crate) const DEFAULT_AGENT_IMAGE: &str = "ghcr.io/raddyserver/agent:v0.1.0-rc.9";

pub(crate) fn build_node_compose_yaml(agent_port: i32, node_cert: &str, format: &str) -> String {
    let raddy_image = std::env::var("RADDY_IMAGE")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_RADDY_IMAGE.to_owned());
    let agent_image = std::env::var("AGENT_IMAGE")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_AGENT_IMAGE.to_owned());

    let is_json = format.eq_ignore_ascii_case("json");
    let raddy_entrypoint = if is_json {
        "\n    entrypoint: [\"/usr/local/bin/raddy\", \"--config\", \"/etc/raddy/raddy.json\"]\n    command: [\"run\"]"
    } else {
        ""
    };
    let agent_config_env = if is_json {
        "\n      RADDY_CONFIG_PATH: /etc/raddy/raddy.json"
    } else {
        ""
    };

    format!(
        r#"services:
  raddy:
    image: {raddy_image}{raddy_entrypoint}
    restart: unless-stopped
    network_mode: host
    cap_add:
      - NET_BIND_SERVICE
    ulimits:
      nofile:
        soft: 1000000
        hard: 1000000
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    environment:
      RADDY_DATA_DIR: /data
    volumes:
      - raddy_etc:/etc/raddy
      - raddy_data:/data

  agent:
    image: {agent_image}
    restart: unless-stopped
    depends_on:
      raddy:
        condition: service_started
    network_mode: host
    pid: "service:raddy"
    ulimits:
      nofile:
        soft: 1000000
        hard: 1000000
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
    environment:
      AGENT_PORT: "{agent_port}"
      NODE_CERT: "{node_cert}"{agent_config_env}
    volumes:
      - raddy_etc:/etc/raddy

volumes:
  raddy_etc:
  raddy_data:
"#
    )
}

pub(crate) fn build_agent_env_snippet(agent_port: i32, node_cert: &str, format: &str) -> String {
    let config_path = if format.eq_ignore_ascii_case("json") {
        "/etc/raddy/raddy.json"
    } else {
        "/etc/raddy/Raddyfile"
    };
    format!(
        "AGENT_PORT={agent_port}\nNODE_CERT={node_cert}\nRADDY_BIN=/usr/local/bin/raddy\nRADDY_CONFIG_PATH={config_path}\n# RADDY_METRICS_URL is optional; raddy-agent auto-discovers /etc/raddy/metrics.sock and /run/raddy/metrics.sock\n"
    )
}

pub(crate) fn build_systemd_snippet(agent_port: i32, node_cert: &str, format: &str) -> String {
    let config_path = if format.eq_ignore_ascii_case("json") {
        "/etc/raddy/raddy.json"
    } else {
        "/etc/raddy/Raddyfile"
    };
    format!(
        r#"# 1. Ensure system user exists & write /etc/raddy/agent.env (0600, owned by raddy:raddy)
id -u raddy >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin raddy
sudo install -d -m 0750 -o raddy -g raddy /etc/raddy /etc/raddy/managed
sudo tee /etc/raddy/agent.env > /dev/null <<'EOF'
AGENT_PORT={agent_port}
NODE_CERT={node_cert}
RADDY_BIN=/usr/local/bin/raddy
RADDY_CONFIG_PATH={config_path}
EOF
sudo chown raddy:raddy /etc/raddy/agent.env
sudo chmod 0600 /etc/raddy/agent.env

# 2. Install & start raddy-agent.service (runs as User=raddy alongside raddy.service)
sudo tee /etc/systemd/system/raddy-agent.service > /dev/null <<'EOF'
[Unit]
Description=Raddy Node Agent (mTLS configuration & telemetry daemon)
After=network-online.target raddy.service
Wants=network-online.target

[Service]
Type=simple
User=raddy
Group=raddy
UMask=0027
EnvironmentFile=/etc/raddy/agent.env
ExecStart=/usr/local/bin/raddy-agent
Restart=on-failure
RestartSec=3s
KillMode=process
LimitNOFILE=262144
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectHome=true
ProtectSystem=strict
MemoryDenyWriteExecute=true
ReadWritePaths=/etc/raddy -/run/raddy

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now raddy-agent.service
"#
    )
}

fn encrypt_node_cert(cipher: &SecretCipher, id: Uuid, node_cert: &str) -> Result<String, ApiError> {
    let aad = format!("node_cert:{id}");
    cipher
        .encrypt_with_aad(node_cert, aad.as_bytes())
        .map_err(|err| {
            tracing::error!(node_id = %id, error = %err, "failed to encrypt node setup certificate");
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal encryption error".into(),
            )
        })
}

fn decrypt_node_cert(cipher: &SecretCipher, id: Uuid, enc: &str) -> Result<String, ApiError> {
    let aad = format!("node_cert:{id}");
    cipher.decrypt_with_aad(enc, aad.as_bytes()).map_err(|err| {
        tracing::error!(node_id = %id, error = %err, "failed to decrypt stored node certificate");
        ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not decrypt stored node certificate".into(),
        )
    })
}

pub(crate) async fn create_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateNodeReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    validate_node_fields(
        &req.name,
        &req.host,
        req.agent_port,
        &req.region,
        &req.format,
    )?;
    let id = Uuid::new_v4();
    let (node_cert, cert_sha256) = state.pki_snapshot().issue_node_cert()?;
    let node_cert_enc = encrypt_node_cert(&state.cipher, id, &node_cert)?;

    let mut tx = state.db.begin().await?;
    let node: NodeRow = sqlx::query_as(
        "INSERT INTO nodes (id, name, host, agent_port, region, tags, group_id, template_id, format, override_body, vars, cert_sha256, node_cert_enc, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, COALESCE((SELECT MAX(sort_order) + 1 FROM nodes), 0))
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.host.trim())
    .bind(req.agent_port)
    .bind(req.region.trim())
    .bind(&req.tags)
    .bind(req.group_id)
    .bind(req.template_id)
    .bind(&req.format)
    .bind(&req.override_body)
    .bind(&req.vars)
    .bind(&cert_sha256)
    .bind(&node_cert_enc)
    .fetch_one(&mut *tx)
    .await?;

    for file_id in &req.file_ids {
        sqlx::query(
            "INSERT INTO node_files (node_id, file_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(file_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "node.create",
        "node",
        &id.to_string(),
        json!({ "name": node.name, "host": node.host, "port": node.agent_port }),
    )
    .await;

    let env_snippet = build_agent_env_snippet(node.agent_port, &node_cert, &node.format);
    let compose_yaml = build_node_compose_yaml(node.agent_port, &node_cert, &node.format);
    let systemd_snippet = build_systemd_snippet(node.agent_port, &node_cert, &node.format);
    let drift_ctx = FleetDriftContext::load(&state).await?;
    let drift = drift_ctx.evaluate_node(&node);
    let view = NodeView::from_parts(node, drift, &drift_ctx);

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "node": view,
            "node_cert": node_cert,
            "agent_env_snippet": env_snippet,
            "agent_compose_yaml": compose_yaml,
            "agent_systemd_snippet": systemd_snippet,
        })),
    ))
}

pub(crate) async fn update_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateNodeReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    let mut node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;

    if let Some(name) = req.name {
        node.name = name.trim().to_owned();
    }
    if let Some(host) = req.host {
        node.host = host.trim().to_owned();
    }
    if let Some(port) = req.agent_port {
        node.agent_port = port;
    }
    if let Some(region) = req.region {
        node.region = region.trim().to_owned();
    }
    if let Some(tags) = req.tags {
        node.tags = tags;
    }
    if let Some(enabled) = req.enabled {
        node.enabled = enabled;
    }
    if let Some(group_id) = req.group_id {
        node.group_id = group_id;
    }
    if let Some(template_id) = req.template_id {
        node.template_id = template_id;
    }
    if let Some(format) = req.format {
        node.format = format;
    }
    if let Some(override_body) = req.override_body {
        node.override_body = override_body;
    }
    if let Some(vars) = req.vars {
        node.vars = vars;
    }

    validate_node_fields(
        &node.name,
        &node.host,
        node.agent_port,
        &node.region,
        &node.format,
    )?;

    // NODE_CERT is address- and name-independent (fingerprint-pinned to Panel Root CA),
    // so changing host, name, agent_port, region, or format preserves the existing node certificate.
    let updated: NodeRow = sqlx::query_as(
        "UPDATE nodes
         SET name = $2, host = $3, agent_port = $4, region = $5, tags = $6,
             enabled = $7, group_id = $8, template_id = $9, format = $10, override_body = $11, vars = $12,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(&node.name)
    .bind(&node.host)
    .bind(node.agent_port)
    .bind(&node.region)
    .bind(&node.tags)
    .bind(node.enabled)
    .bind(node.group_id)
    .bind(node.template_id)
    .bind(&node.format)
    .bind(&node.override_body)
    .bind(&node.vars)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(file_ids) = req.file_ids {
        sqlx::query("DELETE FROM node_files WHERE node_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        for fid in file_ids {
            sqlx::query(
                "INSERT INTO node_files (node_id, file_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(fid)
            .execute(&mut *tx)
            .await?;
        }
    }

    if let Some(cert_ids) = req.cert_ids {
        sqlx::query("DELETE FROM node_certificates WHERE node_id = $1 AND NOT (cert_id = ANY($2))")
            .bind(id)
            .bind(&cert_ids)
            .execute(&mut *tx)
            .await?;
        for cid in cert_ids {
            sqlx::query(
                "INSERT INTO node_certificates (node_id, cert_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(cid)
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "node.update",
        "node",
        &id.to_string(),
        json!({
            "name": updated.name,
            "host": updated.host,
            "cert_reissued": false,
        }),
    )
    .await;

    let drift_ctx = FleetDriftContext::load(&state).await?;
    let drift = drift_ctx.evaluate_node(&updated);
    let view = NodeView::from_parts(updated, drift, &drift_ctx);
    let mut out = serde_json::to_value(&view).unwrap_or_default();
    if let Some(obj) = out.as_object_mut() {
        obj.insert("cert_reissued".to_owned(), json!(false));
    }

    Ok(Json(out))
}

pub(crate) async fn delete_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let deleted: Option<(Option<String>,)> =
        sqlx::query_as("DELETE FROM nodes WHERE id = $1 RETURNING cert_sha256")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let Some((old_sha,)) = deleted else {
        return Err(ApiError(StatusCode::NOT_FOUND, "node not found".into()));
    };
    if let Some(sha) = old_sha {
        state.agent_client().evict_pinned_cert(&sha);
    }
    state.remove_node_deploy_lock(id);
    state.remove_node_poll_lock(id);
    record_audit(
        &state,
        &user.username,
        "node.delete",
        "node",
        &id.to_string(),
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

async fn get_node_setup(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    if let Some(enc) = node.node_cert_enc.as_deref() {
        let node_cert = decrypt_node_cert(&state.cipher, id, enc)?;
        let compose_yaml = build_node_compose_yaml(node.agent_port, &node_cert, &node.format);
        let env_snippet = build_agent_env_snippet(node.agent_port, &node_cert, &node.format);
        let systemd_snippet = build_systemd_snippet(node.agent_port, &node_cert, &node.format);
        Ok(Json(json!({
            "has_stored_cert": true,
            "cert_sha256": node.cert_sha256,
            "agent_port": node.agent_port,
            "format": node.format,
            "node_cert": node_cert,
            "agent_compose_yaml": compose_yaml,
            "agent_env_snippet": env_snippet,
            "agent_systemd_snippet": systemd_snippet,
        })))
    } else {
        Ok(Json(json!({
            "has_stored_cert": false,
            "cert_sha256": node.cert_sha256,
            "agent_port": node.agent_port,
            "format": node.format,
            "node_cert": null,
            "agent_compose_yaml": null,
            "agent_env_snippet": null,
            "agent_systemd_snippet": null,
        })))
    }
}

async fn rotate_node_cert(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let (node_cert, new_sha256) = state.pki_snapshot().issue_node_cert()?;
    let node_cert_enc = encrypt_node_cert(&state.cipher, id, &node_cert)?;
    sqlx::query(
        "UPDATE nodes SET cert_sha256 = $2, node_cert_enc = $3, updated_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .bind(&new_sha256)
    .bind(&node_cert_enc)
    .execute(&state.db)
    .await?;
    if let Some(old_sha) = node.cert_sha256.as_deref() {
        state.agent_client().evict_pinned_cert(old_sha);
    }
    record_audit(
        &state,
        &user.username,
        "node.rotate_cert",
        "node",
        &id.to_string(),
        json!({ "name": node.name, "cert_sha256": new_sha256 }),
    )
    .await;
    let compose_yaml = build_node_compose_yaml(node.agent_port, &node_cert, &node.format);
    let systemd_snippet = build_systemd_snippet(node.agent_port, &node_cert, &node.format);
    Ok(Json(json!({
        "has_stored_cert": true,
        "node_cert": node_cert,
        "cert_sha256": new_sha256,
        "agent_env_snippet": build_agent_env_snippet(node.agent_port, &node_cert, &node.format),
        "agent_compose_yaml": compose_yaml,
        "agent_systemd_snippet": systemd_snippet,
    })))
}

pub(crate) async fn poll_node_now(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<NodeView>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    poll_one_node(
        &state,
        node.id,
        &node.host,
        node.agent_port,
        node.cert_sha256.as_deref(),
        Some((node.last_seen_at, node.last_metrics)),
    )
    .await;
    let (refreshed, drift_ctx): (NodeRow, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let drift = drift_ctx.evaluate_node(&refreshed);
    Ok(Json(NodeView::from_parts(refreshed, drift, &drift_ctx)))
}

#[derive(Deserialize)]
pub(crate) struct MetricsQuery {
    pub(crate) minutes: Option<i64>,
}

pub(crate) async fn node_metrics(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
    Query(q): Query<MetricsQuery>,
) -> ApiResult<Json<Vec<MetricPointRow>>> {
    let minutes = q.minutes.unwrap_or(60).clamp(5, 14 * 24 * 60);
    let rows: Vec<MetricPointRow> = sqlx::query_as(
        "SELECT recorded_at, payload FROM (
             SELECT recorded_at, payload
             FROM node_metrics
             WHERE node_id = $1 AND recorded_at >= NOW() - ($2::bigint * INTERVAL '1 minute')
             ORDER BY recorded_at DESC
             LIMIT 500
         ) sub
         ORDER BY recorded_at ASC",
    )
    .bind(id)
    .bind(minutes)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

fn decrypt_managed_file_content(
    cipher: &SecretCipher,
    id: Uuid,
    stored: &str,
) -> Result<String, ApiError> {
    if SecretCipher::is_encrypted(stored) {
        let aad = format!("managed_file:{id}");
        cipher.decrypt_with_aad(stored, aad.as_bytes()).map_err(|err| {
            tracing::error!(file_id = %id, error = %err, "could not decrypt secret managed file");
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "could not decrypt secret managed file".into(),
            )
        })
    } else {
        // Transparent backwards-compatible fallback for legacy plaintext rows.
        Ok(stored.to_owned())
    }
}

async fn load_node_payload_files(
    state: &AppState,
    node_id: Uuid,
) -> ApiResult<Vec<AgentManagedFile>> {
    let files: Vec<ManagedFileRow> = sqlx::query_as(
        "SELECT mf.*
         FROM managed_files mf
         INNER JOIN node_files nf ON nf.file_id = mf.id
         WHERE nf.node_id = $1
         ORDER BY mf.rel_path ASC",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;

    let mut payload_files = Vec::with_capacity(files.len());
    for f in files {
        let content = if f.is_secret {
            decrypt_managed_file_content(&state.cipher, f.id, &f.content)?
        } else {
            f.content
        };
        payload_files.push(AgentManagedFile {
            rel_path: f.rel_path,
            content,
            is_secret: f.is_secret,
        });
    }

    // Also include any issued managed TLS certificates attached to this node.
    let certs: Vec<CertificateRow> = sqlx::query_as(
        "SELECT c.*
         FROM certificates c
         INNER JOIN node_certificates nc ON nc.cert_id = c.id
         WHERE nc.node_id = $1
           AND c.cert_pem IS NOT NULL
           AND c.key_pem_enc IS NOT NULL
         ORDER BY c.name ASC",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;

    for cert in certs {
        if let (Some(cert_pem), Some(key_enc)) = (cert.cert_pem, cert.key_pem_enc) {
            let key_aad = format!("certificate_key:{}", cert.id);
            let key_pem = state
                .cipher
                .decrypt_with_aad(&key_enc, key_aad.as_bytes())
                .map_err(|err| {
                    tracing::error!(
                        cert_id = %cert.id,
                        cert_name = %cert.name,
                        error = %err,
                        "could not decrypt certificate private key"
                    );
                    ApiError(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!(
                            "could not decrypt private key for certificate {}",
                            cert.name
                        ),
                    )
                })?;
            payload_files.push(AgentManagedFile {
                rel_path: format!("certs/{}.crt", cert.name),
                content: cert_pem,
                is_secret: false,
            });
            payload_files.push(AgentManagedFile {
                rel_path: format!("certs/{}.key", cert.name),
                content: key_pem,
                is_secret: true,
            });
        }
    }

    Ok(payload_files)
}

struct RenderedNodeConfig {
    format: String,
    rendered: String,
    sha256: String,
    unresolved: Vec<String>,
    secret_values: Vec<String>,
    files: Vec<AgentManagedFile>,
}

async fn resolve_node_render(state: &AppState, node: &NodeRow) -> ApiResult<RenderedNodeConfig> {
    let (template, gvar_rows, group_row): (
        Option<TemplateRow>,
        Vec<GlobalVarRow>,
        Option<NodeGroupRow>,
    ) = tokio::try_join!(
        async {
            if let Some(tid) = node.template_id {
                sqlx::query_as("SELECT * FROM templates WHERE id = $1")
                    .bind(tid)
                    .fetch_optional(&state.db)
                    .await
            } else {
                Ok(None)
            }
        },
        sqlx::query_as("SELECT * FROM global_vars").fetch_all(&state.db),
        async {
            if let Some(gid) = node.group_id {
                sqlx::query_as("SELECT * FROM node_groups WHERE id = $1")
                    .bind(gid)
                    .fetch_optional(&state.db)
                    .await
            } else {
                Ok(None)
            }
        },
    )?;

    let (raw_body, format) = if let Some(override_body) = node
        .override_body
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        (override_body.to_owned(), node.format.clone())
    } else if let Some(tpl) = &template {
        (tpl.body.clone(), tpl.format.clone())
    } else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "node has neither a template nor an override config body".into(),
        ));
    };

    let global_map = decrypt_global_var_map(&state.cipher, &gvar_rows);
    let group_map = group_row
        .as_ref()
        .map(|g| decrypt_node_group_var_map(&state.cipher, g));
    let group_name = group_row.as_ref().map(|g| g.name.as_str()).unwrap_or("");

    let layered = resolve_layered_vars(
        Some(&raw_body),
        &global_map,
        template.as_ref().map(|t| &t.default_vars),
        group_map.as_ref(),
        &node.vars,
        NodeBuiltinVars {
            name: &node.name,
            host: &node.host,
            region: &node.region,
            group: group_name,
        },
    );
    let rendered = render_config_with_vars(&format, &raw_body, &layered.real_vars, false);

    let payload_files = load_node_payload_files(state, node.id).await?;

    Ok(RenderedNodeConfig {
        format,
        rendered: rendered.rendered,
        sha256: rendered.sha256,
        unresolved: rendered.unresolved,
        secret_values: layered.secret_values,
        files: payload_files,
    })
}

async fn render_node_config(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let resolved = resolve_node_render(&state, &node).await?;
    let safe_rendered = redact_secrets_in_text(&resolved.rendered, &resolved.secret_values);
    Ok(Json(json!({
        "format": resolved.format,
        "rendered": safe_rendered,
        "sha256": resolved.sha256,
        "unresolved_vars": resolved.unresolved,
        "files": resolved.files.iter().map(|f| json!({
            "rel_path": f.rel_path,
            "is_secret": f.is_secret,
            "bytes": f.content.len(),
        })).collect::<Vec<_>>(),
    })))
}

pub(crate) async fn node_effective_vars(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (node, drift_ctx): (NodeRow, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let tpl = node
        .template_id
        .and_then(|tid| drift_ctx.templates.get(&tid));
    let active_body = node
        .override_body
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| tpl.map(|t| t.body.as_str()));
    let grp = node
        .group_id
        .and_then(|gid| drift_ctx.node_groups.get(&gid));
    let layered = drift_ctx.resolve_vars_for_node(&node, tpl, active_body);

    Ok(Json(json!({
        "node_id": node.id,
        "node_name": node.name,
        "group_id": node.group_id,
        "group_name": grp.map(|g| g.name.as_str()),
        "group_color": grp.map(|g| g.color.as_str()),
        "template_id": node.template_id,
        "template_name": tpl.map(|t| t.name.as_str()),
        "variables": layered.effective,
        "template_placeholders": layered.template_placeholders,
        "unresolved_vars": layered.unresolved_vars,
    })))
}

pub(crate) async fn diff_node_config(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (node, drift_ctx): (NodeRow, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let drift = drift_ctx.evaluate_node(&node);

    let resolved = match resolve_node_render(&state, &node).await {
        Ok(r) => r,
        Err(_) => {
            return Ok(Json(json!({
                "has_config": false,
                "format": node.format,
                "baseline_source": "none",
                "current_sha256": node.active_config_sha256,
                "desired_sha256": null,
                "unresolved_vars": [],
                "drifted": drift.drifted,
                "drift_reasons": drift.drift_reasons,
                "files_changed": drift.drift_reasons.contains(&"files"),
                "files": [],
                "diff": compute_line_diff("", ""),
            })));
        }
    };

    let mut baseline_source = "none";
    let mut current_content = String::new();
    let mut current_sha256: Option<String> = None;

    if matches!(node.status.as_str(), "online" | "degraded")
        && let Ok(Ok(live)) = tokio::time::timeout(
            Duration::from_secs(3),
            state.agent_client().live_config(
                &node.host,
                node.agent_port,
                node.cert_sha256.as_deref(),
            ),
        )
        .await
    {
        baseline_source = "live_agent";
        if live.exists {
            current_sha256 = live.sha256.or_else(|| Some(sha256_str(&live.content)));
            current_content = live.content;
        }
    }

    if baseline_source == "none" {
        let last_rev: Option<(Uuid, String, String)> = sqlx::query_as(
            "SELECT id, rendered_content, sha256
             FROM config_revisions
             WHERE node_id = $1 AND status = 'applied'
             ORDER BY revision_num DESC
             LIMIT 1",
        )
        .bind(id)
        .fetch_optional(&state.db)
        .await?;
        if let Some((rev_id, rev_content, rev_sha)) = last_rev {
            baseline_source = "last_revision";
            current_content = decrypt_revision_content(&state.cipher, rev_id, &rev_content);
            current_sha256 = Some(rev_sha);
        }
    }

    let mut diff = compute_line_diff(&current_content, &resolved.rendered);
    let mut secret_vals = drift_ctx.all_secret_values();
    for s in &resolved.secret_values {
        if !s.is_empty() && !secret_vals.contains(s) {
            secret_vals.push(s.clone());
        }
    }
    secret_vals.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    redact_secrets_in_diff(&mut diff, &secret_vals);
    let files_summary: Vec<Value> = resolved
        .files
        .iter()
        .map(|f| {
            json!({
                "rel_path": f.rel_path,
                "is_secret": f.is_secret,
                "bytes": f.content.len(),
                "sha256": sha256_str(&f.content),
            })
        })
        .collect();

    Ok(Json(json!({
        "has_config": true,
        "format": resolved.format,
        "baseline_source": baseline_source,
        "current_sha256": current_sha256,
        "desired_sha256": resolved.sha256,
        "unresolved_vars": resolved.unresolved,
        "drifted": drift.drifted,
        "drift_reasons": drift.drift_reasons,
        "files_changed": drift.drift_reasons.contains(&"files"),
        "files": files_summary,
        "diff": diff,
    })))
}

pub(crate) async fn sync_drifted_nodes(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
) -> ApiResult<Json<Value>> {
    let (nodes, drift_ctx): (Vec<NodeRow>, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as(
            "SELECT * FROM nodes WHERE enabled = TRUE ORDER BY sort_order ASC, name ASC"
        )
        .fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;

    let drifted_nodes: Vec<(NodeRow, NodeDriftState)> = nodes
        .into_iter()
        .filter_map(|n| {
            let d = drift_ctx.evaluate_node(&n);
            d.drifted.then_some((n, d))
        })
        .collect();

    let mut synced = 0usize;
    let mut failed = 0usize;
    let mut results = Vec::with_capacity(drifted_nodes.len());

    for (node, drift) in &drifted_nodes {
        let (ok, outcome) = match resolve_node_render(&state, node).await {
            Ok(resolved) if resolved.unresolved.is_empty() => {
                match execute_node_deploy(
                    &state,
                    node,
                    &user.username,
                    resolved.format,
                    resolved.rendered,
                    resolved.sha256,
                    resolved.files,
                )
                .await
                {
                    Ok(v) => {
                        let deploy_ok = v.get("ok").and_then(Value::as_bool).unwrap_or(false);
                        (deploy_ok, v)
                    }
                    Err(e) => (false, json!({ "ok": false, "error": e.1 })),
                }
            }
            Ok(resolved) => (
                false,
                json!({
                    "ok": false,
                    "error": format!("unresolved vars: {}", resolved.unresolved.join(", "))
                }),
            ),
            Err(e) => (false, json!({ "ok": false, "error": e.1 })),
        };
        if ok {
            synced += 1;
        } else {
            failed += 1;
        }
        results.push(json!({
            "node_id": node.id,
            "node_name": node.name,
            "ok": ok,
            "drift_reasons": drift.drift_reasons,
            "outcome": outcome,
        }));
    }

    record_audit(
        &state,
        &user.username,
        "fleet.sync_drifted",
        "fleet",
        "drifted",
        json!({
            "total": drifted_nodes.len(),
            "synced": synced,
            "failed": failed,
        }),
    )
    .await;

    Ok(Json(json!({
        "ok": failed == 0,
        "total": drifted_nodes.len(),
        "synced": synced,
        "failed": failed,
        "results": results,
    })))
}

pub(crate) async fn fetch_live_config(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (node, drift_ctx): (NodeRow, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
            .bind(id)
            .fetch_one(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let mut live = state
        .agent_client()
        .live_config(&node.host, node.agent_port, node.cert_sha256.as_deref())
        .await
        .map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    let secret_vals = drift_ctx.all_secret_values();
    if !secret_vals.is_empty() {
        live.content = redact_secrets_in_text(&live.content, &secret_vals);
    }
    Ok(Json(serde_json::to_value(live).unwrap_or_default()))
}

async fn validate_node_config(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let resolved = resolve_node_render(&state, &node).await?;
    let result = state
        .agent_client()
        .deploy(
            &node.host,
            node.agent_port,
            node.cert_sha256.as_deref(),
            &AgentDeployRequest {
                revision_id: None,
                format: resolved.format,
                content: resolved.rendered,
                files: resolved.files,
                dry_run: true,
            },
        )
        .await
        .map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    Ok(Json(json!({
        "sha256": resolved.sha256,
        "unresolved_vars": resolved.unresolved,
        "result": result,
    })))
}

async fn execute_node_deploy(
    state: &AppState,
    node: &NodeRow,
    actor: &str,
    format: String,
    rendered: String,
    sha256: String,
    files: Vec<AgentManagedFile>,
) -> ApiResult<Value> {
    // Serialize concurrent deploys per node so revision_num allocation, agent swaps,
    // and last_deployed_sha256 updates never race.
    let node_lock = state.node_deploy_lock(node.id);
    let _deploy_guard = node_lock.lock().await;

    let mut tx = state.db.begin().await?;
    let _: (Uuid,) = sqlx::query_as("SELECT id FROM nodes WHERE id = $1 FOR UPDATE")
        .bind(node.id)
        .fetch_one(&mut *tx)
        .await?;
    let next_rev: (i32,) = sqlx::query_as(
        "SELECT COALESCE(MAX(revision_num), 0) + 1 FROM config_revisions WHERE node_id = $1",
    )
    .bind(node.id)
    .fetch_one(&mut *tx)
    .await?;

    let rev_id = Uuid::new_v4();
    let rev_aad = format!("config_revision:{rev_id}");
    let stored_rendered = state
        .cipher
        .encrypt_with_aad(&rendered, rev_aad.as_bytes())
        .map_err(|err| {
            tracing::error!(rev_id = %rev_id, error = %err, "failed to encrypt config revision");
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal encryption error".into(),
            )
        })?;
    sqlx::query(
        "INSERT INTO config_revisions (id, node_id, revision_num, format, rendered_content, sha256, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)",
    )
    .bind(rev_id)
    .bind(node.id)
    .bind(next_rev.0)
    .bind(&format)
    .bind(&stored_rendered)
    .bind(&sha256)
    .bind(actor)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let files_sha256 = compute_payload_files_sha256(&files);
    let agent_res = state
        .agent_client()
        .deploy(
            &node.host,
            node.agent_port,
            node.cert_sha256.as_deref(),
            &AgentDeployRequest {
                revision_id: Some(rev_id.to_string()),
                format,
                content: rendered,
                files,
                dry_run: false,
            },
        )
        .await;

    match agent_res {
        Ok(resp) if resp.ok => {
            sqlx::query(
                "UPDATE config_revisions SET status = 'applied', applied_at = NOW() WHERE id = $1",
            )
            .bind(rev_id)
            .execute(&state.db)
            .await?;
            sqlx::query(
                "UPDATE nodes
                 SET last_deployed_sha256 = $2,
                     last_deployed_files_sha256 = $4,
                     active_config_sha256 = COALESCE($3, $2),
                     last_error = NULL,
                     updated_at = NOW()
                 WHERE id = $1",
            )
            .bind(node.id)
            .bind(&sha256)
            .bind(&resp.active_config_sha256)
            .bind(&files_sha256)
            .execute(&state.db)
            .await?;
            // Sync certificate push status for every issued cert attached to this node.
            let _ = sqlx::query(
                "UPDATE node_certificates nc
                 SET last_pushed_sha256 = c.sha256,
                     last_pushed_at = NOW(),
                     last_push_error = NULL
                 FROM certificates c
                 WHERE nc.cert_id = c.id
                   AND nc.node_id = $1
                   AND c.sha256 IS NOT NULL",
            )
            .bind(node.id)
            .execute(&state.db)
            .await;
            record_audit(
                state,
                actor,
                "node.deploy",
                "node",
                &node.id.to_string(),
                json!({ "revision": next_rev.0, "sha256": sha256, "status": "applied" }),
            )
            .await;
            Ok(json!({
                "ok": true,
                "revision_id": rev_id,
                "revision_num": next_rev.0,
                "result": resp,
            }))
        }
        Ok(resp) => {
            let status = if resp.rolled_back {
                "rolled_back"
            } else {
                "failed"
            };
            let err_msg = resp.error.clone().unwrap_or_else(|| resp.stderr.clone());
            sqlx::query("UPDATE config_revisions SET status = $2, error_output = $3 WHERE id = $1")
                .bind(rev_id)
                .bind(status)
                .bind(&err_msg)
                .execute(&state.db)
                .await?;
            record_audit(
                state,
                actor,
                "node.deploy_failed",
                "node",
                &node.id.to_string(),
                json!({ "revision": next_rev.0, "status": status, "error": err_msg }),
            )
            .await;
            Ok(json!({
                "ok": false,
                "revision_id": rev_id,
                "revision_num": next_rev.0,
                "result": resp,
            }))
        }
        Err(err) => {
            let err_msg = format!("{err:#}");
            sqlx::query(
                "UPDATE config_revisions SET status = 'failed', error_output = $2 WHERE id = $1",
            )
            .bind(rev_id)
            .bind(&err_msg)
            .execute(&state.db)
            .await?;
            Err(ApiError(StatusCode::BAD_GATEWAY, err_msg))
        }
    }
}

pub(crate) async fn deploy_node_config(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let resolved = resolve_node_render(&state, &node).await?;
    if !resolved.unresolved.is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!(
                "unresolved template variables: {}",
                resolved.unresolved.join(", ")
            ),
        ));
    }
    let out = execute_node_deploy(
        &state,
        &node,
        &user.username,
        resolved.format,
        resolved.rendered,
        resolved.sha256,
        resolved.files,
    )
    .await?;
    Ok(Json(out))
}

pub(crate) async fn reload_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let res = state
        .agent_client()
        .reload(&node.host, node.agent_port, node.cert_sha256.as_deref())
        .await
        .map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    record_audit(
        &state,
        &user.username,
        "node.reload",
        "node",
        &id.to_string(),
        json!({ "ok": res.ok }),
    )
    .await;
    Ok(Json(serde_json::to_value(res).unwrap_or_default()))
}

pub(crate) async fn list_revisions(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<RevisionRow>>> {
    let (mut rows, drift_ctx): (Vec<RevisionRow>, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as(
            "SELECT * FROM config_revisions WHERE node_id = $1 ORDER BY revision_num DESC LIMIT 50",
        )
        .bind(id)
        .fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let secret_vals = drift_ctx.all_secret_values();
    for r in &mut rows {
        let plain = decrypt_revision_content(&state.cipher, r.id, &r.rendered_content);
        r.rendered_content = if secret_vals.is_empty() {
            plain
        } else {
            redact_secrets_in_text(&plain, &secret_vals)
        };
        if let Some(ref err_out) = r.error_output
            && !secret_vals.is_empty()
        {
            r.error_output = Some(redact_secrets_in_text(err_out, &secret_vals));
        }
    }
    Ok(Json(rows))
}

pub(crate) async fn rollback_revision(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path((node_id, rev_id)): Path<(Uuid, Uuid)>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(node_id)
        .fetch_one(&state.db)
        .await?;
    let rev: RevisionRow =
        sqlx::query_as("SELECT * FROM config_revisions WHERE id = $1 AND node_id = $2")
            .bind(rev_id)
            .bind(node_id)
            .fetch_one(&state.db)
            .await?;
    let plain_rendered = decrypt_revision_content(&state.cipher, rev.id, &rev.rendered_content);
    let payload_files = load_node_payload_files(&state, node_id).await?;
    let rev_format = rev.format.clone();
    let override_sync = node.template_id.is_none().then(|| plain_rendered.clone());

    let out = execute_node_deploy(
        &state,
        &node,
        &user.username,
        rev.format,
        plain_rendered,
        rev.sha256,
        payload_files,
    )
    .await?;
    if out.get("ok").and_then(Value::as_bool) == Some(true)
        && let Some(rolled_back_body) = override_sync
    {
        let _ = sqlx::query(
            "UPDATE nodes
             SET override_body = $2, format = $3, updated_at = NOW()
             WHERE id = $1 AND template_id IS NULL",
        )
        .bind(node_id)
        .bind(&rolled_back_body)
        .bind(&rev_format)
        .execute(&state.db)
        .await;
    }
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const MAX_REORDER_ITEMS: usize = 10_000;

pub(crate) fn dedup_uuids(ids: &[Uuid]) -> Vec<Uuid> {
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    ids.iter().copied().filter(|id| seen.insert(*id)).collect()
}

pub(crate) async fn list_templates(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<TemplateRow>>> {
    let rows: Vec<TemplateRow> =
        sqlx::query_as("SELECT * FROM templates ORDER BY sort_order ASC, name ASC")
            .fetch_all(&state.db)
            .await?;
    Ok(Json(rows))
}

async fn reorder_templates(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<ReorderReq>,
) -> ApiResult<Json<Value>> {
    let ids = dedup_uuids(&req.ids);
    if ids.is_empty() || ids.len() > MAX_REORDER_ITEMS {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!("ids must contain between 1 and {MAX_REORDER_ITEMS} items"),
        ));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE templates AS t
         SET sort_order = (u.ord - 1)::INT
         FROM UNNEST($1::UUID[]) WITH ORDINALITY AS u(id, ord)
         WHERE t.id = u.id",
    )
    .bind(&ids)
    .execute(&mut *tx)
    .await?;

    let offset = ids.len() as i32;
    sqlx::query(
        "WITH rest AS (
             SELECT id, (ROW_NUMBER() OVER (ORDER BY sort_order ASC, name ASC) - 1)::INT AS rn
             FROM templates
             WHERE NOT (id = ANY($1::UUID[]))
         )
         UPDATE templates AS t
         SET sort_order = $2 + rest.rn
         FROM rest
         WHERE t.id = rest.id",
    )
    .bind(&ids)
    .bind(offset)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "template.reorder",
        "template",
        "list",
        json!({ "count": ids.len() }),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn get_template(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<TemplateRow>> {
    let row: TemplateRow = sqlx::query_as("SELECT * FROM templates WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(row))
}

pub(crate) const DEFAULT_STARTER_CADDYFILE: &str =
    ":80 {\n    respond \"Hello world from Raddy!\"\n}\n";
pub(crate) const DEFAULT_STARTER_JSON: &str = "{\n  \"sites\": [\n    {\n      \"hosts\": [\"*\"],\n      \"tls\": false,\n      \"responses\": [\n        {\n          \"body\": \"Hello world from Raddy!\"\n        }\n      ]\n    }\n  ]\n}\n";

pub(crate) async fn create_template(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<UpsertTemplateReq>,
) -> ApiResult<(StatusCode, Json<TemplateRow>)> {
    let id = Uuid::new_v4();
    let effective_body = if req.body.trim().is_empty() {
        if req.format.eq_ignore_ascii_case("json") {
            DEFAULT_STARTER_JSON
        } else {
            DEFAULT_STARTER_CADDYFILE
        }
    } else {
        req.body.as_str()
    };
    let row: TemplateRow = sqlx::query_as(
        "INSERT INTO templates (id, name, description, format, body, default_vars, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE((SELECT MAX(sort_order) + 1 FROM templates), 0))
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.description.trim())
    .bind(&req.format)
    .bind(effective_body)
    .bind(&req.default_vars)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "template.create",
        "template",
        &id.to_string(),
        json!({ "name": row.name }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(row)))
}

pub(crate) async fn update_template(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpsertTemplateReq>,
) -> ApiResult<Json<TemplateRow>> {
    let row: TemplateRow = sqlx::query_as(
        "UPDATE templates
         SET name = $2, description = $3, format = $4, body = $5, default_vars = $6, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.description.trim())
    .bind(&req.format)
    .bind(&req.body)
    .bind(&req.default_vars)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "template.update",
        "template",
        &id.to_string(),
        json!({ "name": row.name }),
    )
    .await;
    Ok(Json(row))
}

pub(crate) async fn delete_template(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM templates WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError(StatusCode::NOT_FOUND, "template not found".into()));
    }
    record_audit(
        &state,
        &user.username,
        "template.delete",
        "template",
        &id.to_string(),
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

struct TempDirGuard {
    path: Option<PathBuf>,
}

impl TempDirGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    async fn cleanup(mut self) {
        if let Some(path) = self.path.take() {
            let _ = tokio::fs::remove_dir_all(path).await;
        }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

async fn create_dir_mode(path: &std::path::Path, mode: u32) -> std::io::Result<()> {
    let mut builder = tokio::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        builder.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    builder.create(path).await
}

async fn write_file_mode(path: &std::path::Path, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;

    let mut opts = tokio::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        opts.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = opts.open(path).await?;
    file.write_all(bytes).await?;
    file.flush().await
}

pub(crate) fn strip_validation_tmp_prefixes(
    raw: &str,
    tmp_dir: &std::path::Path,
    canonical_tmp_dir: Option<&std::path::Path>,
) -> String {
    let mut prefixes = vec![format!("{}/", tmp_dir.display())];
    if let Some(canon) = canonical_tmp_dir {
        let canon_prefix = format!("{}/", canon.display());
        if !prefixes.contains(&canon_prefix) {
            prefixes.push(canon_prefix);
        }
    }
    // Strip longer prefixes first so `/private/tmp/rpv-.../` is removed before `/tmp/rpv-.../`.
    prefixes.sort_by_key(|b| std::cmp::Reverse(b.len()));
    let mut cleaned = raw.to_owned();
    for prefix in &prefixes {
        if cleaned.contains(prefix) {
            cleaned = cleaned.replace(prefix, "");
        }
    }
    cleaned.trim().to_owned()
}

static LOCAL_VALIDATE_SEMAPHORE: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(8));

/// Validates a profile draft locally on the panel using the local `raddy validate` binary,
/// staging non-secret managed files and ephemeral dummy TLS certs/placeholders into a `0o700`
/// temporary directory with a clean environment so no panel secrets can leak.
pub(crate) async fn validate_template_local(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Json(req): Json<ValidateTemplateReq>,
) -> ApiResult<Json<Value>> {
    let (gvar_rows, group_row): (Vec<GlobalVarRow>, Option<NodeGroupRow>) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM global_vars").fetch_all(&state.db),
        async {
            if let Some(gid) = req.group_id {
                sqlx::query_as("SELECT * FROM node_groups WHERE id = $1")
                    .bind(gid)
                    .fetch_optional(&state.db)
                    .await
            } else {
                Ok(None)
            }
        },
    )?;

    let global_map = decrypt_global_var_map(&state.cipher, &gvar_rows);
    let group_map = group_row
        .as_ref()
        .map(|g| decrypt_node_group_var_map(&state.cipher, g));
    let group_name = group_row.as_ref().map(|g| g.name.as_str()).unwrap_or("");
    let layered = resolve_layered_vars(
        Some(&req.body),
        &global_map,
        Some(&req.default_vars),
        group_map.as_ref(),
        &json!({}),
        NodeBuiltinVars {
            name: "preview-node",
            host: "127.0.0.1",
            region: "DE",
            group: group_name,
        },
    );

    let is_json = req.format.eq_ignore_ascii_case("json");
    let rendered = render_config_with_vars(
        if is_json { "json" } else { "caddyfile" },
        &req.body,
        &layered.real_vars,
        is_json,
    );
    let secret_vals = layered.secret_values;

    if is_json && let Err(err) = serde_json::from_str::<Value>(&rendered.rendered) {
        let safe_err = redact_secrets_in_text(&format!("invalid JSON: {err}"), &secret_vals);
        return Ok(Json(json!({
            "ok": false,
            "unresolved_vars": rendered.unresolved,
            "stdout": "",
            "stderr": safe_err,
            "error": safe_err,
        })));
    }

    let short_id = &Uuid::new_v4().simple().to_string()[..16];
    let tmp_dir = std::env::temp_dir().join(format!("rpv-{short_id}"));
    let managed_dir = tmp_dir.join("managed");
    if let Err(err) = create_dir_mode(&tmp_dir, 0o700).await {
        return Err(ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not create validation temp dir: {err}"),
        ));
    }
    // RAII guard ensures /tmp is cleaned up even if the client disconnects and Axum cancels the future.
    let tmp_guard = TempDirGuard::new(tmp_dir.clone());

    if let Err(err) = create_dir_mode(&managed_dir, 0o700).await {
        tmp_guard.cleanup().await;
        return Err(ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not create validation managed dir: {err}"),
        ));
    }

    let result = async {
        // Load managed file metadata and issued ACME cert domains so our throwaway ephemeral
        // dummy TLS cert covers every real site SAN without ever reading or staging real secrets.
        let files: Vec<ManagedFileRow> = sqlx::query_as("SELECT * FROM managed_files")
            .fetch_all(&state.db)
            .await?;
        let certs: Vec<(String, Vec<String>)> = sqlx::query_as(
            "SELECT name, domains FROM certificates WHERE cert_pem IS NOT NULL AND key_pem_enc IS NOT NULL",
        )
        .fetch_all(&state.db)
        .await?;

        let mut dummy_sans: Vec<String> = Vec::new();
        for f in &files {
            if !f.is_secret && (f.kind == "tls_cert" || f.content.contains("BEGIN CERTIFICATE")) {
                dummy_sans.extend(extract_cert_sans(&f.content));
            }
        }
        for (_, domains) in &certs {
            dummy_sans.extend(domains.iter().cloned());
        }

        // Generate ONE throwaway ephemeral self-signed cert/key pair so TLS directives validate
        // without ever decrypting or writing real private keys or write-only secrets to /tmp.
        let (dummy_cert_pem, dummy_key_pem) =
            generate_ephemeral_dummy_cert(&dummy_sans).map_err(|err| {
                tracing::error!(error = %err, "failed to generate ephemeral validation certificate");
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "could not prepare validation certificates".into(),
                )
            })?;

        // Stage managed files so directives like `remote_ip_file managed/...` validate accurately.
        // Never stage real `is_secret` file contents or real TLS keys!
        for f in files {
            if validate_rel_path(&f.rel_path).is_err() {
                continue;
            }
            let target = managed_dir.join(&f.rel_path);
            if let Some(parent) = target.parent() {
                let _ = create_dir_mode(parent, 0o700).await;
            }
            let lower_path = f.rel_path.to_ascii_lowercase();
            let is_cert = f.kind == "tls_cert"
                || (!f.is_secret && f.content.contains("-----BEGIN CERTIFICATE-----"));
            let is_key = f.kind == "tls_key"
                || lower_path.ends_with(".key")
                || (!f.is_secret && f.content.contains("PRIVATE KEY-----"));
            if is_cert {
                let _ = write_file_mode(&target, dummy_cert_pem.as_bytes(), 0o600).await;
            } else if is_key {
                let _ = write_file_mode(&target, dummy_key_pem.as_bytes(), 0o600).await;
            } else if f.is_secret {
                let placeholder = b"# placeholder for write-only secret managed file\n";
                let _ = write_file_mode(&target, placeholder, 0o600).await;
            } else {
                let _ = write_file_mode(&target, f.content.as_bytes(), 0o600).await;
            }
        }

        // Stage throwaway dummy certs for issued ACME certificates so `tls managed/certs/X.{crt,key}`
        // paths and syntax validate with zero real key exposure.
        if !certs.is_empty() {
            let certs_dir = managed_dir.join("certs");
            let _ = create_dir_mode(&certs_dir, 0o700).await;
            for (name, _) in certs {
                if validate_cert_name(&name).is_err() {
                    continue;
                }
                let _ = write_file_mode(
                    &certs_dir.join(format!("{name}.crt")),
                    dummy_cert_pem.as_bytes(),
                    0o600,
                )
                .await;
                let _ = write_file_mode(
                    &certs_dir.join(format!("{name}.key")),
                    dummy_key_pem.as_bytes(),
                    0o600,
                )
                .await;
            }
        }

        let filename = if req.format == "json" {
            "raddy.json"
        } else {
            "Raddyfile"
        };
        let cfg_path = tmp_dir.join(filename);
        write_file_mode(&cfg_path, rendered.rendered.as_bytes(), 0o600)
            .await
            .map_err(|e| {
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("could not write temporary config: {e}"),
                )
            })?;

        let _validate_permit = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            LOCAL_VALIDATE_SEMAPHORE.acquire(),
        )
        .await
        .map_err(|_| {
            ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "too many concurrent template validations; retry shortly".into(),
            )
        })?
        .map_err(|_| {
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "validation semaphore closed".into(),
            )
        })?;

        let bin = resolve_raddy_bin(&state.config.raddy_bin);
        let mut cmd = tokio::process::Command::new(&bin);
        // Pass relative `filename` with `current_dir(&tmp_dir)` so relative `unix/...` socket
        // listener paths are not prefixed with `tmp_dir` during `sun_path` length validation.
        cmd.env_clear()
            .env("PATH", "/usr/local/bin:/usr/bin:/bin")
            .kill_on_drop(true)
            .args(["validate", "--config", filename])
            .current_dir(&tmp_dir);

        let output = tokio::time::timeout(std::time::Duration::from_secs(10), cmd.output())
            .await
            .map_err(|_| ApiError(StatusCode::GATEWAY_TIMEOUT, "raddy validate timed out".into()))?
            .map_err(|e| {
                ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("could not execute local raddy binary ({bin}): {e}"),
                )
            })?;

        let canonical_tmp_dir = std::fs::canonicalize(&tmp_dir).ok();
        let clean = |bytes: &[u8]| {
            strip_validation_tmp_prefixes(
                &String::from_utf8_lossy(bytes),
                &tmp_dir,
                canonical_tmp_dir.as_deref(),
            )
        };
        let stdout = redact_secrets_in_text(&clean(&output.stdout), &secret_vals);
        let stderr = redact_secrets_in_text(&clean(&output.stderr), &secret_vals);
        let ok = output.status.success();
        let error = (!ok).then(|| {
            if !stderr.is_empty() {
                stderr.clone()
            } else if !stdout.is_empty() {
                stdout.clone()
            } else {
                format!("raddy validate exited with {}", output.status)
            }
        });

        Ok::<Value, ApiError>(json!({
            "ok": ok,
            "unresolved_vars": rendered.unresolved,
            "stdout": stdout,
            "stderr": stderr,
            "error": error,
        }))
    }
    .await;

    tmp_guard.cleanup().await;
    Ok(Json(result?))
}

fn resolve_raddy_bin(configured: &str) -> String {
    if configured.contains('/') {
        return configured.to_owned();
    }
    if std::path::Path::new("/usr/local/bin/raddy").exists() && configured == "raddy" {
        return "/usr/local/bin/raddy".to_owned();
    }
    configured.to_owned()
}

/// Rolling sequential deploy across all enabled nodes using a given template.
async fn deploy_template_nodes(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let nodes: Vec<NodeRow> = sqlx::query_as(
        "SELECT * FROM nodes WHERE template_id = $1 AND enabled = TRUE ORDER BY sort_order ASC, name ASC",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let mut results = Vec::with_capacity(nodes.len());
    for node in &nodes {
        let outcome = match resolve_node_render(&state, node).await {
            Ok(resolved) if resolved.unresolved.is_empty() => {
                match execute_node_deploy(
                    &state,
                    node,
                    &user.username,
                    resolved.format,
                    resolved.rendered,
                    resolved.sha256,
                    resolved.files,
                )
                .await
                {
                    Ok(v) => v,
                    Err(e) => json!({ "ok": false, "error": e.1 }),
                }
            }
            Ok(resolved) => json!({
                "ok": false,
                "error": format!("unresolved vars: {}", resolved.unresolved.join(", "))
            }),
            Err(e) => json!({ "ok": false, "error": e.1 }),
        };
        results.push(json!({
            "node_id": node.id,
            "node_name": node.name,
            "outcome": outcome,
        }));
    }
    Ok(Json(
        json!({ "deployed": results.len(), "results": results }),
    ))
}

// ---------------------------------------------------------------------------
// Managed Files
// ---------------------------------------------------------------------------

fn mask_secret_file(mut row: ManagedFileRow) -> ManagedFileRow {
    if row.is_secret || SecretCipher::is_encrypted(&row.content) {
        row.content = SECRET_MASK_PLACEHOLDER.to_owned();
    }
    row
}

pub(crate) fn infer_file_kind(rel_path: &str, content: Option<&str>) -> &'static str {
    let lower = rel_path.trim().to_ascii_lowercase();
    if lower.ends_with(".key") || content.is_some_and(|c| c.contains("PRIVATE KEY-----")) {
        return "tls_key";
    }
    if lower.ends_with(".crt")
        || lower.ends_with(".cer")
        || lower.ends_with(".pem")
        || content.is_some_and(|c| c.contains("-----BEGIN CERTIFICATE-----"))
    {
        return "tls_cert";
    }
    if lower.ends_with(".rules") || lower.contains("waf") {
        return "waf_rules";
    }
    if lower.ends_with(".cidr") || lower.contains("cidr") || lower.contains("ips") {
        return "cidr_list";
    }
    "snippet"
}

pub(crate) fn resolve_file_kind(
    requested_kind: &str,
    rel_path: &str,
    content: Option<&str>,
) -> Result<String, ApiError> {
    let trimmed = requested_kind.trim();
    if trimmed.is_empty() {
        return Ok(infer_file_kind(rel_path, content).to_owned());
    }
    if VALID_FILE_KINDS.contains(&trimmed) {
        return Ok(trimmed.to_owned());
    }
    Err(ApiError(
        StatusCode::BAD_REQUEST,
        format!(
            "invalid file kind {trimmed:?}; expected one of: {}",
            VALID_FILE_KINDS.join(", ")
        ),
    ))
}

pub(crate) async fn list_files(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<ManagedFileRow>>> {
    let rows: Vec<ManagedFileRow> =
        sqlx::query_as("SELECT * FROM managed_files ORDER BY sort_order ASC, rel_path ASC")
            .fetch_all(&state.db)
            .await?;
    Ok(Json(rows.into_iter().map(mask_secret_file).collect()))
}

async fn reorder_files(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<ReorderReq>,
) -> ApiResult<Json<Value>> {
    let ids = dedup_uuids(&req.ids);
    if ids.is_empty() || ids.len() > MAX_REORDER_ITEMS {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!("ids must contain between 1 and {MAX_REORDER_ITEMS} items"),
        ));
    }
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "UPDATE managed_files AS f
         SET sort_order = (u.ord - 1)::INT
         FROM UNNEST($1::UUID[]) WITH ORDINALITY AS u(id, ord)
         WHERE f.id = u.id",
    )
    .bind(&ids)
    .execute(&mut *tx)
    .await?;

    let offset = ids.len() as i32;
    sqlx::query(
        "WITH rest AS (
             SELECT id, (ROW_NUMBER() OVER (ORDER BY sort_order ASC, rel_path ASC) - 1)::INT AS rn
             FROM managed_files
             WHERE NOT (id = ANY($1::UUID[]))
         )
         UPDATE managed_files AS f
         SET sort_order = $2 + rest.rn
         FROM rest
         WHERE f.id = rest.id",
    )
    .bind(&ids)
    .bind(offset)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "file.reorder",
        "managed_file",
        "list",
        json!({ "count": ids.len() }),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

async fn get_file(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<ManagedFileRow>> {
    let row: ManagedFileRow = sqlx::query_as("SELECT * FROM managed_files WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(mask_secret_file(row)))
}

pub(crate) async fn create_file(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<UpsertFileReq>,
) -> ApiResult<(StatusCode, Json<ManagedFileRow>)> {
    validate_rel_path(&req.rel_path)?;
    if req.content == SECRET_MASK_PLACEHOLDER {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "refusing to store secret mask placeholder as file content".into(),
        ));
    }
    let resolved_kind = resolve_file_kind(&req.kind, &req.rel_path, Some(&req.content))?;
    let id = Uuid::new_v4();
    let sha = sha256_str(&req.content);
    let stored_content = if req.is_secret {
        let aad = format!("managed_file:{id}");
        state
            .cipher
            .encrypt_with_aad(&req.content, aad.as_bytes())
            .map_err(|err| {
                tracing::error!(file_id = %id, error = %err, "failed to encrypt secret managed file");
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal encryption error".into(),
                )
            })?
    } else {
        req.content.clone()
    };

    let row: ManagedFileRow = sqlx::query_as(
        "INSERT INTO managed_files (id, name, rel_path, kind, content, is_secret, sha256, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE((SELECT MAX(sort_order) + 1 FROM managed_files), 0))
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.rel_path.trim())
    .bind(&resolved_kind)
    .bind(&stored_content)
    .bind(req.is_secret)
    .bind(&sha)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "file.create",
        "managed_file",
        &id.to_string(),
        json!({ "name": row.name, "rel_path": row.rel_path, "kind": row.kind, "is_secret": row.is_secret }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(mask_secret_file(row))))
}

pub(crate) async fn update_file(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateFileReq>,
) -> ApiResult<Json<ManagedFileRow>> {
    validate_rel_path(&req.rel_path)?;
    let existing: ManagedFileRow = sqlx::query_as("SELECT * FROM managed_files WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    if let Some(ref c) = req.content
        && c == SECRET_MASK_PLACEHOLDER
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "refusing to overwrite file with secret mask placeholder".into(),
        ));
    }

    let resolved_kind = resolve_file_kind(&req.kind, &req.rel_path, req.content.as_deref())?;
    let aad = format!("managed_file:{id}");

    // Never decrypt an existing write-only secret when downgrading `is_secret: true -> false`.
    // Disabling write-only secret protection requires explicit new replacement content.
    let (stored_content, sha) = match (existing.is_secret, req.is_secret, req.content) {
        (true, false, Some(replacement)) if !replacement.is_empty() => {
            let new_sha = sha256_str(&replacement);
            (replacement, new_sha)
        }
        (true, false, _) => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "cannot disable write-only secret protection without providing new replacement content"
                    .into(),
            ));
        }
        (true, true, Some(new_secret)) => {
            let new_sha = sha256_str(&new_secret);
            let enc = state
                .cipher
                .encrypt_with_aad(&new_secret, aad.as_bytes())
                .map_err(|err| {
                    tracing::error!(file_id = %id, error = %err, "failed to encrypt secret managed file");
                    ApiError(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal encryption error".into(),
                    )
                })?;
            (enc, new_sha)
        }
        (true, true, None) => {
            if SecretCipher::is_encrypted(&existing.content) {
                (existing.content, existing.sha256)
            } else {
                let enc = state
                    .cipher
                    .encrypt_with_aad(&existing.content, aad.as_bytes())
                    .map_err(|err| {
                        tracing::error!(file_id = %id, error = %err, "failed to encrypt legacy secret file");
                        ApiError(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "internal encryption error".into(),
                        )
                    })?;
                (enc, existing.sha256)
            }
        }
        (false, true, maybe_content) => {
            let plain = maybe_content.unwrap_or(existing.content);
            let new_sha = sha256_str(&plain);
            let enc = state
                .cipher
                .encrypt_with_aad(&plain, aad.as_bytes())
                .map_err(|err| {
                    tracing::error!(file_id = %id, error = %err, "failed to encrypt secret managed file");
                    ApiError(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal encryption error".into(),
                    )
                })?;
            (enc, new_sha)
        }
        (false, false, maybe_content) => {
            let plain = maybe_content.unwrap_or(existing.content);
            let new_sha = sha256_str(&plain);
            (plain, new_sha)
        }
    };

    let row: ManagedFileRow = sqlx::query_as(
        "UPDATE managed_files
         SET name = $2, rel_path = $3, kind = $4, content = $5, is_secret = $6, sha256 = $7, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.rel_path.trim())
    .bind(&resolved_kind)
    .bind(&stored_content)
    .bind(req.is_secret)
    .bind(&sha)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "file.update",
        "managed_file",
        &id.to_string(),
        json!({ "name": row.name, "rel_path": row.rel_path, "kind": row.kind, "is_secret": row.is_secret }),
    )
    .await;
    Ok(Json(mask_secret_file(row)))
}

pub(crate) async fn delete_file(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM managed_files WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError(StatusCode::NOT_FOUND, "file not found".into()));
    }
    record_audit(
        &state,
        &user.username,
        "file.delete",
        "managed_file",
        &id.to_string(),
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

fn validate_rel_path(rel: &str) -> Result<(), ApiError> {
    let trimmed = rel.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!("invalid relative file path: {rel:?}"),
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// ACME DNS Providers & Managed TLS Certificates (built-in CertWarden)
// ---------------------------------------------------------------------------

fn validate_cert_name(name: &str) -> Result<String, ApiError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || trimmed.starts_with('.')
        || trimmed.contains("..")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "certificate name must be 1–64 chars using letters, digits, '.', '-' or '_'".into(),
        ));
    }
    Ok(trimmed.to_owned())
}

pub(crate) fn normalize_and_validate_cert_sans(
    domains: &[String],
    allow_ip_and_internal: bool,
) -> Result<Vec<String>, ApiError> {
    let mut out = Vec::new();
    for raw in domains {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let unbracketed = trimmed
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(trimmed);

        if let Ok(ip) = unbracketed.parse::<IpAddr>() {
            if !allow_ip_and_internal {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    format!(
                        "ACME DNS-01 certificates cannot cover IP address {raw:?}; switch certificate mode to Self-Signed"
                    ),
                ));
            }
            let canon = ip.to_string();
            if !out.contains(&canon) {
                out.push(canon);
            }
            continue;
        }

        let d = trimmed.trim_end_matches('.').to_ascii_lowercase();
        if d.is_empty() {
            continue;
        }
        let is_wildcard = d.starts_with("*.");
        let body = d.strip_prefix("*.").unwrap_or(&d);
        let has_dot = body.contains('.');
        let labels_ok = !body.starts_with('.')
            && !body.ends_with('.')
            && !body.contains("..")
            && body.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            });
        // ACME requires multi-label public domains; Self-Signed also permits single-label internal
        // hostnames such as `localhost` or `edge-internal` (wildcards always require at least one dot).
        let valid = labels_ok && (has_dot || (allow_ip_and_internal && !is_wildcard));
        if !valid {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("invalid domain or SAN: {raw:?}"),
            ));
        }
        if !out.contains(&d) {
            out.push(d);
        }
    }
    if out.is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            if allow_ip_and_internal {
                "at least one valid domain or IP address is required".into()
            } else {
                "at least one valid domain is required".into()
            },
        ));
    }
    Ok(out)
}

pub(crate) async fn list_acme_providers(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let providers: Vec<AcmeProviderRow> =
        sqlx::query_as("SELECT * FROM acme_providers ORDER BY created_at ASC")
            .fetch_all(&state.db)
            .await?;
    let counts: Vec<(Uuid, i64)> = sqlx::query_as(
        "SELECT provider_id, COUNT(*) FROM certificates WHERE provider_id IS NOT NULL GROUP BY provider_id",
    )
    .fetch_all(&state.db)
    .await?;

    let items: Vec<Value> = providers
        .into_iter()
        .map(|p| {
            let cert_count = counts
                .iter()
                .find(|(id, _)| *id == p.id)
                .map(|(_, c)| *c)
                .unwrap_or(0);
            json!({
                "id": p.id,
                "name": p.name,
                "provider": p.provider,
                "email": p.email,
                "token_hint": p.token_hint,
                "cert_count": cert_count,
                "created_at": p.created_at,
                "updated_at": p.updated_at,
            })
        })
        .collect();
    Ok(Json(json!({ "providers": items })))
}

async fn verify_acme_provider(
    _user: AuthUser,
    Json(req): Json<VerifyCloudflareTokenReq>,
) -> ApiResult<Json<Value>> {
    let result = verify_cloudflare_token(&req.api_token)
        .await
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("{e:#}")))?;
    Ok(Json(serde_json::to_value(result).unwrap_or_default()))
}

async fn verify_saved_acme_provider(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let provider: AcmeProviderRow = sqlx::query_as("SELECT * FROM acme_providers WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let token_aad = format!("acme_provider_token:{}", provider.id);
    let token = state
        .cipher
        .decrypt_with_aad(&provider.api_token_enc, token_aad.as_bytes())
        .map_err(|err| {
            tracing::error!(provider_id = %provider.id, error = %err, "failed to decrypt provider API token");
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal encryption error".into(),
            )
        })?;
    let result = verify_cloudflare_token(&token)
        .await
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("{e:#}")))?;
    Ok(Json(serde_json::to_value(result).unwrap_or_default()))
}

async fn create_acme_provider(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateAcmeProviderReq>,
) -> ApiResult<Json<Value>> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "provider name is required".into(),
        ));
    }
    if req.provider != "cloudflare" {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "only cloudflare provider is supported".into(),
        ));
    }
    let token = req.api_token.trim();
    if token.is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Cloudflare API token is required".into(),
        ));
    }

    let id = Uuid::new_v4();
    let token_aad = format!("acme_provider_token:{id}");
    let token_enc = state
        .cipher
        .encrypt_with_aad(token, token_aad.as_bytes())
        .map_err(|err| {
            tracing::error!(provider_id = %id, error = %err, "failed to encrypt provider API token");
            ApiError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal encryption error".into(),
            )
        })?;
    let hint = mask_token(token);

    let row: AcmeProviderRow = sqlx::query_as(
        "INSERT INTO acme_providers (id, name, provider, email, token_hint, api_token_enc)
         VALUES ($1, $2, 'cloudflare', $3, $4, $5)
         RETURNING *",
    )
    .bind(id)
    .bind(name)
    .bind(req.email.trim())
    .bind(&hint)
    .bind(&token_enc)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "acme_provider.create",
        "acme_provider",
        &id.to_string(),
        json!({ "name": row.name, "provider": row.provider }),
    )
    .await;

    Ok(Json(json!({
        "id": row.id,
        "name": row.name,
        "provider": row.provider,
        "email": row.email,
        "token_hint": row.token_hint,
        "cert_count": 0,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    })))
}

async fn update_acme_provider(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateAcmeProviderReq>,
) -> ApiResult<Json<Value>> {
    let mut row: AcmeProviderRow = sqlx::query_as("SELECT * FROM acme_providers WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    if let Some(name) = req.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "provider name cannot be empty".into(),
            ));
        }
        row.name = trimmed.to_owned();
    }
    if let Some(email) = req.email {
        row.email = email.trim().to_owned();
    }
    if let Some(raw_token) = req.api_token {
        let trimmed = raw_token.trim();
        if !trimmed.is_empty() {
            let token_aad = format!("acme_provider_token:{id}");
            row.api_token_enc = state
                .cipher
                .encrypt_with_aad(trimmed, token_aad.as_bytes())
                .map_err(|err| {
                    tracing::error!(provider_id = %id, error = %err, "failed to encrypt provider API token");
                    ApiError(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal encryption error".into(),
                    )
                })?;
            row.token_hint = mask_token(trimmed);
        }
    }

    let updated: AcmeProviderRow = sqlx::query_as(
        "UPDATE acme_providers
         SET name = $2, email = $3, token_hint = $4, api_token_enc = $5, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(&row.name)
    .bind(&row.email)
    .bind(&row.token_hint)
    .bind(&row.api_token_enc)
    .fetch_one(&state.db)
    .await?;

    let (cert_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM certificates WHERE provider_id = $1")
            .bind(id)
            .fetch_one(&state.db)
            .await?;

    record_audit(
        &state,
        &user.username,
        "acme_provider.update",
        "acme_provider",
        &id.to_string(),
        json!({ "name": updated.name }),
    )
    .await;

    Ok(Json(json!({
        "id": updated.id,
        "name": updated.name,
        "provider": updated.provider,
        "email": updated.email,
        "token_hint": updated.token_hint,
        "cert_count": cert_count,
        "created_at": updated.created_at,
        "updated_at": updated.updated_at,
    })))
}

async fn delete_acme_provider(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM acme_providers WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "DNS provider not found".into(),
        ));
    }
    record_audit(
        &state,
        &user.username,
        "acme_provider.delete",
        "acme_provider",
        &id.to_string(),
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

fn serialize_cert_with_nodes(
    cert: &CertificateRow,
    provider_name: Option<&str>,
    links: &[NodeCertificateRow],
) -> Value {
    let effective_status =
        if cert.status == "issuing" || cert.status == "error" || cert.status == "pending" {
            cert.status.as_str()
        } else {
            compute_cert_status(cert.not_after, cert.renew_before_days)
        };
    let node_states: Vec<Value> = links
        .iter()
        .map(|l| {
            let synced = cert.sha256.is_some()
                && l.last_pushed_sha256 == cert.sha256
                && l.last_push_error.is_none();
            json!({
                "node_id": l.node_id,
                "synced": synced,
                "last_pushed_sha256": l.last_pushed_sha256,
                "last_pushed_at": l.last_pushed_at,
                "last_push_error": l.last_push_error,
            })
        })
        .collect();
    let node_ids: Vec<Uuid> = links.iter().map(|l| l.node_id).collect();

    json!({
        "id": cert.id,
        "name": cert.name,
        "domains": cert.domains,
        "mode": cert.mode,
        "validity_days": cert.validity_days,
        "provider_id": cert.provider_id,
        "provider_name": provider_name,
        "environment": cert.environment,
        "auto_renew": cert.auto_renew,
        "renew_before_days": cert.renew_before_days,
        "status": effective_status,
        "issue_step": cert.issue_step,
        "has_cert": cert.cert_pem.is_some(),
        "cert_path": format!("managed/certs/{}.crt", cert.name),
        "key_path": format!("managed/certs/{}.key", cert.name),
        "sha256": cert.sha256,
        "issuer": cert.issuer,
        "serial": cert.serial,
        "not_before": cert.not_before,
        "not_after": cert.not_after,
        "last_error": cert.last_error,
        "last_issued_at": cert.last_issued_at,
        "last_attempt_at": cert.last_attempt_at,
        "node_ids": node_ids,
        "node_states": node_states,
        "created_at": cert.created_at,
        "updated_at": cert.updated_at,
    })
}

fn serialize_cert_summary_with_nodes(
    cert: &CertificateSummaryRow,
    provider_name: Option<&str>,
    links: &[NodeCertificateRow],
) -> Value {
    let effective_status =
        if cert.status == "issuing" || cert.status == "error" || cert.status == "pending" {
            cert.status.as_str()
        } else {
            compute_cert_status(cert.not_after, cert.renew_before_days)
        };
    let node_states: Vec<Value> = links
        .iter()
        .map(|l| {
            let synced = cert.sha256.is_some()
                && l.last_pushed_sha256 == cert.sha256
                && l.last_push_error.is_none();
            json!({
                "node_id": l.node_id,
                "synced": synced,
                "last_pushed_sha256": l.last_pushed_sha256,
                "last_pushed_at": l.last_pushed_at,
                "last_push_error": l.last_push_error,
            })
        })
        .collect();
    let node_ids: Vec<Uuid> = links.iter().map(|l| l.node_id).collect();

    json!({
        "id": cert.id,
        "name": cert.name,
        "domains": cert.domains,
        "mode": cert.mode,
        "validity_days": cert.validity_days,
        "provider_id": cert.provider_id,
        "provider_name": provider_name,
        "environment": cert.environment,
        "auto_renew": cert.auto_renew,
        "renew_before_days": cert.renew_before_days,
        "status": effective_status,
        "issue_step": cert.issue_step,
        "has_cert": cert.has_cert,
        "cert_path": format!("managed/certs/{}.crt", cert.name),
        "key_path": format!("managed/certs/{}.key", cert.name),
        "sha256": cert.sha256,
        "issuer": cert.issuer,
        "serial": cert.serial,
        "not_before": cert.not_before,
        "not_after": cert.not_after,
        "last_error": cert.last_error,
        "last_issued_at": cert.last_issued_at,
        "last_attempt_at": cert.last_attempt_at,
        "node_ids": node_ids,
        "node_states": node_states,
        "created_at": cert.created_at,
        "updated_at": cert.updated_at,
    })
}

pub(crate) async fn list_certificates(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let (certs, providers, links): (
        Vec<CertificateSummaryRow>,
        Vec<(Uuid, String)>,
        Vec<NodeCertificateRow>,
    ) = tokio::try_join!(
        sqlx::query_as(
            "SELECT id, name, domains, mode, validity_days, provider_id, environment, auto_renew,
                    renew_before_days, status, issue_step, (cert_pem IS NOT NULL) AS has_cert,
                    sha256, issuer, serial, not_before, not_after, last_error, last_issued_at,
                    last_attempt_at, created_at, updated_at
             FROM certificates
             ORDER BY created_at DESC",
        )
        .fetch_all(&state.db),
        sqlx::query_as("SELECT id, name FROM acme_providers").fetch_all(&state.db),
        sqlx::query_as("SELECT * FROM node_certificates").fetch_all(&state.db),
    )?;

    let provider_map: HashMap<Uuid, String> = providers.into_iter().collect();
    let mut links_by_cert: HashMap<Uuid, Vec<NodeCertificateRow>> = HashMap::new();
    for link in links {
        links_by_cert.entry(link.cert_id).or_default().push(link);
    }

    let items: Vec<Value> = certs
        .iter()
        .map(|c| {
            let pname = c
                .provider_id
                .and_then(|pid| provider_map.get(&pid))
                .map(String::as_str);
            let cert_links = links_by_cert.get(&c.id).map(Vec::as_slice).unwrap_or(&[]);
            serialize_cert_summary_with_nodes(c, pname, cert_links)
        })
        .collect();

    Ok(Json(json!({ "certificates": items })))
}

async fn get_certificate(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let cert: CertificateRow = sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let pname: Option<(String,)> = if let Some(pid) = cert.provider_id {
        sqlx::query_as("SELECT name FROM acme_providers WHERE id = $1")
            .bind(pid)
            .fetch_optional(&state.db)
            .await?
    } else {
        None
    };
    let links: Vec<NodeCertificateRow> =
        sqlx::query_as("SELECT * FROM node_certificates WHERE cert_id = $1")
            .bind(id)
            .fetch_all(&state.db)
            .await?;

    Ok(Json(serialize_cert_with_nodes(
        &cert,
        pname.as_ref().map(|x| x.0.as_str()),
        &links,
    )))
}

pub(crate) async fn create_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateCertificateReq>,
) -> ApiResult<Json<Value>> {
    let name = validate_cert_name(&req.name)?;
    let mode = match req.mode.trim() {
        "self_signed" => "self_signed",
        "acme" | "" => "acme",
        _ => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "certificate mode must be 'acme' or 'self_signed'".into(),
            ));
        }
    };
    let is_self_signed = mode == "self_signed";
    let domains = normalize_and_validate_cert_sans(&req.domains, is_self_signed)?;
    let env = match req.environment.as_str() {
        "staging" => "staging",
        "production" => "production",
        _ => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "environment must be 'production' or 'staging'".into(),
            ));
        }
    };
    let validity_days = req.validity_days.clamp(1, 36_500);
    let renew_days = if is_self_signed {
        req.renew_before_days
            .clamp(1, (validity_days - 1).clamp(1, 365))
    } else {
        req.renew_before_days.clamp(1, 60)
    };
    let provider_id = if is_self_signed {
        None
    } else {
        req.provider_id
    };

    let id = Uuid::new_v4();

    // Self-signed certificates require zero external providers and mint synchronously in < 1 ms.
    let self_signed_issued = if is_self_signed && req.issue_now {
        let issued =
            crate::acme::issue_self_signed_certificate(&domains, validity_days).map_err(|err| {
                ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("failed to generate self-signed certificate: {err:#}"),
                )
            })?;
        let key_aad = format!("certificate_key:{id}");
        let key_enc = state
            .cipher
            .encrypt_with_aad(&issued.key_pem, key_aad.as_bytes())
            .map_err(|err| {
                tracing::error!(cert_id = %id, error = %err, "failed to encrypt self-signed key");
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal encryption error".into(),
                )
            })?;
        let st = compute_cert_status(issued.not_after, renew_days);
        Some((issued, key_enc, st))
    } else {
        None
    };

    let initial_status = if let Some((_, _, st)) = self_signed_issued.as_ref() {
        *st
    } else if req.issue_now && provider_id.is_some() {
        "issuing"
    } else {
        "pending"
    };

    let mut tx = state.db.begin().await?;
    let cert: CertificateRow = if let Some((issued, key_enc, _)) = self_signed_issued.as_ref() {
        sqlx::query_as(
            "INSERT INTO certificates (
                 id, name, domains, mode, validity_days, provider_id, environment,
                 auto_renew, renew_before_days, status, cert_pem, key_pem_enc,
                 sha256, issuer, serial, not_before, not_after, last_issued_at, last_attempt_at
             )
             VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW(), NOW())
             RETURNING *",
        )
        .bind(id)
        .bind(&name)
        .bind(&domains)
        .bind(mode)
        .bind(validity_days)
        .bind(env)
        .bind(req.auto_renew)
        .bind(renew_days)
        .bind(initial_status)
        .bind(&issued.cert_pem)
        .bind(key_enc)
        .bind(&issued.sha256)
        .bind(&issued.issuer)
        .bind(&issued.serial)
        .bind(issued.not_before)
        .bind(issued.not_after)
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query_as(
            "INSERT INTO certificates (id, name, domains, mode, validity_days, provider_id, environment, auto_renew, renew_before_days, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING *",
        )
        .bind(id)
        .bind(&name)
        .bind(&domains)
        .bind(mode)
        .bind(validity_days)
        .bind(provider_id)
        .bind(env)
        .bind(req.auto_renew)
        .bind(renew_days)
        .bind(initial_status)
        .fetch_one(&mut *tx)
        .await?
    };

    for node_id in &req.node_ids {
        sqlx::query(
            "INSERT INTO node_certificates (node_id, cert_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(node_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "certificate.create",
        "certificate",
        &id.to_string(),
        json!({
            "name": cert.name,
            "mode": cert.mode,
            "domains": cert.domains,
            "environment": cert.environment,
        }),
    )
    .await;

    if is_self_signed {
        if self_signed_issued.is_some() && !req.node_ids.is_empty() {
            let state_bg = state.clone();
            let actor = user.username.clone();
            tokio::spawn(async move {
                let _ = push_certificate_to_nodes(&state_bg, id, &actor).await;
            });
        }
    } else if req.issue_now && provider_id.is_some() {
        let state_bg = state.clone();
        let actor = user.username.clone();
        tokio::spawn(async move {
            run_certificate_issuance(state_bg, id, actor).await;
        });
    }

    let links: Vec<NodeCertificateRow> =
        sqlx::query_as("SELECT * FROM node_certificates WHERE cert_id = $1")
            .bind(id)
            .fetch_all(&state.db)
            .await?;
    let pname: Option<(String,)> = if let Some(pid) = cert.provider_id {
        sqlx::query_as("SELECT name FROM acme_providers WHERE id = $1")
            .bind(pid)
            .fetch_optional(&state.db)
            .await?
    } else {
        None
    };

    Ok(Json(serialize_cert_with_nodes(
        &cert,
        pname.as_ref().map(|x| x.0.as_str()),
        &links,
    )))
}

async fn update_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateCertificateReq>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.db.begin().await?;
    let mut cert: CertificateRow = sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;

    let mut name_changed = false;
    let mut needs_reissue = false;

    if let Some(mode) = req.mode {
        let trimmed = mode.trim();
        if trimmed != "acme" && trimmed != "self_signed" {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "certificate mode must be 'acme' or 'self_signed'".into(),
            ));
        }
        if trimmed != cert.mode {
            needs_reissue = true;
            cert.mode = trimmed.to_owned();
        }
    }
    let is_self_signed = cert.mode == "self_signed";

    if let Some(name) = req.name {
        let validated = validate_cert_name(&name)?;
        if validated != cert.name {
            name_changed = true;
            cert.name = validated;
        }
    }
    if let Some(domains) = req.domains {
        let normalized = normalize_and_validate_cert_sans(&domains, is_self_signed)?;
        if normalized != cert.domains {
            needs_reissue = true;
            cert.domains = normalized;
        }
    } else {
        // Ensure existing SANs satisfy the target mode (e.g. switching self_signed IP cert to ACME).
        normalize_and_validate_cert_sans(&cert.domains, is_self_signed)?;
    }
    if let Some(vdays) = req.validity_days {
        let clamped = vdays.clamp(1, 36_500);
        if clamped != cert.validity_days {
            cert.validity_days = clamped;
        }
    }
    if is_self_signed {
        cert.provider_id = None;
    } else if let Some(provider_id) = req.provider_id {
        cert.provider_id = provider_id;
    }
    if let Some(env) = req.environment {
        if env != "production" && env != "staging" {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "environment must be 'production' or 'staging'".into(),
            ));
        }
        if !is_self_signed && env != cert.environment {
            needs_reissue = true;
            cert.environment = env;
        } else {
            cert.environment = env;
        }
    }
    if let Some(auto_renew) = req.auto_renew {
        cert.auto_renew = auto_renew;
    }
    if let Some(days) = req.renew_before_days {
        cert.renew_before_days = if is_self_signed {
            days.clamp(1, (cert.validity_days - 1).clamp(1, 365))
        } else {
            days.clamp(1, 60)
        };
    } else if is_self_signed {
        cert.renew_before_days = cert
            .renew_before_days
            .clamp(1, (cert.validity_days - 1).clamp(1, 365));
    }
    if needs_reissue && cert.status != "issuing" {
        cert.status = "pending".to_owned();
    }

    let updated: CertificateRow = sqlx::query_as(
        "UPDATE certificates
         SET name = $2, domains = $3, mode = $4, validity_days = $5, provider_id = $6,
             environment = $7, auto_renew = $8, renew_before_days = $9, status = $10, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(&cert.name)
    .bind(&cert.domains)
    .bind(&cert.mode)
    .bind(cert.validity_days)
    .bind(cert.provider_id)
    .bind(&cert.environment)
    .bind(cert.auto_renew)
    .bind(cert.renew_before_days)
    .bind(&cert.status)
    .fetch_one(&mut *tx)
    .await?;

    if name_changed {
        sqlx::query("UPDATE node_certificates SET last_pushed_sha256 = NULL WHERE cert_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }

    if let Some(node_ids) = req.node_ids {
        // Remove detached nodes while preserving push metadata on still-attached nodes.
        sqlx::query("DELETE FROM node_certificates WHERE cert_id = $1 AND NOT (node_id = ANY($2))")
            .bind(id)
            .bind(&node_ids)
            .execute(&mut *tx)
            .await?;

        for nid in &node_ids {
            sqlx::query(
                "INSERT INTO node_certificates (node_id, cert_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(nid)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;

    record_audit(
        &state,
        &user.username,
        "certificate.update",
        "certificate",
        &id.to_string(),
        json!({ "name": updated.name, "domains": updated.domains }),
    )
    .await;

    let links: Vec<NodeCertificateRow> =
        sqlx::query_as("SELECT * FROM node_certificates WHERE cert_id = $1")
            .bind(id)
            .fetch_all(&state.db)
            .await?;
    let pname: Option<(String,)> = if let Some(pid) = updated.provider_id {
        sqlx::query_as("SELECT name FROM acme_providers WHERE id = $1")
            .bind(pid)
            .fetch_optional(&state.db)
            .await?
    } else {
        None
    };

    Ok(Json(serialize_cert_with_nodes(
        &updated,
        pname.as_ref().map(|x| x.0.as_str()),
        &links,
    )))
}

pub(crate) async fn delete_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM certificates WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "certificate not found".into(),
        ));
    }
    record_audit(
        &state,
        &user.username,
        "certificate.delete",
        "certificate",
        &id.to_string(),
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn issue_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let cert: CertificateRow = sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    if cert.mode == "self_signed" {
        let issued = crate::acme::issue_self_signed_certificate(&cert.domains, cert.validity_days)
            .map_err(|err| {
                ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("failed to generate self-signed certificate: {err:#}"),
                )
            })?;
        let key_aad = format!("certificate_key:{id}");
        let key_enc = state
            .cipher
            .encrypt_with_aad(&issued.key_pem, key_aad.as_bytes())
            .map_err(|err| {
                tracing::error!(cert_id = %id, error = %err, "failed to encrypt self-signed key");
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal encryption error".into(),
                )
            })?;
        let status = compute_cert_status(issued.not_after, cert.renew_before_days);
        sqlx::query(
            "UPDATE certificates
             SET cert_pem = $2,
                 key_pem_enc = $3,
                 sha256 = $4,
                 issuer = $5,
                 serial = $6,
                 not_before = $7,
                 not_after = $8,
                 status = $9,
                 issue_step = NULL,
                 last_error = NULL,
                 last_issued_at = NOW(),
                 last_attempt_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1",
        )
        .bind(id)
        .bind(&issued.cert_pem)
        .bind(&key_enc)
        .bind(&issued.sha256)
        .bind(&issued.issuer)
        .bind(&issued.serial)
        .bind(issued.not_before)
        .bind(issued.not_after)
        .bind(status)
        .execute(&state.db)
        .await?;

        record_audit(
            &state,
            &user.username,
            "certificate.issue",
            "certificate",
            &id.to_string(),
            json!({
                "name": cert.name,
                "mode": "self_signed",
                "domains": cert.domains,
                "sha256": issued.sha256,
            }),
        )
        .await;

        let state_bg = state.clone();
        let actor = user.username.clone();
        tokio::spawn(async move {
            let _ = push_certificate_to_nodes(&state_bg, id, &actor).await;
        });

        return Ok(Json(json!({
            "ok": true,
            "status": status,
            "sha256": issued.sha256,
        })));
    }

    if cert.provider_id.is_none() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "assign a Cloudflare DNS provider before issuing".into(),
        ));
    }

    let claimed: Option<(Uuid,)> = sqlx::query_as(
        "UPDATE certificates
         SET status = 'issuing', issue_step = 'acme_order', last_error = NULL, updated_at = NOW()
         WHERE id = $1 AND status != 'issuing'
         RETURNING id",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await?;

    if claimed.is_none() {
        return Ok(Json(json!({ "ok": true, "status": "issuing" })));
    }

    record_audit(
        &state,
        &user.username,
        "certificate.issue",
        "certificate",
        &id.to_string(),
        json!({ "name": cert.name, "mode": "acme", "domains": cert.domains }),
    )
    .await;

    let state_bg = state.clone();
    let actor = user.username.clone();
    tokio::spawn(async move {
        run_certificate_issuance(state_bg, id, actor).await;
    });

    Ok(Json(json!({ "ok": true, "status": "issuing" })))
}

/// Pushes an issued certificate to every attached node by running a validated config+files deploy
/// (which atomically writes `managed/certs/<name>.crt` + `.key` and reloads Raddy).
pub(crate) async fn push_certificate_to_nodes(
    state: &AppState,
    cert_id: Uuid,
    actor: &str,
) -> ApiResult<Vec<Value>> {
    let cert: CertificateRow = sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
        .bind(cert_id)
        .fetch_one(&state.db)
        .await?;
    let Some(cert_sha) = cert.sha256.clone() else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "certificate has not been issued yet".into(),
        ));
    };

    let nodes: Vec<NodeRow> = sqlx::query_as(
        "SELECT n.*
         FROM nodes n
         INNER JOIN node_certificates nc ON nc.node_id = n.id
         WHERE nc.cert_id = $1
           AND n.enabled = TRUE
         ORDER BY n.sort_order ASC, n.name ASC",
    )
    .bind(cert_id)
    .fetch_all(&state.db)
    .await?;

    let mut results = Vec::new();
    for node in nodes {
        // Prefer the node's currently active ('applied') revision matching `last_deployed_sha256`
        // so background ACME renewals update `managed/certs/<name>.{crt,key}` without overwriting
        // an operator rollback or prematurely deploying un-reviewed profile/variable edits.
        let active_applied_rev: Option<(String, String, String)> = if let Some(ref deployed_sha) =
            node.last_deployed_sha256
        {
            sqlx::query_as::<_, RevisionRow>(
                "SELECT * FROM config_revisions
                     WHERE node_id = $1 AND sha256 = $2 AND status = 'applied'
                     ORDER BY revision_num DESC
                     LIMIT 1",
            )
            .bind(node.id)
            .bind(deployed_sha)
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .and_then(|rev| {
                let plain = decrypt_revision_content(&state.cipher, rev.id, &rev.rendered_content);
                (!plain.is_empty()).then_some((rev.format, plain, rev.sha256))
            })
        } else {
            None
        };

        let deploy_plan = if let Some((fmt, rendered, sha)) = active_applied_rev {
            load_node_payload_files(state, node.id)
                .await
                .map(|files| (fmt, rendered, sha, files))
        } else {
            match resolve_node_render(state, &node).await {
                Ok(resolved) if !resolved.unresolved.is_empty() => Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    format!(
                        "unresolved template variables: {}",
                        resolved.unresolved.join(", ")
                    ),
                )),
                Ok(resolved) => Ok((
                    resolved.format,
                    resolved.rendered,
                    resolved.sha256,
                    resolved.files,
                )),
                Err(e) => Err(e),
            }
        };

        match deploy_plan {
            Ok((deploy_fmt, deploy_rendered, deploy_sha, deploy_files)) => {
                match execute_node_deploy(
                    state,
                    &node,
                    actor,
                    deploy_fmt,
                    deploy_rendered,
                    deploy_sha,
                    deploy_files,
                )
                .await
                {
                    Ok(deploy_val) => {
                        let ok = deploy_val
                            .get("ok")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        let err_msg = deploy_val
                            .pointer("/result/error")
                            .or_else(|| deploy_val.get("error"))
                            .and_then(|v| v.as_str())
                            .map(ToOwned::to_owned);
                        if ok {
                            let _ = sqlx::query(
                                "UPDATE node_certificates
                                 SET last_pushed_sha256 = $3, last_pushed_at = NOW(), last_push_error = NULL
                                 WHERE node_id = $1 AND cert_id = $2",
                            )
                            .bind(node.id)
                            .bind(cert_id)
                            .bind(&cert_sha)
                            .execute(&state.db)
                            .await;
                        } else {
                            let _ = sqlx::query(
                                "UPDATE node_certificates
                                 SET last_push_error = $3
                                 WHERE node_id = $1 AND cert_id = $2",
                            )
                            .bind(node.id)
                            .bind(cert_id)
                            .bind(err_msg.as_deref().unwrap_or("deploy rejected by agent"))
                            .execute(&state.db)
                            .await;
                        }
                        results.push(json!({
                            "node_id": node.id,
                            "node_name": node.name,
                            "ok": ok,
                            "error": err_msg,
                        }));
                    }
                    Err(ApiError(_, msg)) => {
                        let _ = sqlx::query(
                            "UPDATE node_certificates SET last_push_error = $3 WHERE node_id = $1 AND cert_id = $2",
                        )
                        .bind(node.id)
                        .bind(cert_id)
                        .bind(&msg)
                        .execute(&state.db)
                        .await;
                        results.push(json!({
                            "node_id": node.id,
                            "node_name": node.name,
                            "ok": false,
                            "error": msg,
                        }));
                    }
                }
            }
            Err(ApiError(_, msg)) => {
                let _ = sqlx::query(
                    "UPDATE node_certificates SET last_push_error = $3 WHERE node_id = $1 AND cert_id = $2",
                )
                .bind(node.id)
                .bind(cert_id)
                .bind(&msg)
                .execute(&state.db)
                .await;
                results.push(json!({
                    "node_id": node.id,
                    "node_name": node.name,
                    "ok": false,
                    "error": msg,
                }));
            }
        }
    }

    Ok(results)
}

async fn push_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let results = push_certificate_to_nodes(&state, id, &user.username).await?;
    record_audit(
        &state,
        &user.username,
        "certificate.push",
        "certificate",
        &id.to_string(),
        json!({ "nodes": results.len() }),
    )
    .await;
    Ok(Json(json!({ "ok": true, "results": results })))
}

// ---------------------------------------------------------------------------
// Scoped API / MCP Bearer Tokens (interactive admin JWT session only)
// ---------------------------------------------------------------------------

async fn list_api_tokens(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let rows: Vec<ApiTokenRow> = sqlx::query_as(
        "SELECT id, name, token_prefix, scope, created_at, last_used_at, expires_at
         FROM api_tokens
         ORDER BY created_at DESC",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(json!({ "tokens": rows })))
}

async fn create_api_token(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateApiTokenReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 64 || name.chars().any(char::is_control) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "token name must be 1–64 printable characters".into(),
        ));
    }
    let scope = match req.scope.trim() {
        "read" => "read",
        "admin" => "admin",
        _ => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "token scope must be 'read' or 'admin'".into(),
            ));
        }
    };
    let expires_at = match req.expires_in_days {
        None => None,
        Some(days) if (1..=3650).contains(&days) => {
            Some(chrono::Utc::now() + chrono::Duration::days(days))
        }
        Some(_) => {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "expires_in_days must be between 1 and 3650 (or null for no expiration)".into(),
            ));
        }
    };

    let id = Uuid::new_v4();
    let (plaintext_token, token_prefix, token_sha256) = generate_api_token();

    let row: ApiTokenRow = sqlx::query_as(
        "INSERT INTO api_tokens (id, name, token_prefix, token_sha256, scope, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name, token_prefix, scope, created_at, last_used_at, expires_at",
    )
    .bind(id)
    .bind(name)
    .bind(&token_prefix)
    .bind(&token_sha256)
    .bind(scope)
    .bind(expires_at)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "token.create",
        "api_token",
        &id.to_string(),
        json!({
            "name": row.name,
            "token_prefix": row.token_prefix,
            "scope": row.scope,
            "expires_at": row.expires_at,
        }),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "token": plaintext_token,
            "record": row,
        })),
    ))
}

async fn delete_api_token(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let deleted: Option<(String, String, String)> =
        sqlx::query_as("DELETE FROM api_tokens WHERE id = $1 RETURNING name, token_prefix, scope")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let Some((name, token_prefix, scope)) = deleted else {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "API token not found".into(),
        ));
    };

    record_audit(
        &state,
        &user.username,
        "token.revoke",
        "api_token",
        &id.to_string(),
        json!({
            "name": name,
            "token_prefix": token_prefix,
            "scope": scope,
        }),
    )
    .await;

    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Global Variables & Node Groups (4-Layer Variable Cascade)
// ---------------------------------------------------------------------------

pub(crate) fn validate_var_key(raw_key: &str) -> Result<String, ApiError> {
    let key = raw_key.trim();
    if key.is_empty() || key.len() > 128 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "variable key must be between 1 and 128 characters".into(),
        ));
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "variable key may only contain [a-zA-Z0-9_.-]".into(),
        ));
    }
    if key == "node" || key.starts_with("node.") {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!("variable key '{key}' is reserved for built-in node.* variables"),
        ));
    }
    Ok(key.to_owned())
}

fn is_secret_mask_string(val: &str) -> bool {
    let t = val.trim();
    t == SECRET_VAR_MASK || t == SECRET_MASK_PLACEHOLDER
}

fn mask_global_var_row(row: GlobalVarRow) -> GlobalVarView {
    let value = if row.is_secret || SecretCipher::is_encrypted(&row.value_text) {
        SECRET_VAR_MASK.to_owned()
    } else {
        row.value_text
    };
    GlobalVarView {
        key: row.key,
        value,
        is_secret: row.is_secret,
        description: row.description,
        updated_at: row.updated_at,
    }
}

pub(crate) async fn list_global_vars(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let rows: Vec<GlobalVarRow> = sqlx::query_as("SELECT * FROM global_vars ORDER BY key ASC")
        .fetch_all(&state.db)
        .await?;
    let items: Vec<GlobalVarView> = rows.into_iter().map(mask_global_var_row).collect();
    Ok(Json(json!({ "global_vars": items })))
}

pub(crate) async fn upsert_global_var(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(raw_key): Path<String>,
    Json(req): Json<UpsertGlobalVarReq>,
) -> ApiResult<Json<GlobalVarView>> {
    let key = validate_var_key(&raw_key)?;
    let existing: Option<GlobalVarRow> = sqlx::query_as("SELECT * FROM global_vars WHERE key = $1")
        .bind(&key)
        .fetch_optional(&state.db)
        .await?;

    let aad = format!("global_var:{key}");

    let (stored_value, next_is_secret, next_desc, is_new) = match existing {
        Some(cur) => {
            let target_secret = req.is_secret.unwrap_or(cur.is_secret);
            let target_desc = req
                .description
                .map(|d| d.trim().to_owned())
                .unwrap_or(cur.description);

            if let Some(ref candidate) = req.value
                && is_secret_mask_string(candidate)
            {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    "refusing to overwrite variable with secret mask placeholder".into(),
                ));
            }

            let old_secret_plain = if cur.is_secret {
                state
                    .cipher
                    .decrypt_with_aad(&cur.value_text, aad.as_bytes())
                    .ok()
            } else {
                None
            };
            let val_text = match (cur.is_secret, target_secret, req.value) {
                (true, false, Some(replacement)) if !replacement.is_empty() => {
                    if let Some(ref old_p) = old_secret_plain {
                        archive_rotated_secret(&state, old_p).await;
                    }
                    replacement
                }
                (true, false, _) => {
                    return Err(ApiError(
                        StatusCode::BAD_REQUEST,
                        "cannot disable secret protection on a global variable without providing a new non-empty value"
                            .into(),
                    ));
                }
                (true, true, Some(new_secret)) => {
                    if new_secret.is_empty() {
                        return Err(ApiError(
                            StatusCode::BAD_REQUEST,
                            "secret global variable value cannot be empty".into(),
                        ));
                    }
                    if let Some(ref old_p) = old_secret_plain
                        && old_p != &new_secret
                    {
                        archive_rotated_secret(&state, old_p).await;
                    }
                    state
                        .cipher
                        .encrypt_with_aad(&new_secret, aad.as_bytes())
                        .map_err(|err| {
                            tracing::error!(key = %key, error = %err, "failed to encrypt global var");
                            ApiError(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "internal encryption error".into(),
                            )
                        })?
                }
                (true, true, None) => cur.value_text,
                (false, true, maybe_val) => {
                    let plain = maybe_val.unwrap_or(cur.value_text);
                    if plain.is_empty() {
                        return Err(ApiError(
                            StatusCode::BAD_REQUEST,
                            "secret global variable value cannot be empty".into(),
                        ));
                    }
                    state
                        .cipher
                        .encrypt_with_aad(&plain, aad.as_bytes())
                        .map_err(|err| {
                            tracing::error!(key = %key, error = %err, "failed to encrypt global var");
                            ApiError(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "internal encryption error".into(),
                            )
                        })?
                }
                (false, false, Some(new_plain)) => new_plain,
                (false, false, None) => cur.value_text,
            };
            (val_text, target_secret, target_desc, false)
        }
        None => {
            let target_secret = req.is_secret.unwrap_or(false);
            let target_desc = req.description.unwrap_or_default().trim().to_owned();
            let raw_val = req.value.ok_or_else(|| {
                ApiError(
                    StatusCode::BAD_REQUEST,
                    "value is required when creating a new global variable".into(),
                )
            })?;
            if is_secret_mask_string(&raw_val) {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    "refusing to save secret mask placeholder as variable value".into(),
                ));
            }
            let val_text = if target_secret {
                if raw_val.is_empty() {
                    return Err(ApiError(
                        StatusCode::BAD_REQUEST,
                        "secret global variable value cannot be empty".into(),
                    ));
                }
                state
                    .cipher
                    .encrypt_with_aad(&raw_val, aad.as_bytes())
                    .map_err(|err| {
                        tracing::error!(key = %key, error = %err, "failed to encrypt global var");
                        ApiError(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "internal encryption error".into(),
                        )
                    })?
            } else {
                raw_val
            };
            (val_text, target_secret, target_desc, true)
        }
    };

    let saved: GlobalVarRow = sqlx::query_as(
        "INSERT INTO global_vars (key, value_text, is_secret, description, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (key) DO UPDATE
         SET value_text = EXCLUDED.value_text,
             is_secret = EXCLUDED.is_secret,
             description = EXCLUDED.description,
             updated_at = NOW()
         RETURNING *",
    )
    .bind(&key)
    .bind(&stored_value)
    .bind(next_is_secret)
    .bind(&next_desc)
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        if is_new {
            "global_var.create"
        } else {
            "global_var.update"
        },
        "global_var",
        &key,
        json!({ "is_secret": next_is_secret }),
    )
    .await;

    Ok(Json(mask_global_var_row(saved)))
}

pub(crate) async fn delete_global_var(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(raw_key): Path<String>,
) -> ApiResult<Json<Value>> {
    let key = raw_key.trim();
    let deleted: Option<GlobalVarRow> =
        sqlx::query_as("DELETE FROM global_vars WHERE key = $1 RETURNING *")
            .bind(key)
            .fetch_optional(&state.db)
            .await?;
    let Some(deleted_row) = deleted else {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "global variable not found".into(),
        ));
    };
    if deleted_row.is_secret {
        let aad = format!("global_var:{}", deleted_row.key);
        if let Ok(old_plain) = state
            .cipher
            .decrypt_with_aad(&deleted_row.value_text, aad.as_bytes())
        {
            archive_rotated_secret(&state, &old_plain).await;
        }
    }
    record_audit(
        &state,
        &user.username,
        "global_var.delete",
        "global_var",
        key,
        json!({}),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

fn validate_group_name(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "group name must be between 1 and 64 characters".into(),
        ));
    }
    if !trimmed.chars().next().is_some_and(char::is_alphanumeric) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "group name must start with a letter or digit".into(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '))
    {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "group name contains unsupported characters (use letters, digits, spaces, '-', '_', or '.')"
                .into(),
        ));
    }
    Ok(trimmed.to_owned())
}

fn validate_group_color(raw: &str) -> Result<String, ApiError> {
    let color = raw.trim().to_ascii_lowercase();
    if VALID_GROUP_COLORS.contains(&color.as_str()) {
        Ok(color)
    } else {
        Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!(
                "invalid group color {raw:?}; expected one of: {}",
                VALID_GROUP_COLORS.join(", ")
            ),
        ))
    }
}

fn validate_plain_vars_object(val: &Value) -> Result<serde_json::Map<String, Value>, ApiError> {
    let Some(obj) = val.as_object() else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "vars must be a JSON object".into(),
        ));
    };
    let mut cleaned = serde_json::Map::with_capacity(obj.len());
    for (raw_k, v) in obj {
        let k = validate_var_key(raw_k)?;
        let str_val = match v {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            _ => {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("variable '{k}' must have a string, number, or boolean value"),
                ));
            }
        };
        if is_secret_mask_string(&str_val) {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("refusing to save secret mask placeholder for variable '{k}'"),
            ));
        }
        cleaned.insert(k, Value::String(str_val));
    }
    Ok(cleaned)
}

fn serialize_node_group(group: &NodeGroupRow, node_count: usize, drifted_count: usize) -> Value {
    let mut secret_keys: Vec<String> = group
        .secret_vars
        .as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    secret_keys.sort();
    json!({
        "id": group.id,
        "name": group.name,
        "description": group.description,
        "color": group.color,
        "vars": group.vars,
        "secret_var_keys": secret_keys,
        "node_count": node_count,
        "drifted_count": drifted_count,
        "sort_order": group.sort_order,
        "created_at": group.created_at,
        "updated_at": group.updated_at,
    })
}

pub(crate) async fn list_node_groups(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let (groups, nodes, drift_ctx): (Vec<NodeGroupRow>, Vec<NodeRow>, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM node_groups ORDER BY sort_order ASC, name ASC")
            .fetch_all(&state.db),
        sqlx::query_as("SELECT * FROM nodes").fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;

    let mut counts: HashMap<Uuid, (usize, usize)> = HashMap::new();
    for n in &nodes {
        if let Some(gid) = n.group_id {
            let entry = counts.entry(gid).or_insert((0, 0));
            entry.0 += 1;
            if drift_ctx.evaluate_node(n).drifted {
                entry.1 += 1;
            }
        }
    }

    let items: Vec<Value> = groups
        .iter()
        .map(|g| {
            let (nc, dc) = counts.get(&g.id).copied().unwrap_or((0, 0));
            serialize_node_group(g, nc, dc)
        })
        .collect();

    Ok(Json(json!({ "groups": items })))
}

pub(crate) async fn create_node_group(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateNodeGroupReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let name = validate_group_name(&req.name)?;
    let color = validate_group_color(&req.color)?;
    let plain_vars = validate_plain_vars_object(&req.vars)?;
    let Some(raw_secrets) = req.secret_vars.as_object() else {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "secret_vars must be a JSON object".into(),
        ));
    };

    let id = Uuid::new_v4();
    let mut enc_secrets = serde_json::Map::with_capacity(raw_secrets.len());
    for (raw_k, raw_v) in raw_secrets {
        let k = validate_var_key(raw_k)?;
        if plain_vars.contains_key(&k) {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("variable '{k}' cannot be present in both vars and secret_vars"),
            ));
        }
        let Some(plain_str) = raw_v.as_str() else {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("secret variable '{k}' must be a string"),
            ));
        };
        if plain_str.is_empty() || is_secret_mask_string(plain_str) {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("secret variable '{k}' must have a non-empty value"),
            ));
        }
        let aad = format!("node_group:{id}:{k}");
        let ciphertext = state
            .cipher
            .encrypt_with_aad(plain_str, aad.as_bytes())
            .map_err(|err| {
                tracing::error!(group_id = %id, key = %k, error = %err, "failed to encrypt group secret var");
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal encryption error".into(),
                )
            })?;
        enc_secrets.insert(k, Value::String(ciphertext));
    }

    let row: NodeGroupRow = sqlx::query_as(
        "INSERT INTO node_groups (id, name, description, color, vars, secret_vars, sort_order)
         VALUES (
             $1, $2, $3, $4, $5, $6,
             COALESCE((SELECT MAX(sort_order) + 1 FROM node_groups), 0)
         )
         RETURNING *",
    )
    .bind(id)
    .bind(&name)
    .bind(req.description.trim())
    .bind(&color)
    .bind(Value::Object(plain_vars))
    .bind(Value::Object(enc_secrets))
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "node_group.create",
        "node_group",
        &id.to_string(),
        json!({ "name": row.name, "color": row.color }),
    )
    .await;

    Ok((StatusCode::CREATED, Json(serialize_node_group(&row, 0, 0))))
}

pub(crate) async fn update_node_group(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateNodeGroupReq>,
) -> ApiResult<Json<Value>> {
    let existing: NodeGroupRow = sqlx::query_as("SELECT * FROM node_groups WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    let next_name = match req.name {
        Some(ref n) => validate_group_name(n)?,
        None => existing.name.clone(),
    };
    let next_desc = req
        .description
        .map(|d| d.trim().to_owned())
        .unwrap_or_else(|| existing.description.clone());
    let next_color = match req.color {
        Some(ref c) => validate_group_color(c)?,
        None => existing.color.clone(),
    };

    let existing_secrets = existing
        .secret_vars
        .as_object()
        .cloned()
        .unwrap_or_default();
    let mut existing_plain_secrets: HashMap<String, String> = HashMap::new();
    for (k, v) in &existing_secrets {
        if let Some(enc) = v.as_str() {
            let aad = format!("node_group:{id}:{k}");
            if let Ok(plain) = state.cipher.decrypt_with_aad(enc, aad.as_bytes()) {
                existing_plain_secrets.insert(k.clone(), plain);
            }
        }
    }
    let mut rotated_plains: Vec<String> = Vec::new();
    let mut next_secrets = existing_secrets.clone();

    if let Some(del_keys) = req.delete_secret_keys {
        for dk in del_keys {
            let trimmed = dk.trim();
            if next_secrets.remove(trimmed).is_some()
                && let Some(old_p) = existing_plain_secrets.get(trimmed)
            {
                rotated_plains.push(old_p.clone());
            }
        }
    }

    let next_plain_vars = match req.vars {
        Some(ref raw_vars) => {
            let Some(obj) = raw_vars.as_object() else {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    "vars must be a JSON object".into(),
                ));
            };
            for (raw_k, raw_v) in obj {
                let k = validate_var_key(raw_k)?;
                if existing_secrets.contains_key(&k) {
                    let s = raw_v.as_str().unwrap_or("");
                    if s.is_empty() || is_secret_mask_string(s) {
                        return Err(ApiError(
                            StatusCode::BAD_REQUEST,
                            format!(
                                "cannot downgrade secret group variable '{k}' to non-secret without providing a new non-empty value"
                            ),
                        ));
                    }
                    next_secrets.remove(&k);
                    if let Some(old_p) = existing_plain_secrets.get(&k) {
                        rotated_plains.push(old_p.clone());
                    }
                }
            }
            validate_plain_vars_object(raw_vars)?
        }
        None => existing.vars.as_object().cloned().unwrap_or_default(),
    };

    if let Some(raw_sec_val) = req.secret_vars {
        let Some(sec_obj) = raw_sec_val.as_object() else {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "secret_vars must be a JSON object".into(),
            ));
        };
        for (raw_k, v) in sec_obj {
            let k = validate_var_key(raw_k)?;
            if v.is_null() {
                if next_secrets.remove(&k).is_some()
                    && let Some(old_p) = existing_plain_secrets.get(&k)
                {
                    rotated_plains.push(old_p.clone());
                }
                continue;
            }
            if next_plain_vars.contains_key(&k) {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("variable '{k}' cannot be present in both vars and secret_vars"),
                ));
            }
            let Some(plain_str) = v.as_str() else {
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("secret variable '{k}' must be a string or null"),
                ));
            };
            if plain_str.is_empty() || is_secret_mask_string(plain_str) {
                if existing_secrets.contains_key(&k) {
                    continue;
                }
                return Err(ApiError(
                    StatusCode::BAD_REQUEST,
                    format!("new secret variable '{k}' must have a non-empty value"),
                ));
            }
            if let Some(old_p) = existing_plain_secrets.get(&k)
                && old_p != plain_str
            {
                rotated_plains.push(old_p.clone());
            }
            let aad = format!("node_group:{id}:{k}");
            let ciphertext = state
                .cipher
                .encrypt_with_aad(plain_str, aad.as_bytes())
                .map_err(|err| {
                    tracing::error!(group_id = %id, key = %k, error = %err, "failed to encrypt group secret var");
                    ApiError(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "internal encryption error".into(),
                    )
                })?;
            next_secrets.insert(k, Value::String(ciphertext));
        }
    }

    for k in next_plain_vars.keys() {
        if next_secrets.contains_key(k) {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("variable '{k}' cannot be present in both vars and secret_vars"),
            ));
        }
    }

    for old_p in rotated_plains {
        archive_rotated_secret(&state, &old_p).await;
    }

    let updated: NodeGroupRow = sqlx::query_as(
        "UPDATE node_groups
         SET name = $2, description = $3, color = $4, vars = $5, secret_vars = $6, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(&next_name)
    .bind(&next_desc)
    .bind(&next_color)
    .bind(Value::Object(next_plain_vars))
    .bind(Value::Object(next_secrets))
    .fetch_one(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "node_group.update",
        "node_group",
        &id.to_string(),
        json!({ "name": updated.name, "color": updated.color }),
    )
    .await;

    let (nodes, drift_ctx): (Vec<NodeRow>, FleetDriftContext) = tokio::try_join!(
        sqlx::query_as("SELECT * FROM nodes WHERE group_id = $1")
            .bind(id)
            .fetch_all(&state.db),
        FleetDriftContext::load(&state),
    )?;
    let drifted_count = nodes
        .iter()
        .filter(|n| drift_ctx.evaluate_node(n).drifted)
        .count();

    Ok(Json(serialize_node_group(
        &updated,
        nodes.len(),
        drifted_count,
    )))
}

pub(crate) async fn delete_node_group(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let deleted: Option<NodeGroupRow> =
        sqlx::query_as("DELETE FROM node_groups WHERE id = $1 RETURNING *")
            .bind(id)
            .fetch_optional(&state.db)
            .await?;
    let Some(deleted_group) = deleted else {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "node group not found".into(),
        ));
    };
    if let Some(sec_obj) = deleted_group.secret_vars.as_object() {
        for (k, v) in sec_obj {
            if let Some(enc) = v.as_str() {
                let aad = format!("node_group:{id}:{k}");
                if let Ok(old_p) = state.cipher.decrypt_with_aad(enc, aad.as_bytes()) {
                    archive_rotated_secret(&state, &old_p).await;
                }
            }
        }
    }
    let name = deleted_group.name;

    record_audit(
        &state,
        &user.username,
        "node_group.delete",
        "node_group",
        &id.to_string(),
        json!({ "name": name }),
    )
    .await;

    Ok(Json(json!({ "ok": true })))
}

pub(crate) async fn deploy_node_group(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let group: NodeGroupRow = sqlx::query_as("SELECT * FROM node_groups WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let nodes: Vec<NodeRow> = sqlx::query_as(
        "SELECT * FROM nodes WHERE group_id = $1 AND enabled = TRUE ORDER BY sort_order ASC, name ASC",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let mut deployed = 0usize;
    let mut failed = 0usize;
    let mut results = Vec::with_capacity(nodes.len());

    for node in &nodes {
        let (ok, outcome) = match resolve_node_render(&state, node).await {
            Ok(resolved) if resolved.unresolved.is_empty() => {
                match execute_node_deploy(
                    &state,
                    node,
                    &user.username,
                    resolved.format,
                    resolved.rendered,
                    resolved.sha256,
                    resolved.files,
                )
                .await
                {
                    Ok(v) => {
                        let deploy_ok = v.get("ok").and_then(Value::as_bool).unwrap_or(false);
                        (deploy_ok, v)
                    }
                    Err(e) => (false, json!({ "ok": false, "error": e.1 })),
                }
            }
            Ok(resolved) => (
                false,
                json!({
                    "ok": false,
                    "error": format!("unresolved vars: {}", resolved.unresolved.join(", "))
                }),
            ),
            Err(e) => (false, json!({ "ok": false, "error": e.1 })),
        };
        if ok {
            deployed += 1;
        } else {
            failed += 1;
        }
        results.push(json!({
            "node_id": node.id,
            "node_name": node.name,
            "ok": ok,
            "outcome": outcome,
        }));
    }

    record_audit(
        &state,
        &user.username,
        "node_group.deploy",
        "node_group",
        &id.to_string(),
        json!({
            "name": group.name,
            "total": nodes.len(),
            "deployed": deployed,
            "failed": failed,
        }),
    )
    .await;

    Ok(Json(json!({
        "ok": failed == 0,
        "group_id": group.id,
        "group_name": group.name,
        "total": nodes.len(),
        "deployed": deployed,
        "failed": failed,
        "results": results,
    })))
}

// ---------------------------------------------------------------------------
// Phase 8: Fleet, Node, Group, Per-Site & Layer-4 Statistics Endpoints
// ---------------------------------------------------------------------------

pub(crate) async fn stats_overview(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Query(query): Query<crate::stats::StatsQuery>,
) -> ApiResult<Json<Value>> {
    let full = crate::stats::compute_analytics(&state, &query)
        .await
        .map_err(|msg| ApiError(StatusCode::BAD_REQUEST, msg))?;
    Ok(Json(full))
}

pub(crate) async fn stats_nodes(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Query(query): Query<crate::stats::StatsQuery>,
) -> ApiResult<Json<Value>> {
    let full = crate::stats::compute_analytics(&state, &query)
        .await
        .map_err(|msg| ApiError(StatusCode::BAD_REQUEST, msg))?;
    Ok(Json(crate::stats::project_stats_section(full, "nodes")))
}

pub(crate) async fn stats_sites(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Query(query): Query<crate::stats::StatsQuery>,
) -> ApiResult<Json<Value>> {
    let full = crate::stats::compute_analytics(&state, &query)
        .await
        .map_err(|msg| ApiError(StatusCode::BAD_REQUEST, msg))?;
    Ok(Json(crate::stats::project_stats_section(full, "sites")))
}

pub(crate) async fn stats_streams(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Query(query): Query<crate::stats::StatsQuery>,
) -> ApiResult<Json<Value>> {
    let full = crate::stats::compute_analytics(&state, &query)
        .await
        .map_err(|msg| ApiError(StatusCode::BAD_REQUEST, msg))?;
    Ok(Json(crate::stats::project_stats_section(full, "streams")))
}
