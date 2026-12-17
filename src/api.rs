use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use axum_extra::extract::cookie::CookieJar;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    AppState,
    acme::{compute_cert_status, run_certificate_issuance, verify_cloudflare_token},
    agent_client::{AgentDeployRequest, AgentManagedFile},
    auth::{
        AuthUser, clear_session_cookie, hash_password, issue_jwt, session_cookie, verify_password,
    },
    crypto::mask_token,
    models::{
        AcmeProviderRow, AuditRow, CertificateRow, CreateAcmeProviderReq, CreateCertificateReq,
        CreateNodeReq, CredentialsReq, ManagedFileRow, MetricPointRow, NodeCertificateRow,
        NodeRow, RevisionRow, TemplateRow, UpdateAcmeProviderReq, UpdateCertificateReq,
        UpdateNodeReq, UpsertFileReq, UpsertTemplateReq, ValidateTemplateReq,
        VerifyCloudflareTokenReq,
    },
    poller::poll_one_node,
    template::{render_config, sha256_str},
};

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
            sqlx::Error::Database(db_err) if db_err.code().as_deref() == Some("23505") => {
                Self(StatusCode::CONFLICT, "resource already exists".into())
            }
            _ => Self(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("database error: {err}"),
            ),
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
        .route(
            "/api/v1/healthz",
            get(|| async { Json(json!({ "ok": true })) }),
        )
        // Auth
        .route("/api/v1/auth/status", get(auth_status))
        .route("/api/v1/auth/setup", post(auth_setup))
        .route("/api/v1/auth/login", post(auth_login))
        .route("/api/v1/auth/logout", post(auth_logout))
        // Dashboard & Audit
        .route("/api/v1/dashboard", get(dashboard))
        .route("/api/v1/audit", get(list_audit))
        // Nodes
        .route("/api/v1/nodes", get(list_nodes).post(create_node))
        .route(
            "/api/v1/nodes/{id}",
            get(get_node).patch(update_node).delete(delete_node),
        )
        .route("/api/v1/nodes/{id}/rotate-cert", post(rotate_node_cert))
        .route("/api/v1/nodes/{id}/poll", post(poll_node_now))
        .route("/api/v1/nodes/{id}/metrics", get(node_metrics))
        .route("/api/v1/nodes/{id}/render", get(render_node_config))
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
        .route(
            "/api/v1/templates/{id}",
            get(get_template)
                .patch(update_template)
                .delete(delete_template),
        )
        .route("/api/v1/templates/{id}/deploy", post(deploy_template_nodes))
        // Managed files
        .route("/api/v1/files", get(list_files).post(create_file))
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
        .with_state(state)
}

async fn record_audit(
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
// Auth
// ---------------------------------------------------------------------------

async fn auth_status(
    State(state): State<Arc<AppState>>,
    user: Option<AuthUser>,
) -> ApiResult<Json<Value>> {
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({
        "needs_setup": count.0 == 0,
        "authenticated": user.is_some(),
        "username": user.as_ref().map(|u| u.username.as_str()),
        "panel_version": env!("CARGO_PKG_VERSION"),
    })))
}

async fn auth_setup(
    State(state): State<Arc<AppState>>,
    jar: CookieJar,
    Json(req): Json<CredentialsReq>,
) -> ApiResult<(CookieJar, Json<Value>)> {
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM admins")
        .fetch_one(&state.db)
        .await?;
    if count.0 > 0 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "panel administrator already exists".into(),
        ));
    }
    let username = req.username.trim();
    if username.len() < 3 || req.password.len() < 8 {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "username must be >= 3 chars and password >= 8 chars".into(),
        ));
    }
    let id = Uuid::new_v4();
    let hash = hash_password(&req.password)?;
    sqlx::query(
        "INSERT INTO admins (id, username, password_hash, role) VALUES ($1, $2, $3, 'admin')",
    )
    .bind(id)
    .bind(username)
    .bind(hash)
    .execute(&state.db)
    .await?;

    let token = issue_jwt(&state.jwt_secret, id, username, "admin")?;
    record_audit(
        &state,
        username,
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
    jar: CookieJar,
    Json(req): Json<CredentialsReq>,
) -> ApiResult<(CookieJar, Json<Value>)> {
    let row: Option<(Uuid, String, String, String)> =
        sqlx::query_as("SELECT id, username, password_hash, role FROM admins WHERE username = $1")
            .bind(req.username.trim())
            .fetch_optional(&state.db)
            .await?;

    let Some((id, username, hash, role)) = row else {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "invalid username or password".into(),
        ));
    };
    if !verify_password(&req.password, &hash) {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "invalid username or password".into(),
        ));
    }
    let token = issue_jwt(&state.jwt_secret, id, &username, &role)?;
    Ok((
        jar.add(session_cookie(token.clone(), state.config.cookie_secure)),
        Json(json!({ "ok": true, "username": username, "token": token })),
    ))
}

async fn auth_logout(
    State(state): State<Arc<AppState>>,
    jar: CookieJar,
) -> (CookieJar, Json<Value>) {
    (
        jar.add(clear_session_cookie(state.config.cookie_secure)),
        Json(json!({ "ok": true })),
    )
}

// ---------------------------------------------------------------------------
// Dashboard & Audit
// ---------------------------------------------------------------------------

async fn dashboard(State(state): State<Arc<AppState>>, _user: AuthUser) -> ApiResult<Json<Value>> {
    let nodes: Vec<NodeRow> = sqlx::query_as("SELECT * FROM nodes ORDER BY name ASC")
        .fetch_all(&state.db)
        .await?;
    let recent_audit: Vec<AuditRow> =
        sqlx::query_as("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 20")
            .fetch_all(&state.db)
            .await?;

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
    let mut expiring_certs = Vec::new();

    for n in &nodes {
        match n.status.as_str() {
            "online" => online += 1,
            "degraded" => degraded += 1,
            _ => offline += 1,
        }
        if let (Some(active), Some(deployed)) = (&n.active_config_sha256, &n.last_deployed_sha256)
            && active != deployed
        {
            drifted += 1;
        }
        if let Some(m) = &n.last_metrics
            && let Some(raddy) = m.get("raddy")
        {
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
            if let Some(st) = raddy.get("stream") {
                total_stream_bytes_in += st.get("bytes_in").and_then(Value::as_u64).unwrap_or(0);
                total_stream_bytes_out += st.get("bytes_out").and_then(Value::as_u64).unwrap_or(0);
                if n.status == "online" {
                    total_stream_bps_in +=
                        st.get("bytes_in_per_sec").and_then(Value::as_u64).unwrap_or(0);
                    total_stream_bps_out +=
                        st.get("bytes_out_per_sec").and_then(Value::as_u64).unwrap_or(0);
                }
            }
            if let Some(certs) = raddy.get("cert_expiry_seconds").and_then(Value::as_object) {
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

async fn list_nodes(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<NodeRow>>> {
    let rows: Vec<NodeRow> = sqlx::query_as("SELECT * FROM nodes ORDER BY name ASC")
        .fetch_all(&state.db)
        .await?;
    Ok(Json(rows))
}

async fn get_node(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let file_ids: Vec<(Uuid,)> =
        sqlx::query_as("SELECT file_id FROM node_files WHERE node_id = $1")
            .bind(id)
            .fetch_all(&state.db)
            .await?;
    let cert_ids: Vec<(Uuid,)> =
        sqlx::query_as("SELECT cert_id FROM node_certificates WHERE node_id = $1")
            .bind(id)
            .fetch_all(&state.db)
            .await?;
    let mut val = serde_json::to_value(&node).unwrap_or_default();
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

async fn create_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateNodeReq>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    if req.name.trim().is_empty() || req.host.trim().is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "name and host are required".into(),
        ));
    }
    if !(1..=65535).contains(&req.agent_port) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "agent_port must be 1..=65535".into(),
        ));
    }
    let id = Uuid::new_v4();
    let node_cert = state
        .pki
        .issue_node_cert_bundle(req.name.trim(), req.host.trim())?;

    let node: NodeRow = sqlx::query_as(
        "INSERT INTO nodes (id, name, host, agent_port, region, tags, template_id, format, override_body, vars)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.host.trim())
    .bind(req.agent_port)
    .bind(req.region.trim())
    .bind(&req.tags)
    .bind(req.template_id)
    .bind(&req.format)
    .bind(&req.override_body)
    .bind(&req.vars)
    .fetch_one(&state.db)
    .await?;

    for file_id in &req.file_ids {
        sqlx::query(
            "INSERT INTO node_files (node_id, file_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(file_id)
        .execute(&state.db)
        .await?;
    }

    record_audit(
        &state,
        &user.username,
        "node.create",
        "node",
        &id.to_string(),
        json!({ "name": node.name, "host": node.host, "port": node.agent_port }),
    )
    .await;

    let env_snippet = format!(
        "AGENT_LISTEN=0.0.0.0:{}\nNODE_CERT={}\nRADDY_BIN=/usr/local/bin/raddy\nRADDY_CONFIG_PATH=/etc/raddy/Raddyfile\nRADDY_METRICS_URL=http://127.0.0.1:9100\n",
        node.agent_port, node_cert
    );

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "node": node,
            "node_cert": node_cert,
            "agent_env_snippet": env_snippet,
        })),
    ))
}

async fn update_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateNodeReq>,
) -> ApiResult<Json<NodeRow>> {
    let mut node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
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

    let updated: NodeRow = sqlx::query_as(
        "UPDATE nodes
         SET name = $2, host = $3, agent_port = $4, region = $5, tags = $6,
             enabled = $7, template_id = $8, format = $9, override_body = $10, vars = $11,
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
    .bind(node.template_id)
    .bind(&node.format)
    .bind(&node.override_body)
    .bind(&node.vars)
    .fetch_one(&state.db)
    .await?;

    if let Some(file_ids) = req.file_ids {
        sqlx::query("DELETE FROM node_files WHERE node_id = $1")
            .bind(id)
            .execute(&state.db)
            .await?;
        for fid in file_ids {
            sqlx::query(
                "INSERT INTO node_files (node_id, file_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(fid)
            .execute(&state.db)
            .await?;
        }
    }

    if let Some(cert_ids) = req.cert_ids {
        sqlx::query(
            "DELETE FROM node_certificates WHERE node_id = $1 AND NOT (cert_id = ANY($2))",
        )
        .bind(id)
        .bind(&cert_ids)
        .execute(&state.db)
        .await?;
        for cid in cert_ids {
            sqlx::query(
                "INSERT INTO node_certificates (node_id, cert_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(cid)
            .execute(&state.db)
            .await?;
        }
    }

    record_audit(
        &state,
        &user.username,
        "node.update",
        "node",
        &id.to_string(),
        json!({ "name": updated.name }),
    )
    .await;

    Ok(Json(updated))
}

async fn delete_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let res = sqlx::query("DELETE FROM nodes WHERE id = $1")
        .bind(id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError(StatusCode::NOT_FOUND, "node not found".into()));
    }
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

async fn rotate_node_cert(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let node_cert = state.pki.issue_node_cert_bundle(&node.name, &node.host)?;
    record_audit(
        &state,
        &user.username,
        "node.rotate_cert",
        "node",
        &id.to_string(),
        json!({ "name": node.name }),
    )
    .await;
    Ok(Json(json!({
        "node_cert": node_cert,
        "agent_env_snippet": format!(
            "AGENT_LISTEN=0.0.0.0:{}\nNODE_CERT={}\nRADDY_BIN=/usr/local/bin/raddy\nRADDY_CONFIG_PATH=/etc/raddy/Raddyfile\nRADDY_METRICS_URL=http://127.0.0.1:9100\n",
            node.agent_port, node_cert
        ),
    })))
}

async fn poll_node_now(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<NodeRow>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    poll_one_node(&state, node.id, &node.host, node.agent_port).await;
    let refreshed: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(refreshed))
}

#[derive(Deserialize)]
struct MetricsQuery {
    minutes: Option<i64>,
}

async fn node_metrics(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
    Query(q): Query<MetricsQuery>,
) -> ApiResult<Json<Vec<MetricPointRow>>> {
    let minutes = q.minutes.unwrap_or(60).clamp(5, 14 * 24 * 60);
    let rows: Vec<MetricPointRow> = sqlx::query_as(
        "SELECT recorded_at, payload
         FROM node_metrics
         WHERE node_id = $1 AND recorded_at >= NOW() - ($2::bigint * INTERVAL '1 minute')
         ORDER BY recorded_at ASC
         LIMIT 500",
    )
    .bind(id)
    .bind(minutes)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

async fn resolve_node_render(
    state: &AppState,
    node: &NodeRow,
) -> ApiResult<(String, String, String, Vec<String>, Vec<AgentManagedFile>)> {
    let template: Option<TemplateRow> = if let Some(tid) = node.template_id {
        sqlx::query_as("SELECT * FROM templates WHERE id = $1")
            .bind(tid)
            .fetch_optional(&state.db)
            .await?
    } else {
        None
    };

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

    let rendered = render_config(
        &raw_body,
        &node.name,
        &node.host,
        &node.region,
        template.as_ref().map(|t| &t.default_vars),
        &node.vars,
    );

    let files: Vec<ManagedFileRow> = sqlx::query_as(
        "SELECT mf.*
         FROM managed_files mf
         INNER JOIN node_files nf ON nf.file_id = mf.id
         WHERE nf.node_id = $1
         ORDER BY mf.rel_path ASC",
    )
    .bind(node.id)
    .fetch_all(&state.db)
    .await?;

    let mut payload_files: Vec<AgentManagedFile> = files
        .into_iter()
        .map(|f| AgentManagedFile {
            rel_path: f.rel_path,
            content: f.content,
            is_secret: f.is_secret,
        })
        .collect();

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
    .bind(node.id)
    .fetch_all(&state.db)
    .await?;

    for cert in certs {
        if let (Some(cert_pem), Some(key_enc)) = (cert.cert_pem, cert.key_pem_enc) {
            let key_pem = state.cipher.decrypt(&key_enc).map_err(|e| {
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("could not decrypt private key for certificate {}: {e}", cert.name),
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

    Ok((
        format,
        rendered.rendered,
        rendered.sha256,
        rendered.unresolved,
        payload_files,
    ))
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
    let (format, rendered, sha256, unresolved, files) = resolve_node_render(&state, &node).await?;
    Ok(Json(json!({
        "format": format,
        "rendered": rendered,
        "sha256": sha256,
        "unresolved_vars": unresolved,
        "files": files.iter().map(|f| json!({
            "rel_path": f.rel_path,
            "is_secret": f.is_secret,
            "bytes": f.content.len(),
        })).collect::<Vec<_>>(),
    })))
}

async fn fetch_live_config(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let live = state
        .agent
        .live_config(&node.host, node.agent_port)
        .await
        .map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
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
    let (format, rendered, sha256, unresolved, files) = resolve_node_render(&state, &node).await?;
    let result = state
        .agent
        .deploy(
            &node.host,
            node.agent_port,
            &AgentDeployRequest {
                revision_id: None,
                format,
                content: rendered,
                files,
                dry_run: true,
            },
        )
        .await
        .map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    Ok(Json(json!({
        "sha256": sha256,
        "unresolved_vars": unresolved,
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
    let next_rev: (i32,) = sqlx::query_as(
        "SELECT COALESCE(MAX(revision_num), 0) + 1 FROM config_revisions WHERE node_id = $1",
    )
    .bind(node.id)
    .fetch_one(&state.db)
    .await?;

    let rev_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO config_revisions (id, node_id, revision_num, format, rendered_content, sha256, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)",
    )
    .bind(rev_id)
    .bind(node.id)
    .bind(next_rev.0)
    .bind(&format)
    .bind(&rendered)
    .bind(&sha256)
    .bind(actor)
    .execute(&state.db)
    .await?;

    let agent_res = state
        .agent
        .deploy(
            &node.host,
            node.agent_port,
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
                     active_config_sha256 = COALESCE($3, $2),
                     last_error = NULL,
                     updated_at = NOW()
                 WHERE id = $1",
            )
            .bind(node.id)
            .bind(&sha256)
            .bind(&resp.active_config_sha256)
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

async fn deploy_node_config(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let (format, rendered, sha256, unresolved, files) = resolve_node_render(&state, &node).await?;
    if !unresolved.is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            format!("unresolved template variables: {}", unresolved.join(", ")),
        ));
    }
    let out = execute_node_deploy(
        &state,
        &node,
        &user.username,
        format,
        rendered,
        sha256,
        files,
    )
    .await?;
    Ok(Json(out))
}

async fn reload_node(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let node: NodeRow = sqlx::query_as("SELECT * FROM nodes WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;
    let res = state
        .agent
        .reload(&node.host, node.agent_port)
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

async fn list_revisions(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<RevisionRow>>> {
    let rows: Vec<RevisionRow> = sqlx::query_as(
        "SELECT * FROM config_revisions WHERE node_id = $1 ORDER BY revision_num DESC LIMIT 50",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

async fn rollback_revision(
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
    let files: Vec<ManagedFileRow> = sqlx::query_as(
        "SELECT mf.* FROM managed_files mf
         INNER JOIN node_files nf ON nf.file_id = mf.id
         WHERE nf.node_id = $1",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;
    let payload_files = files
        .into_iter()
        .map(|f| AgentManagedFile {
            rel_path: f.rel_path,
            content: f.content,
            is_secret: f.is_secret,
        })
        .collect();

    let out = execute_node_deploy(
        &state,
        &node,
        &user.username,
        rev.format,
        rev.rendered_content,
        rev.sha256,
        payload_files,
    )
    .await?;
    Ok(Json(out))
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

async fn list_templates(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<TemplateRow>>> {
    let rows: Vec<TemplateRow> = sqlx::query_as("SELECT * FROM templates ORDER BY name ASC")
        .fetch_all(&state.db)
        .await?;
    Ok(Json(rows))
}

async fn get_template(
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

async fn create_template(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<UpsertTemplateReq>,
) -> ApiResult<(StatusCode, Json<TemplateRow>)> {
    let id = Uuid::new_v4();
    let row: TemplateRow = sqlx::query_as(
        "INSERT INTO templates (id, name, description, format, body, default_vars)
         VALUES ($1, $2, $3, $4, $5, $6)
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
        "template.create",
        "template",
        &id.to_string(),
        json!({ "name": row.name }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn update_template(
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

async fn delete_template(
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

/// Validates a profile draft locally on the panel using the local `raddy validate` binary,
/// staging managed files & issued certificates into a temporary directory so paths resolve cleanly.
async fn validate_template_local(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
    Json(req): Json<ValidateTemplateReq>,
) -> ApiResult<Json<Value>> {
    let rendered = render_config(
        &req.body,
        "preview-node",
        "127.0.0.1",
        "eu",
        Some(&req.default_vars),
        &json!({}),
    );

    if req.format == "json"
        && let Err(err) = serde_json::from_str::<Value>(&rendered.rendered)
    {
        return Ok(Json(json!({
            "ok": false,
            "unresolved_vars": rendered.unresolved,
            "stdout": "",
            "stderr": format!("invalid JSON: {err}"),
            "error": format!("invalid JSON: {err}"),
        })));
    }

    let tmp_dir = std::env::temp_dir().join(format!("raddy-panel-validate-{}", Uuid::new_v4()));
    let managed_dir = tmp_dir.join("managed");
    if let Err(err) = tokio::fs::create_dir_all(&managed_dir).await {
        return Err(ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not create validation temp dir: {err}"),
        ));
    }

    let result = async {
        // Stage managed files so directives like `remote_ip_file managed/...` validate accurately.
        let files: Vec<ManagedFileRow> = sqlx::query_as("SELECT * FROM managed_files")
            .fetch_all(&state.db)
            .await?;
        for f in files {
            if validate_rel_path(&f.rel_path).is_err() {
                continue;
            }
            let target = managed_dir.join(&f.rel_path);
            if let Some(parent) = target.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            let _ = tokio::fs::write(&target, f.content.as_bytes()).await;
        }

        // Stage issued certificates so directives like `tls managed/certs/X.crt managed/certs/X.key` validate.
        let certs: Vec<CertificateRow> = sqlx::query_as(
            "SELECT * FROM certificates WHERE cert_pem IS NOT NULL AND key_pem_enc IS NOT NULL",
        )
        .fetch_all(&state.db)
        .await?;
        if !certs.is_empty() {
            let certs_dir = managed_dir.join("certs");
            let _ = tokio::fs::create_dir_all(&certs_dir).await;
            for c in certs {
                if let (Some(cert_pem), Some(key_enc)) = (c.cert_pem, c.key_pem_enc)
                    && let Ok(key_pem) = state.cipher.decrypt(&key_enc)
                {
                    let _ = tokio::fs::write(certs_dir.join(format!("{}.crt", c.name)), cert_pem).await;
                    let key_path = certs_dir.join(format!("{}.key", c.name));
                    let _ = tokio::fs::write(&key_path, key_pem).await;
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = tokio::fs::set_permissions(
                            &key_path,
                            std::fs::Permissions::from_mode(0o600),
                        )
                        .await;
                    }
                }
            }
        }

        let filename = if req.format == "json" {
            "raddy.json"
        } else {
            "Raddyfile"
        };
        let cfg_path = tmp_dir.join(filename);
        tokio::fs::write(&cfg_path, rendered.rendered.as_bytes())
            .await
            .map_err(|e| {
                ApiError(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("could not write temporary config: {e}"),
                )
            })?;

        let bin = resolve_raddy_bin(&state.config.raddy_bin);
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            tokio::process::Command::new(&bin)
                .args(["validate", "--config"])
                .arg(&cfg_path)
                .current_dir(&tmp_dir)
                .output(),
        )
        .await
        .map_err(|_| ApiError(StatusCode::GATEWAY_TIMEOUT, "raddy validate timed out".into()))?
        .map_err(|e| {
            ApiError(
                StatusCode::BAD_REQUEST,
                format!("could not execute local raddy binary ({bin}): {e}"),
            )
        })?;

        let tmp_prefix = format!("{}/", tmp_dir.display());
        let clean = |bytes: &[u8]| {
            String::from_utf8_lossy(bytes)
                .replace(&tmp_prefix, "")
                .trim()
                .to_owned()
        };
        let stdout = clean(&output.stdout);
        let stderr = clean(&output.stderr);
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

    let _ = tokio::fs::remove_dir_all(&tmp_dir).await;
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
        "SELECT * FROM nodes WHERE template_id = $1 AND enabled = TRUE ORDER BY name ASC",
    )
    .bind(id)
    .fetch_all(&state.db)
    .await?;

    let mut results = Vec::with_capacity(nodes.len());
    for node in &nodes {
        let outcome = match resolve_node_render(&state, node).await {
            Ok((format, rendered, sha256, unresolved, files)) if unresolved.is_empty() => {
                match execute_node_deploy(
                    &state,
                    node,
                    &user.username,
                    format,
                    rendered,
                    sha256,
                    files,
                )
                .await
                {
                    Ok(v) => v,
                    Err(e) => json!({ "ok": false, "error": e.1 }),
                }
            }
            Ok((_, _, _, unresolved, _)) => json!({
                "ok": false,
                "error": format!("unresolved vars: {}", unresolved.join(", "))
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
    if row.is_secret {
        row.content = "•••••••• (secret — write-only)".to_owned();
    }
    row
}

async fn list_files(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Vec<ManagedFileRow>>> {
    let rows: Vec<ManagedFileRow> =
        sqlx::query_as("SELECT * FROM managed_files ORDER BY rel_path ASC")
            .fetch_all(&state.db)
            .await?;
    Ok(Json(rows.into_iter().map(mask_secret_file).collect()))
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

async fn create_file(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<UpsertFileReq>,
) -> ApiResult<(StatusCode, Json<ManagedFileRow>)> {
    validate_rel_path(&req.rel_path)?;
    let id = Uuid::new_v4();
    let sha = sha256_str(&req.content);
    let row: ManagedFileRow = sqlx::query_as(
        "INSERT INTO managed_files (id, name, rel_path, kind, content, is_secret, sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.rel_path.trim())
    .bind(&req.kind)
    .bind(&req.content)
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
        json!({ "name": row.name, "rel_path": row.rel_path, "is_secret": row.is_secret }),
    )
    .await;
    Ok((StatusCode::CREATED, Json(mask_secret_file(row))))
}

async fn update_file(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<UpsertFileReq>,
) -> ApiResult<Json<ManagedFileRow>> {
    validate_rel_path(&req.rel_path)?;
    let sha = sha256_str(&req.content);
    let row: ManagedFileRow = sqlx::query_as(
        "UPDATE managed_files
         SET name = $2, rel_path = $3, kind = $4, content = $5, is_secret = $6, sha256 = $7, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(req.name.trim())
    .bind(req.rel_path.trim())
    .bind(&req.kind)
    .bind(&req.content)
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
        json!({ "name": row.name, "rel_path": row.rel_path }),
    )
    .await;
    Ok(Json(mask_secret_file(row)))
}

async fn delete_file(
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

fn normalize_and_validate_domains(domains: &[String]) -> Result<Vec<String>, ApiError> {
    let mut out = Vec::new();
    for raw in domains {
        let d = raw.trim().trim_end_matches('.').to_ascii_lowercase();
        if d.is_empty() {
            continue;
        }
        let body = d.strip_prefix("*.").unwrap_or(&d);
        let valid = body.contains('.')
            && !body.starts_with('.')
            && !body.ends_with('.')
            && !body.contains("..")
            && body.split('.').all(|label| {
                !label.is_empty()
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-')
            });
        if !valid {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                format!("invalid domain name: {raw:?}"),
            ));
        }
        if !out.contains(&d) {
            out.push(d);
        }
    }
    if out.is_empty() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "at least one valid domain is required".into(),
        ));
    }
    Ok(out)
}

async fn list_acme_providers(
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
    let token = state
        .cipher
        .decrypt(&provider.api_token_enc)
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;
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

    let token_enc = state
        .cipher
        .encrypt(token)
        .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;
    let hint = mask_token(token);
    let id = Uuid::new_v4();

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
            row.api_token_enc = state
                .cipher
                .encrypt(trimmed)
                .map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;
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
    let effective_status = if cert.status == "issuing" || cert.status == "error" || cert.status == "pending" {
        cert.status.as_str()
    } else {
        compute_cert_status(cert.not_after, cert.renew_before_days)
    };
    let node_states: Vec<Value> = links
        .iter()
        .map(|l| {
            let synced = cert.sha256.is_some() && l.last_pushed_sha256 == cert.sha256 && l.last_push_error.is_none();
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

async fn list_certificates(
    State(state): State<Arc<AppState>>,
    _user: AuthUser,
) -> ApiResult<Json<Value>> {
    let certs: Vec<CertificateRow> =
        sqlx::query_as("SELECT * FROM certificates ORDER BY created_at DESC")
            .fetch_all(&state.db)
            .await?;
    let providers: Vec<AcmeProviderRow> = sqlx::query_as("SELECT * FROM acme_providers")
        .fetch_all(&state.db)
        .await?;
    let links: Vec<NodeCertificateRow> = sqlx::query_as("SELECT * FROM node_certificates")
        .fetch_all(&state.db)
        .await?;

    let items: Vec<Value> = certs
        .iter()
        .map(|c| {
            let pname = c
                .provider_id
                .and_then(|pid| providers.iter().find(|p| p.id == pid))
                .map(|p| p.name.as_str());
            let cert_links: Vec<NodeCertificateRow> = links
                .iter()
                .filter(|l| l.cert_id == c.id)
                .cloned()
                .collect();
            serialize_cert_with_nodes(c, pname, &cert_links)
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

async fn create_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Json(req): Json<CreateCertificateReq>,
) -> ApiResult<Json<Value>> {
    let name = validate_cert_name(&req.name)?;
    let domains = normalize_and_validate_domains(&req.domains)?;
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
    let renew_days = req.renew_before_days.clamp(1, 60);
    let initial_status = if req.issue_now && req.provider_id.is_some() {
        "issuing"
    } else {
        "pending"
    };

    let id = Uuid::new_v4();
    let cert: CertificateRow = sqlx::query_as(
        "INSERT INTO certificates (id, name, domains, provider_id, environment, auto_renew, renew_before_days, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *",
    )
    .bind(id)
    .bind(&name)
    .bind(&domains)
    .bind(req.provider_id)
    .bind(env)
    .bind(req.auto_renew)
    .bind(renew_days)
    .bind(initial_status)
    .fetch_one(&state.db)
    .await?;

    for node_id in &req.node_ids {
        sqlx::query(
            "INSERT INTO node_certificates (node_id, cert_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(node_id)
        .bind(id)
        .execute(&state.db)
        .await?;
    }

    record_audit(
        &state,
        &user.username,
        "certificate.create",
        "certificate",
        &id.to_string(),
        json!({ "name": cert.name, "domains": cert.domains, "environment": cert.environment }),
    )
    .await;

    if req.issue_now && req.provider_id.is_some() {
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
    let mut cert: CertificateRow = sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    if let Some(name) = req.name {
        cert.name = validate_cert_name(&name)?;
    }
    if let Some(domains) = req.domains {
        cert.domains = normalize_and_validate_domains(&domains)?;
    }
    if let Some(provider_id) = req.provider_id {
        cert.provider_id = provider_id;
    }
    if let Some(env) = req.environment {
        if env != "production" && env != "staging" {
            return Err(ApiError(
                StatusCode::BAD_REQUEST,
                "environment must be 'production' or 'staging'".into(),
            ));
        }
        cert.environment = env;
    }
    if let Some(auto_renew) = req.auto_renew {
        cert.auto_renew = auto_renew;
    }
    if let Some(days) = req.renew_before_days {
        cert.renew_before_days = days.clamp(1, 60);
    }

    let updated: CertificateRow = sqlx::query_as(
        "UPDATE certificates
         SET name = $2, domains = $3, provider_id = $4, environment = $5,
             auto_renew = $6, renew_before_days = $7, updated_at = NOW()
         WHERE id = $1
         RETURNING *",
    )
    .bind(id)
    .bind(&cert.name)
    .bind(&cert.domains)
    .bind(cert.provider_id)
    .bind(&cert.environment)
    .bind(cert.auto_renew)
    .bind(cert.renew_before_days)
    .fetch_one(&state.db)
    .await?;

    if let Some(node_ids) = req.node_ids {
        // Remove detached nodes while preserving push metadata on still-attached nodes.
        sqlx::query(
            "DELETE FROM node_certificates WHERE cert_id = $1 AND NOT (node_id = ANY($2))",
        )
        .bind(id)
        .bind(&node_ids)
        .execute(&state.db)
        .await?;

        for nid in &node_ids {
            sqlx::query(
                "INSERT INTO node_certificates (node_id, cert_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(nid)
            .bind(id)
            .execute(&state.db)
            .await?;
        }
    }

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

async fn delete_certificate(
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

async fn issue_certificate(
    State(state): State<Arc<AppState>>,
    user: AuthUser,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let cert: CertificateRow = sqlx::query_as("SELECT * FROM certificates WHERE id = $1")
        .bind(id)
        .fetch_one(&state.db)
        .await?;

    if cert.provider_id.is_none() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "assign a Cloudflare DNS provider before issuing".into(),
        ));
    }
    if cert.status == "issuing" {
        return Ok(Json(json!({ "ok": true, "status": "issuing" })));
    }

    sqlx::query(
        "UPDATE certificates SET status = 'issuing', last_error = NULL, updated_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .execute(&state.db)
    .await?;

    record_audit(
        &state,
        &user.username,
        "certificate.issue",
        "certificate",
        &id.to_string(),
        json!({ "name": cert.name, "domains": cert.domains }),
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
         ORDER BY n.name ASC",
    )
    .bind(cert_id)
    .fetch_all(&state.db)
    .await?;

    let mut results = Vec::new();
    for node in nodes {
        match resolve_node_render(state, &node).await {
            Ok((format, rendered, sha256, _, files)) => {
                match execute_node_deploy(state, &node, actor, format, rendered, sha256, files)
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
