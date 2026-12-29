use std::{sync::Arc, time::Duration};

use anyhow::{Context, Result, bail};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::{Path, Query, State},
    http::{
        HeaderMap, HeaderName, HeaderValue, StatusCode,
        header::{ALLOW, AUTHORIZATION, CONTENT_TYPE, RETRY_AFTER, WWW_AUTHENTICATE},
    },
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use uuid::Uuid;

use crate::{
    AppState,
    api::{self, ApiError, ClientIp, MetricsQuery},
    auth::{API_TOKEN_PREFIX_TAG, ApiTokenPrincipal, AuthUser},
    config::McpStdioArgs,
    models::{
        CreateCertificateReq, CreateNodeGroupReq, CreateNodeReq, UpdateFileReq, UpdateNodeGroupReq,
        UpdateNodeReq, UpsertFileReq, UpsertGlobalVarReq, UpsertTemplateReq, ValidateTemplateReq,
    },
    template::sha256_str,
};

pub const MAX_MCP_BODY_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_MCP_BATCH_LEN: usize = 32;
pub const MCP_SESSION_HEADER: &str = "mcp-session-id";
pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
pub const DEFAULT_PROTOCOL_VERSION: &str = "2025-06-18";

const MCP_SERVER_INSTRUCTIONS: &str = "\
Raddy Panel MCP Server manages fleets of Raddy reverse-proxy & Layer 4 edge nodes via mTLS raddy-agent daemons.

Key operational rules:
1. Configuration formats: Nodes and shared profiles use either `caddyfile` (Raddyfile) or `json` (raddy.json).
2. Templating (4-layer cascade, lowest -> highest): `Global Variables` -> `Profile default_vars` -> `Node Group (vars + secret_vars)` -> `Node vars` -> Built-ins (`{{node.name}}`, `{{node.host}}`, `{{node.region}}`, `{{node.group}}`). Use double braces `{{var_name}}` for panel template variables and preserve Raddy's single-brace runtime placeholders (`{client_ip}`, `{request_id}`, `{port}`) verbatim.
3. TLS, Unix Socket Listeners & Layer 4 options in Raddyfile:
   - Minimal HTTP starter: `:80 { respond \"Hello world from Raddy!\" }`
   - Built-in local/internal PKI (Raddy v0.6+): `tls internal` (or `tls internal { on_demand }` for catchall/dynamic SNI).
   - Panel-managed Self-Signed or ACME DNS-01 certificates: attach the certificate to the node and reference `tls managed/certs/<cert-name>.crt managed/certs/<cert-name>.key` (wildcards `*.example.com` automatically deduplicate single-label subdomains while preserving apex `example.com`).
   - Unix domain socket HTTP/HTTPS site listeners (`v0.6.1+`): `unix//run/raddy/site.sock|0666` or `bind unix//run/raddy/site.sock|0660` inside `http://` / `https://` site blocks (with optional `proxy_protocol` for PROXY protocol v1/v2).
   - Layer 4 TCP, TLS, UDP & QUIC SNI (`v0.6.0+`): `tcp://`, `tls://`, `udp://:port` (`idle_timeout`, `max_sessions`), `quic://sni:443` (RFC 9000 Initial decryption & SNI passthrough, including multi-packet PQ ClientHello and HTTP/3 coexistence), and port ranges `:10000-10099` (`<= 1024` ports, 1:1 upstream port offset or `{port}`).
4. Safe change workflow:
   - Read `raddy://syntax/reference` before authoring unfamiliar Raddy directives.
   - Always call `validate_template` (which runs offline `raddy validate` on the panel) before `create_profile` or `update_profile`.
   - Call `get_node_diff` to inspect exact `+`/`-` line changes against the node's live on-disk config before calling `deploy_node` or `sync_drifted_nodes`.
   - Use `list_node_deployments` and `rollback_node_deployment` if you need to revert a node to a prior applied revision.
5. Security boundary: Secret managed files (`is_secret: true`), TLS private keys, Cloudflare API tokens, and `NODE_CERT` mTLS keys are write-only and never exposed over MCP.";

pub(crate) const RADDY_SYNTAX_REFERENCE_MD: &str = r#"# Raddy Configuration & Directive Reference (`Raddyfile` & `raddy.json`)

## 1. Minimal Starter Templates

### Raddyfile (`format: "caddyfile"`)
```caddyfile
:80 {
    respond "Hello world from Raddy!"
}
```

### JSON (`format: "json"`)
```json
{
  "sites": [
    {
      "hosts": ["*"],
      "tls": false,
      "responses": [
        {
          "body": "Hello world from Raddy!"
        }
      ]
    }
  ]
}
```

## 2. Panel Variables (`{{var}}`) vs Runtime Placeholders (`{placeholder}`)

- **Panel template variables** use double braces and are expanded by `raddy-panel` across a deterministic 4-layer cascade (`Global -> Profile -> Node Group -> Node -> Built-ins`) before validation/deployment:
  - Custom global, profile, node-group, or per-node variables: `{{domain}}`, `{{upstream}}`, `{{xhttp_path}}`, `{{cf_token}}` (including ChaCha20-Poly1305 encrypted write-only secrets)
  - Built-in node variables: `{{node.name}}`, `{{node.host}}`, `{{node.region}}`, `{{node.group}}`
- **Raddy runtime placeholders** use single braces and are evaluated per request/packet by `raddy`:
  - `{client_ip}`, `{request_id}`, `{host}`, `{path}`, `{scheme}`, `{port}`

## 3. TLS Modes (`tls internal`, Self-Signed, and ACME Managed Certificates)

### Built-in Local CA (`tls internal` — Raddy `v0.6.0-rc.14+`)
Mints leaf + intermediate certificates automatically from Raddy's persistent 2-tier ECDSA P-256 Local Authority (`<data_dir>/pki/local/root.crt`):
```caddyfile
internal.example.local, 10.0.0.5 {
    tls internal
    reverse_proxy 127.0.0.1:8080
}

# Catch-all / dynamic SNI on-demand local certificates:
https://* {
    tls internal {
        on_demand
    }
    respond "Internal HTTPS OK" 200
}
```
JSON equivalent: `"tls_internal": true` (and `"tls_on_demand": true` for dynamic SNI).

### Panel-Managed Certificates (Self-Signed or ACME DNS-01)
Create via `create_self_signed_certificate` (zero external providers, supports DNS, `*.wildcard`, `localhost`, IPv4, IPv6) or `create_acme_certificate`, attach to nodes, and reference config-relative `managed/certs/<name>.{crt,key}`:
```caddyfile
https://{{domain}} {
    tls managed/certs/edge-cert.crt managed/certs/edge-cert.key
    reverse_proxy {{upstream}}
}
```

## 4. Global Options, Profiles, HTTP/2 & Trusted Proxies

```caddyfile
{
    profile nginx-1.28-openssl-3
    h2_keepalive_interval off
    tcp_keepalive 300s 30s 4
    tls_alpn_mode nginx
    trusted_proxies_file managed/cloudflare-ips.txt
    client_ip_headers CF-Connecting-IP
    xhttp_resumption on
}
```

## 5. Reverse Proxy, Unix Socket Listeners & XHTTP / gRPC

```caddyfile
https://{{domain}} {
    tls managed/certs/edge-wildcard.crt managed/certs/edge-wildcard.key

    handle /healthz {
        respond "ok" 200
    }

    handle {{xhttp_path}}/* {
        reverse_proxy {{upstream}} {
            max_streams_per_conn 1
            header_up X-Real-IP {client_ip}
        }
    }

    handle {
        reverse_proxy https://{{decoy_host}} {
            tls_server_name {{decoy_host}}
        }
    }
}
```
Supported upstream schemes include `http://127.0.0.1:8080`, `https://origin.example.org`, `h2c://127.0.0.1:10443`, `unix///run/app.sock` (`unix:///run/app.sock`), and `h2c+unix///run/xray/xhttp.sock` (`h2c+unix:///run/xray/xhttp.sock`).

### Unix Domain Socket Site Listeners (HTTP & HTTPS — Raddy `v0.6.1+`)
Sites can bind directly to Unix domain sockets instead of TCP ports (eliminating loopback TCP overhead behind local frontends like Xray fallback or HAProxy), with optional `|<octal_mode>` (default `0660`) and `proxy_protocol` (PROXY protocol v1/v2):
```caddyfile
# Catch-all HTTP fallback listener on a Unix socket:
unix//run/raddy/fallback.sock|0666 {
    proxy_protocol
    respond "Fallback OK" 200
}

# Host-routed HTTP or HTTPS site bound to a Unix socket:
https://{{domain}} {
    bind unix//run/raddy/https-edge.sock|0660
    proxy_protocol
    tls managed/certs/edge-wildcard.crt managed/certs/edge-wildcard.key
    reverse_proxy 127.0.0.1:8080
}
```
JSON equivalent on `sites[]`: `"unix_listen": "/run/raddy/fallback.sock"`, `"unix_mode": "0666"`, `"proxy_protocol": true`.

## 6. Layer 4 TCP / TLS Routing & Native Layer 4 ACME (`tcp://`, `tls://`, `layer4`, `tls_terminate`)

```caddyfile
tcp://:443 {
    handle {
        remote_ip_file managed/ru-mobile-cidrs.txt
        proxy {{exit_addr}} {
            proxy_protocol v2
        }
    }
    proxy {{fallback_addr}}
}
```
Note: `bridge_probe { ... }` is an L4 `proxy` sub-directive for TCP/IP upstreams (never a global option and not supported on `unix:` upstreams).

### Layer 4 TLS Passthrough (`tls://` without `tls` directive)
Without a `tls` directive inside the block, `tls://` inspects ClientHello SNI and forwards raw encrypted TLS bytes end-to-end (e.g. Xray REALITY `xtls-rprx-vision` or mTLS backends):
```caddyfile
tls://reality.example.com:443 {
    proxy 127.0.0.1:10443
}
```

### Native Layer 4 `tls_terminate` ACME — HTTP-01, DNS-01 & Hot Auto-Renewal (Raddy `v0.6.0-rc.16+`)
Inside `tls://host:port` or `{ layer4 { :port { ... } } }` blocks, add `tls acme`, `tls <email@domain>`, `tls force_automate`, or `tls { dns cloudflare|hostup [token]; email <addr>; ca <url>; protocols tls1.2 tls1.3 }` (plus optional `tls_alpn`) to terminate TLS at Layer 4 with automatic ACME issuance and zero-drop hot certificate renewal (forwarding decrypted TCP bytes to VLESS/Trojan/TCP/Unix upstreams):
```caddyfile
# 1. Automatic ACME HTTP-01 at Layer 4 (auto-starts HTTP-01 listener on :80 even when no HTTP sites exist;
#    or uses global DNS-01 automatically if `cloudflare` / `hostup` / `acme_dns` is configured globally):
tls://{{vless_domain}}:443 {
    tls acme
    tls_alpn h2 http/1.1
    proxy 127.0.0.1:10001 {
        proxy_protocol v2
    }
}

# 2. Explicit Cloudflare or HostUp DNS-01 wildcard at Layer 4 (does NOT bind port 80 when `sites` is empty;
#    pass a secret Global/Group variable `{{cf_token}}` or inherit global `cloudflare { api_token ... }`):
tls://*.{{edge_domain}}:443 {
    tls {
        dns cloudflare {{cf_token}}
    }
    proxy 127.0.0.1:10002
}
```
Or inside the global options `{ ... }` block (which must appear first in a `Raddyfile`):
```caddyfile
{
    layer4 {
        :8443 {
            tls {
                dns hostup {{hostup_token}}
            }
            tls_alpn h2
            @vless {
                tls sni vless.example.com
            }
            route @vless {
                proxy 127.0.0.1:10003
            }
        }
    }
}
```
JSON equivalent: `"type": "tls_terminate"` with `"tls_acme": true` (alias `"acme": true`) and optional `"dns_provider": "cloudflare" | "hostup"` on the stream entry or on individual `"routes"` entries (requiring an explicit domain SNI; `*.example.com` wildcards require DNS-01). ACME `tls_terminate`, `tls internal`, static PEM `tls <cert> <key>`, `tls://` passthrough, and `https://` sites can all coexist on port `:443`.

### Layer 4 TLS Termination with `tls internal` or Panel-Managed Certificates
```caddyfile
tls://edge.internal:8443 {
    tls internal
    proxy 127.0.0.1:9000
}
```

## 7. Layer 4 UDP, QUIC SNI Passthrough & Port Ranges (`udp://`, `quic://`, `:start-end`, `{port}` — Raddy `v0.6.0+`)

### Raw UDP Datagram Proxy (`udp://`)
```caddyfile
udp://:51820 {
    idle_timeout 120s
    max_sessions 4096
    proxy 10.0.0.2:51820
}
```

### QUIC SNI Inspection & Passthrough (`quic://`)
Decrypts RFC 9000 QUIC v1 / RFC 9369 QUIC v2 Client Initial packets (including multi-packet post-quantum ML-KEM ClientHello CRYPTO frames and reordered early `0-RTT` packets), routes by SNI without terminating QUIC, and can coexist on `:443/udp` alongside `https://` HTTP/3 sites or a `udp://:443` fallback:
```caddyfile
quic://hysteria.{{domain}}:443 {
    idle_timeout 60s
    max_sessions 8192
    proxy 127.0.0.1:18443
}

quic://tuic.{{domain}}:443 {
    idle_timeout 60s
    max_sessions 8192
    proxy 127.0.0.1:18444
}
```

### Listener & Upstream Port Ranges (`<= 1024` ports per range)
Supported across `tcp://`, `tls://`, `udp://`, `quic://`, and `{ layer4 { ... } }`. Map ports 1:1 onto an upstream port range or inject `{port}` explicitly:
```caddyfile
udp://:20000-20099 {
    idle_timeout 90s
    proxy 127.0.0.1:30000-30099
}

tcp://:21000-21049 {
    proxy 10.10.0.5:{port}
}
```

### Wildcard ACME DNS-01 SAN Deduplication
When a wildcard domain (`*.example.com`) and single-label subdomains (`a.example.com`, `b.example.com`) appear together in an ACME DNS-01 certificate or site block, redundant single-label subdomains are automatically pruned from the ACME order while apex (`example.com`) and multi-level subdomains (`a.b.example.com`) are preserved.
"#;

// ---------------------------------------------------------------------------
// Bearer Token Authentication & Session Header Helpers
// ---------------------------------------------------------------------------

fn unauthorized_response(msg: &str) -> Response {
    let mut resp = (StatusCode::UNAUTHORIZED, Json(json!({ "error": msg }))).into_response();
    resp.headers_mut().insert(
        WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"raddy-panel-mcp\""),
    );
    resp
}

fn rate_limited_response(retry_after: u64) -> Response {
    let mut resp = (
        StatusCode::TOO_MANY_REQUESTS,
        Json(json!({
            "error": "too many failed API token authentication attempts; try again shortly",
            "retry_after_secs": retry_after,
        })),
    )
        .into_response();
    if let Ok(val) = HeaderValue::from_str(&retry_after.to_string()) {
        resp.headers_mut().insert(RETRY_AFTER, val);
    }
    resp
}

async fn authenticate_mcp_request(
    state: &AppState,
    client_ip: std::net::IpAddr,
    headers: &HeaderMap,
) -> std::result::Result<ApiTokenPrincipal, Response> {
    let Some(raw_hdr) = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) else {
        return Err(unauthorized_response(
            "missing Authorization: Bearer rpk_... header",
        ));
    };
    let trimmed = raw_hdr.trim();
    let Some(raw_token) = trimmed
        .get(..7)
        .filter(|p| p.eq_ignore_ascii_case("bearer "))
        .and_then(|_| trimmed.get(7..))
        .map(str::trim)
    else {
        return Err(unauthorized_response(
            "Authorization header must use Bearer rpk_... scheme",
        ));
    };

    if let Err(retry_after) = state.login_limiter.reserve(client_ip, "__mcp_bearer__") {
        return Err(rate_limited_response(retry_after));
    }

    if !raw_token.starts_with(API_TOKEN_PREFIX_TAG)
        || raw_token.len() < 20
        || raw_token.len() > 256
        || raw_token.chars().any(char::is_whitespace)
    {
        return Err(unauthorized_response("invalid API token format"));
    }

    let token_sha = sha256_str(raw_token);
    type TokenLookupRow = (Uuid, String, String, String, Option<DateTime<Utc>>);
    let row: Option<TokenLookupRow> = match sqlx::query_as(
        "SELECT id, name, token_prefix, scope, expires_at
         FROM api_tokens
         WHERE token_sha256 = $1",
    )
    .bind(&token_sha)
    .fetch_optional(&state.db)
    .await
    {
        Ok(r) => r,
        Err(err) => {
            state
                .login_limiter
                .release_on_success(client_ip, "__mcp_bearer__");
            tracing::error!(error = %err, "database error verifying MCP API token");
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "internal database error" })),
            )
                .into_response());
        }
    };

    let Some((id, name, token_prefix, scope, expires_at)) = row else {
        return Err(unauthorized_response("invalid or revoked API token"));
    };

    if expires_at.is_some_and(|exp| exp <= Utc::now()) {
        return Err(unauthorized_response("API token has expired"));
    }

    // Valid token: refund tentative failure slot and record last_used_at.
    state
        .login_limiter
        .release_on_success(client_ip, "__mcp_bearer__");

    let _ = sqlx::query(
        "UPDATE api_tokens
         SET last_used_at = NOW()
         WHERE id = $1
           AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL '60 seconds')",
    )
    .bind(id)
    .execute(&state.db)
    .await;

    Ok(ApiTokenPrincipal {
        id,
        name,
        token_prefix,
        scope,
    })
}

fn sanitize_session_id(headers: &HeaderMap) -> Option<String> {
    let val = headers.get(MCP_SESSION_HEADER)?.to_str().ok()?.trim();
    if val.is_empty() || val.len() > 128 {
        return None;
    }
    if val
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        Some(val.to_owned())
    } else {
        None
    }
}

fn attach_session_header(resp: &mut Response, session_id: Option<&str>) {
    if let Some(sid) = session_id
        && let Ok(val) = HeaderValue::from_str(sid)
    {
        resp.headers_mut()
            .insert(HeaderName::from_static(MCP_SESSION_HEADER), val);
    }
}

// ---------------------------------------------------------------------------
// Streamable HTTP Transport Handlers (`POST`, `GET`, `DELETE` `/api/v1/mcp`)
// ---------------------------------------------------------------------------

pub(crate) async fn handle_mcp_get(
    State(state): State<Arc<AppState>>,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = authenticate_mcp_request(&state, client_ip, &headers).await {
        return resp;
    }
    let mut resp = (
        StatusCode::METHOD_NOT_ALLOWED,
        Json(json!({
            "error": "server-initiated SSE stream is not enabled on this endpoint; send JSON-RPC 2.0 requests via POST"
        })),
    )
        .into_response();
    resp.headers_mut()
        .insert(ALLOW, HeaderValue::from_static("POST, DELETE"));
    resp
}

pub(crate) async fn handle_mcp_delete(
    State(state): State<Arc<AppState>>,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = authenticate_mcp_request(&state, client_ip, &headers).await {
        return resp;
    }
    StatusCode::NO_CONTENT.into_response()
}

pub(crate) async fn handle_mcp_post(
    State(state): State<Arc<AppState>>,
    ClientIp(client_ip): ClientIp,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let principal = match authenticate_mcp_request(&state, client_ip, &headers).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let bytes = match to_bytes(body, MAX_MCP_BODY_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(jsonrpc_error(
                    Value::Null,
                    -32600,
                    format!("MCP request body exceeds maximum size of {MAX_MCP_BODY_BYTES} bytes"),
                )),
            )
                .into_response();
        }
    };

    let parsed: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(jsonrpc_error(
                    Value::Null,
                    -32700,
                    format!("Parse error: {err}"),
                )),
            )
                .into_response();
        }
    };

    let incoming_session = sanitize_session_id(&headers);
    let mut response_session = incoming_session.clone();

    match parsed {
        Value::Object(obj) => {
            if is_initialize_request(&obj) && response_session.is_none() {
                response_session = Some(Uuid::new_v4().to_string());
            }
            match process_single_message(&state, &principal, obj).await {
                None => {
                    let mut resp = StatusCode::ACCEPTED.into_response();
                    attach_session_header(&mut resp, response_session.as_deref());
                    resp
                }
                Some(reply) => {
                    let mut resp = (StatusCode::OK, Json(reply)).into_response();
                    resp.headers_mut()
                        .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                    attach_session_header(&mut resp, response_session.as_deref());
                    resp
                }
            }
        }
        Value::Array(items) => {
            if items.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(jsonrpc_error(
                        Value::Null,
                        -32600,
                        "Invalid Request: JSON-RPC batch array cannot be empty",
                    )),
                )
                    .into_response();
            }
            if items.len() > MAX_MCP_BATCH_LEN {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(jsonrpc_error(
                        Value::Null,
                        -32600,
                        format!(
                            "Invalid Request: JSON-RPC batch length ({}) exceeds maximum of {MAX_MCP_BATCH_LEN}",
                            items.len()
                        ),
                    )),
                )
                    .into_response();
            }

            let mut replies = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Value::Object(obj) => {
                        if is_initialize_request(&obj) && response_session.is_none() {
                            response_session = Some(Uuid::new_v4().to_string());
                        }
                        if let Some(reply) = process_single_message(&state, &principal, obj).await {
                            replies.push(reply);
                        }
                    }
                    _ => {
                        replies.push(jsonrpc_error(
                            Value::Null,
                            -32600,
                            "Invalid Request: batch element must be a JSON object",
                        ));
                    }
                }
            }

            if replies.is_empty() {
                let mut resp = StatusCode::ACCEPTED.into_response();
                attach_session_header(&mut resp, response_session.as_deref());
                resp
            } else {
                let mut resp = (StatusCode::OK, Json(Value::Array(replies))).into_response();
                resp.headers_mut()
                    .insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                attach_session_header(&mut resp, response_session.as_deref());
                resp
            }
        }
        _ => (
            StatusCode::BAD_REQUEST,
            Json(jsonrpc_error(
                Value::Null,
                -32600,
                "Invalid Request: payload must be a JSON-RPC object or batch array",
            )),
        )
            .into_response(),
    }
}

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 Message Dispatcher
// ---------------------------------------------------------------------------

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn is_initialize_request(obj: &Map<String, Value>) -> bool {
    obj.get("method").and_then(Value::as_str) == Some("initialize") && obj.contains_key("id")
}

async fn process_single_message(
    state: &Arc<AppState>,
    principal: &ApiTokenPrincipal,
    obj: Map<String, Value>,
) -> Option<Value> {
    let has_id = obj.contains_key("id");
    let id = obj.get("id").cloned().unwrap_or(Value::Null);

    let jsonrpc_ver = obj.get("jsonrpc").and_then(Value::as_str);
    if jsonrpc_ver != Some("2.0") {
        return Some(jsonrpc_error(
            id,
            -32600,
            "Invalid Request: jsonrpc version must be '2.0'",
        ));
    }

    // Client-sent JSON-RPC responses (e.g. sampling/ping replies without `method`) produce no reply.
    let Some(method_val) = obj.get("method") else {
        if has_id && (obj.contains_key("result") || obj.contains_key("error")) {
            return None;
        }
        return Some(jsonrpc_error(
            id,
            -32600,
            "Invalid Request: missing 'method' string",
        ));
    };

    let Some(method) = method_val.as_str() else {
        return if has_id {
            Some(jsonrpc_error(
                id,
                -32600,
                "Invalid Request: 'method' must be a string",
            ))
        } else {
            None
        };
    };

    // JSON-RPC 2.0 notifications omit `id` and MUST NOT produce a JSON-RPC response object.
    if !has_id {
        return None;
    }

    // In JSON-RPC 2.0 / MCP, request IDs must be string or number (not null on normal calls, though we echo id on errors).
    let params = obj
        .get("params")
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));

    let outcome = match method {
        "initialize" => handle_initialize(&params),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_definitions() })),
        "tools/call" => handle_tools_call(state, principal, &params).await,
        "resources/list" => handle_resources_list(state).await,
        "resources/templates/list" => Ok(handle_resource_templates_list()),
        "resources/read" => handle_resources_read(state, principal, &params).await,
        "prompts/list" => Ok(handle_prompts_list()),
        "prompts/get" => handle_prompts_get(&params),
        "logging/setLevel" => Ok(json!({})),
        _ => Err((-32601, format!("Method not found: {method}"))),
    };

    match outcome {
        Ok(result) => Some(jsonrpc_ok(id, result)),
        Err((code, msg)) => Some(jsonrpc_error(id, code, msg)),
    }
}

fn handle_initialize(params: &Value) -> std::result::Result<Value, (i64, String)> {
    let requested = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_PROTOCOL_VERSION);
    let negotiated = SUPPORTED_PROTOCOL_VERSIONS
        .iter()
        .copied()
        .find(|v| *v == requested)
        .unwrap_or(DEFAULT_PROTOCOL_VERSION);

    Ok(json!({
        "protocolVersion": negotiated,
        "capabilities": {
            "tools": {
                "listChanged": false
            },
            "resources": {
                "subscribe": false,
                "listChanged": false
            },
            "prompts": {
                "listChanged": false
            }
        },
        "serverInfo": {
            "name": "raddy-panel",
            "version": env!("CARGO_PKG_VERSION")
        },
        "instructions": MCP_SERVER_INSTRUCTIONS
    }))
}

// ---------------------------------------------------------------------------
// MCP Resources & Prompts
// ---------------------------------------------------------------------------

async fn handle_resources_list(state: &Arc<AppState>) -> std::result::Result<Value, (i64, String)> {
    let mut resources = vec![
        json!({
            "uri": "raddy://fleet/summary",
            "name": "Raddy Fleet Summary",
            "description": "Live fleet health, drift status, nodes overview, profiles, certificates, and PKI status.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "raddy://syntax/reference",
            "name": "Raddyfile & raddy.json Syntax Reference",
            "description": "Built-in guide to Raddyfile and JSON configuration syntax, tls internal, managed TLS certificates, Layer 4 routing, and {{var}} templating.",
            "mimeType": "text/markdown"
        }),
    ];

    if let Ok(nodes) = sqlx::query_as::<_, (Uuid, String, String, String)>(
        "SELECT id, name, host, status FROM nodes ORDER BY sort_order ASC, name ASC",
    )
    .fetch_all(&state.db)
    .await
    {
        for (id, name, host, status) in nodes {
            resources.push(json!({
                "uri": format!("raddy://nodes/{id}"),
                "name": format!("Node: {name}"),
                "description": format!("Node {name} ({host}) — status: {status}"),
                "mimeType": "application/json"
            }));
        }
    }

    if let Ok(profiles) = sqlx::query_as::<_, (Uuid, String, String)>(
        "SELECT id, name, format FROM templates ORDER BY sort_order ASC, name ASC",
    )
    .fetch_all(&state.db)
    .await
    {
        for (id, name, format) in profiles {
            resources.push(json!({
                "uri": format!("raddy://profiles/{id}"),
                "name": format!("Profile: {name}"),
                "description": format!("Shared {format} configuration profile '{name}'"),
                "mimeType": "application/json"
            }));
        }
    }

    Ok(json!({ "resources": resources }))
}

fn handle_resource_templates_list() -> Value {
    json!({
        "resourceTemplates": [
            {
                "uriTemplate": "raddy://nodes/{node_id}",
                "name": "Node Detail & Drift Status",
                "description": "Inspect a specific Raddy node's configuration, variables, attached files/certificates, and telemetry by UUID.",
                "mimeType": "application/json"
            },
            {
                "uriTemplate": "raddy://profiles/{profile_id}",
                "name": "Configuration Profile",
                "description": "Read a shared Raddyfile or raddy.json configuration profile and its default_vars by UUID.",
                "mimeType": "application/json"
            }
        ]
    })
}

async fn handle_resources_read(
    state: &Arc<AppState>,
    principal: &ApiTokenPrincipal,
    params: &Value,
) -> std::result::Result<Value, (i64, String)> {
    let Some(uri) = params.get("uri").and_then(Value::as_str) else {
        return Err((-32602, "Invalid params: 'uri' string is required".into()));
    };
    let actor = mcp_actor_user(principal);

    match uri {
        "raddy://syntax/reference" => Ok(json!({
            "contents": [
                {
                    "uri": uri,
                    "mimeType": "text/markdown",
                    "text": RADDY_SYNTAX_REFERENCE_MD
                }
            ]
        })),
        "raddy://fleet/summary" => {
            let dash = api::dashboard(State(state.clone()), actor.clone())
                .await
                .map_err(api_err_to_rpc)?;
            let nodes = api::list_nodes(State(state.clone()), actor.clone())
                .await
                .map_err(api_err_to_rpc)?;
            let pki = api::pki_status(State(state.clone()), actor)
                .await
                .map_err(api_err_to_rpc)?;
            let payload = json!({
                "dashboard": dash.0,
                "nodes": nodes.0,
                "pki": pki.0,
            });
            let text = serde_json::to_string_pretty(&payload).unwrap_or_default();
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": text
                    }
                ]
            }))
        }
        _ if uri.starts_with("raddy://nodes/") => {
            let raw_id = uri.trim_start_matches("raddy://nodes/");
            let node_id = Uuid::parse_str(raw_id)
                .map_err(|_| (-32602, format!("Invalid node UUID in URI: {uri}")))?;
            let node = api::get_node(State(state.clone()), actor, Path(node_id))
                .await
                .map_err(|e| match e.0 {
                    StatusCode::NOT_FOUND => (-32002, format!("Resource not found: {uri}")),
                    _ => api_err_to_rpc(e),
                })?;
            let text = serde_json::to_string_pretty(&node.0).unwrap_or_default();
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": text
                    }
                ]
            }))
        }
        _ if uri.starts_with("raddy://profiles/") => {
            let raw_id = uri.trim_start_matches("raddy://profiles/");
            let profile_id = Uuid::parse_str(raw_id)
                .map_err(|_| (-32602, format!("Invalid profile UUID in URI: {uri}")))?;
            let tpl = api::get_template(State(state.clone()), actor, Path(profile_id))
                .await
                .map_err(|e| match e.0 {
                    StatusCode::NOT_FOUND => (-32002, format!("Resource not found: {uri}")),
                    _ => api_err_to_rpc(e),
                })?;
            let text = serde_json::to_string_pretty(&tpl.0).unwrap_or_default();
            Ok(json!({
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": text
                    }
                ]
            }))
        }
        _ => Err((-32002, format!("Resource not found: {uri}"))),
    }
}

fn handle_prompts_list() -> Value {
    json!({
        "prompts": [
            {
                "name": "diagnose-fleet",
                "description": "Inspect Raddy fleet health, identify offline/degraded/drifted nodes, review config diffs & telemetry, and recommend safe remediation.",
                "arguments": [
                    {
                        "name": "node_id",
                        "description": "Optional node UUID to focus diagnosis on a specific edge node.",
                        "required": false
                    }
                ]
            },
            {
                "name": "author-and-deploy-profile",
                "description": "Author a validated Raddyfile or raddy.json configuration profile (with tls internal or managed certs), preview node diffs, and deploy safely.",
                "arguments": [
                    {
                        "name": "goal",
                        "description": "What the reverse proxy or Layer 4 profile should accomplish.",
                        "required": true
                    },
                    {
                        "name": "format",
                        "description": "Configuration format: 'caddyfile' (default) or 'json'.",
                        "required": false
                    },
                    {
                        "name": "target_node_id",
                        "description": "Optional target node UUID to attach, diff, and deploy.",
                        "required": false
                    }
                ]
            }
        ]
    })
}

fn handle_prompts_get(params: &Value) -> std::result::Result<Value, (i64, String)> {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return Err((-32602, "Invalid params: 'name' string is required".into()));
    };
    let args = params.get("arguments");

    match name {
        "diagnose-fleet" => {
            let focus = args
                .and_then(|a| a.get("node_id"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(|id| format!("Focus especially on node `{id}`."))
                .unwrap_or_else(|| "Inspect all nodes in the fleet.".to_owned());
            Ok(json!({
                "description": "Diagnose Raddy fleet health, telemetry, and configuration drift",
                "messages": [
                    {
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Please diagnose the Raddy fleet using the Raddy Panel MCP tools. {focus}\n\
                                 1. Call `dashboard_summary` and `list_nodes` (plus `pki_status` and `list_certificates`).\n\
                                 2. For any `offline`, `degraded`, or `drifted` nodes, call `get_node`, `get_node_diff`, `get_node_metrics`, and `list_node_deployments`.\n\
                                 3. Summarize root causes (e.g. disk drift, pending config/files changes, expiring certs, or agent/raddy health) and propose exact next steps before making mutations."
                            )
                        }
                    }
                ]
            }))
        }
        "author-and-deploy-profile" => {
            let Some(goal) = args
                .and_then(|a| a.get("goal"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            else {
                return Err((
                    -32602,
                    "Invalid params: prompt 'author-and-deploy-profile' requires 'goal' argument"
                        .into(),
                ));
            };
            let format = args
                .and_then(|a| a.get("format"))
                .and_then(Value::as_str)
                .unwrap_or("caddyfile");
            let target_step = args
                .and_then(|a| a.get("target_node_id"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(|nid| {
                    format!(
                        "4. Attach the profile to node `{nid}` via `update_node`, inspect `get_node_diff`, and deploy via `deploy_node`."
                    )
                })
                .unwrap_or_else(|| {
                    "4. List available nodes with `list_nodes` and ask which node(s) should receive the profile before calling `update_node`, `get_node_diff`, and `deploy_node`.".to_owned()
                });

            Ok(json!({
                "description": "Author, validate, diff, and deploy a Raddy configuration profile",
                "messages": [
                    {
                        "role": "user",
                        "content": {
                            "type": "text",
                            "text": format!(
                                "Goal: {goal}\nPreferred format: `{format}`\n\n\
                                 Follow this safe workflow:\n\
                                 1. Read `raddy://syntax/reference` (and `list_files` / `list_certificates` if referencing `managed/...` assets).\n\
                                 2. Draft the `{format}` configuration using `{{{{var}}}}` for node-specific parameters while keeping single-brace Raddy runtime placeholders like `{{client_ip}}` and `{{port}}` intact, then verify syntax with `validate_template`.\n\
                                 3. Once `validate_template` returns `ok: true`, save the profile with `create_profile` (or `update_profile`).\n\
                                 {target_step}"
                            )
                        }
                    }
                ]
            }))
        }
        _ => Err((-32602, format!("Unknown prompt: {name}"))),
    }
}

// ---------------------------------------------------------------------------
// MCP Tool Schemas & Scope Classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolScope {
    Read,
    Admin,
}

pub(crate) fn classify_tool(name: &str) -> Option<ToolScope> {
    match name {
        // 20 Read-only tools (permitted for both `read` and `admin` tokens)
        "dashboard_summary"
        | "get_stats_overview"
        | "get_node_stats"
        | "get_site_stats"
        | "list_nodes"
        | "get_node"
        | "get_node_metrics"
        | "get_node_live_config"
        | "get_node_diff"
        | "get_node_effective_vars"
        | "list_node_deployments"
        | "list_profiles"
        | "get_profile"
        | "validate_template"
        | "list_files"
        | "list_certificates"
        | "list_acme_providers"
        | "list_global_vars"
        | "list_node_groups"
        | "pki_status" => Some(ToolScope::Read),

        // 23 Admin-only tools (strictly require `admin` token scope)
        "poll_node"
        | "create_node"
        | "update_node"
        | "delete_node"
        | "create_profile"
        | "update_profile"
        | "delete_profile"
        | "upsert_file"
        | "delete_file"
        | "create_self_signed_certificate"
        | "create_acme_certificate"
        | "renew_certificate"
        | "delete_certificate"
        | "deploy_node"
        | "sync_drifted_nodes"
        | "reload_node"
        | "rollback_node_deployment"
        | "set_global_var"
        | "delete_global_var"
        | "create_node_group"
        | "update_node_group"
        | "delete_node_group"
        | "deploy_node_group" => Some(ToolScope::Admin),

        _ => None,
    }
}

fn tool_def(
    name: &str,
    title: &str,
    description: &str,
    read_only: bool,
    destructive: bool,
    idempotent: bool,
    schema: Value,
) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": schema,
        "annotations": {
            "title": title,
            "readOnlyHint": read_only,
            "destructiveHint": destructive,
            "idempotentHint": idempotent,
            "openWorldHint": false
        }
    })
}

fn empty_object_schema() -> Value {
    json!({
        "type": "object",
        "properties": {},
        "additionalProperties": false
    })
}

pub(crate) fn tool_definitions() -> Vec<Value> {
    vec![
        // --- READ + ADMIN TOOLS ---
        tool_def(
            "dashboard_summary",
            "Fleet Dashboard Summary",
            "Returns fleet-wide node counts (online, degraded, offline, drifted), aggregate active streams/traffic rates, expiring node certificates, and recent audit log entries.",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "list_nodes",
            "List Nodes",
            "Lists managed Raddy edge nodes with live health status, versions, latest telemetry snapshot, and 3-dimension drift indicators (disk, config, files).",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["online", "degraded", "offline", "unknown"],
                        "description": "Optional filter by node health status."
                    },
                    "region": {
                        "type": "string",
                        "description": "Optional case-insensitive filter by region code (e.g. 'DE', 'NL')."
                    },
                    "group_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional filter by Node Group UUID."
                    },
                    "drifted_only": {
                        "type": "boolean",
                        "description": "When true, return only nodes that currently have configuration or file drift."
                    }
                },
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_node",
            "Get Node Details",
            "Returns full configuration, variables, attached file_ids, attached cert_ids, telemetry, and drift status for a single node.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_node_metrics",
            "Get Node Metrics History",
            "Fetches historical host CPU/memory and Raddy connection/stream telemetry time-series points for a node.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." },
                    "minutes": {
                        "type": "integer",
                        "minimum": 5,
                        "maximum": 20160,
                        "default": 60,
                        "description": "Lookback window in minutes (default 60, max 14 days)."
                    }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_node_live_config",
            "Get Node Live On-Disk Config",
            "Fetches the active configuration file currently on disk from the node agent over mTLS.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_node_diff",
            "Preview Node Config Diff",
            "Computes a line-by-line unified diff comparing the node's live on-disk config (or last applied revision) against its desired rendered config and attached file bundle.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "list_node_deployments",
            "List Node Deployment Revisions",
            "Lists up to 50 historical configuration deployment revisions for a node (newest first), including status, SHA-256, author, and rendered content.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "list_profiles",
            "List Config Profiles",
            "Lists all shared Raddyfile and raddy.json configuration profiles and their default_vars.",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "get_profile",
            "Get Config Profile",
            "Fetches a single shared Raddyfile or raddy.json configuration profile by UUID.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "profile_id": { "type": "string", "format": "uuid", "description": "UUID of the profile." }
                },
                "required": ["profile_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "validate_template",
            "Validate Raddyfile or JSON Template",
            "Validates a Raddyfile or raddy.json draft offline on the panel using `raddy validate` with SAN-preserving ephemeral dummy TLS certificates (never decrypts stored private keys).",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "format": {
                        "type": "string",
                        "enum": ["caddyfile", "json"],
                        "default": "caddyfile",
                        "description": "Configuration format ('caddyfile' or 'json')."
                    },
                    "body": {
                        "type": "string",
                        "description": "Raddyfile or raddy.json template body to validate."
                    },
                    "default_vars": {
                        "type": "object",
                        "description": "Optional key/value map of {{var}} defaults used when rendering for validation."
                    },
                    "group_id": {
                        "type": ["string", "null"],
                        "description": "Optional Node Group UUID whose group variables and {{node.group}} should be included during validation preview."
                    }
                },
                "required": ["body"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_node_effective_vars",
            "Get Node Effective Variables",
            "Inspects the resolved 4-layer variable cascade (Global -> Profile -> Node Group -> Node -> Built-ins) for a node, including winning source, overridden layers, masked secret indicators, and unresolved placeholders.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_stats_overview",
            "Get Fleet Statistics Overview",
            "Returns fleet-wide or filtered time-series analytics across any preset (5m..90d), arbitrary Nm/Nh/Nd duration (clamped to 1m..90d), or explicit ISO-8601 UTC from/to window: HTTP RPS & status classes (2xx/3xx/4xx/5xx), HTTP + Layer-4 bandwidth, average & p50/p95/p99 latency, upstream pool & static cache hit rates, WAF/rate-limit security blocks, per-group & per-node leaderboards, per-site rankings, and L4 stream/backend health.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "range": {
                        "type": "string",
                        "description": "Relative time window preset ('5m','15m','30m','1h','3h','6h','12h','24h','2d','7d','14d','30d','90d') or arbitrary Nm/Nh/Nd duration (1m..90d, default: '1h')."
                    },
                    "from": {
                        "type": "string",
                        "format": "date-time",
                        "description": "Optional ISO-8601 UTC window start (takes precedence over 'range'; span must be <= 90d)."
                    },
                    "to": {
                        "type": "string",
                        "format": "date-time",
                        "description": "Optional ISO-8601 UTC window end (defaults to now when 'from' is set)."
                    },
                    "group_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional Node Group UUID filter."
                    },
                    "node_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional Node UUID filter."
                    },
                    "site": {
                        "type": "string",
                        "description": "Optional HTTP/HTTPS site host filter."
                    }
                },
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_node_stats",
            "Get Per-Node & Group Statistics",
            "Returns per-node and per-group performance & traffic leaderboards (CPU, RAM, disk, host NIC, HTTP requests/RPS/5xx %, HTTP + L4 bytes, active connections) and time-series buckets over 5m..90d or custom ISO-8601 from/to windows.",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "range": {
                        "type": "string",
                        "description": "Relative time window preset ('5m'..'90d') or arbitrary Nm/Nh/Nd duration (1m..90d, default: '1h')."
                    },
                    "from": {
                        "type": "string",
                        "format": "date-time",
                        "description": "Optional ISO-8601 UTC window start (takes precedence over 'range')."
                    },
                    "to": {
                        "type": "string",
                        "format": "date-time",
                        "description": "Optional ISO-8601 UTC window end (defaults to now when 'from' is set)."
                    },
                    "group_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional Node Group UUID filter."
                    },
                    "node_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional Node UUID filter."
                    }
                },
                "additionalProperties": false
            }),
        ),
        tool_def(
            "get_site_stats",
            "Get Per-Site HTTP/HTTPS Statistics",
            "Returns per-site HTTP/HTTPS analytics aggregated across matching nodes over 5m..90d or custom ISO-8601 from/to windows (TLS & cert expiry, requests by status class, live RPS, traffic in/out & share %, avg/p50/p95/p99 latency, WAF/rate-limit hits, per-node traffic split, and site drilldown time-series when 'site' is provided).",
            true,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "range": {
                        "type": "string",
                        "description": "Relative time window preset ('5m'..'90d') or arbitrary Nm/Nh/Nd duration (1m..90d, default: '1h')."
                    },
                    "from": {
                        "type": "string",
                        "format": "date-time",
                        "description": "Optional ISO-8601 UTC window start (takes precedence over 'range')."
                    },
                    "to": {
                        "type": "string",
                        "format": "date-time",
                        "description": "Optional ISO-8601 UTC window end (defaults to now when 'from' is set)."
                    },
                    "site": {
                        "type": "string",
                        "description": "Optional site label (e.g. 'example.com' or ':80') to drill down into that site's time-series and per-node split."
                    },
                    "group_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional Node Group UUID filter."
                    },
                    "node_id": {
                        "type": "string",
                        "format": "uuid",
                        "description": "Optional Node UUID filter."
                    }
                },
                "additionalProperties": false
            }),
        ),
        tool_def(
            "list_global_vars",
            "List Global Variables",
            "Lists cluster-wide global template variables (lowest cascade layer). Secret variable values (`is_secret: true`) are strictly masked.",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "list_node_groups",
            "List Node Groups",
            "Lists node groups with color, member node_count, drifted_count, plaintext vars, and secret_var_keys (secret values are never exposed).",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "list_files",
            "List Managed Files",
            "Lists shared managed files (`managed/<rel_path>`). Secret (`is_secret: true`) file contents are strictly masked.",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "list_certificates",
            "List Managed TLS Certificates",
            "Lists managed Self-Signed and ACME DNS-01 TLS certificates with domains/SANs, validity dates, status, and per-node sync state (private keys are never exposed).",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "list_acme_providers",
            "List ACME DNS Providers",
            "Lists configured ACME DNS-01 providers with masked token hints and certificate counts (raw API tokens are never exposed).",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "pki_status",
            "Get Panel mTLS PKI Status",
            "Returns SHA-256 fingerprints and remaining validity lifetimes of the Panel Root CA and mTLS client certificate.",
            true,
            false,
            true,
            empty_object_schema(),
        ),
        // --- ADMIN-ONLY TOOLS ---
        tool_def(
            "poll_node",
            "Poll Node Immediately",
            "Requires 'admin' scope. Triggers an immediate mTLS health and telemetry poll against a node agent and returns updated node state.",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "create_node",
            "Create Node",
            "Requires 'admin' scope. Registers a new node and stores an encrypted address-independent NODE_CERT in the panel (retrieve NODE_CERT / compose.yaml from the node's Setup tab in the Panel Web UI).",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Safe node identifier (e.g. 'de-edge-1')." },
                    "host": { "type": "string", "description": "IPv4, IPv6, or DNS address of the node agent." },
                    "agent_port": { "type": "integer", "minimum": 1, "maximum": 65535, "default": 8481 },
                    "region": { "type": "string", "description": "Optional ISO country/region code (e.g. 'DE', 'NL')." },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "group_id": { "type": ["string", "null"], "description": "Optional Node Group UUID to assign." },
                    "template_id": { "type": ["string", "null"], "description": "Optional profile UUID to assign." },
                    "format": { "type": "string", "enum": ["caddyfile", "json"], "default": "caddyfile" },
                    "override_body": { "type": ["string", "null"], "description": "Optional custom inline config when template_id is null." },
                    "vars": { "type": "object", "description": "Per-node {{var}} overrides." },
                    "file_ids": { "type": "array", "items": { "type": "string", "format": "uuid" } }
                },
                "required": ["name", "host"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "update_node",
            "Update Node",
            "Requires 'admin' scope. Updates node address, name, port, region, assigned profile, variables, or attached files/certificates without invalidating NODE_CERT.",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." },
                    "name": { "type": "string" },
                    "host": { "type": "string" },
                    "agent_port": { "type": "integer", "minimum": 1, "maximum": 65535 },
                    "region": { "type": "string" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "enabled": { "type": "boolean" },
                    "group_id": { "type": ["string", "null"], "description": "Node Group UUID, or null to ungroup." },
                    "template_id": { "type": ["string", "null"], "description": "Profile UUID, or null to detach profile." },
                    "format": { "type": "string", "enum": ["caddyfile", "json"] },
                    "override_body": { "type": ["string", "null"] },
                    "vars": { "type": "object" },
                    "file_ids": { "type": "array", "items": { "type": "string", "format": "uuid" } },
                    "cert_ids": { "type": "array", "items": { "type": "string", "format": "uuid" } }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "delete_node",
            "Delete Node",
            "Requires 'admin' scope. Permanently removes a node record from the panel and evicts its mTLS certificate pin.",
            false,
            true,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "create_profile",
            "Create Config Profile",
            "Requires 'admin' scope. Creates a shared Raddyfile or raddy.json profile (defaults to minimal 'Hello world from Raddy!' starter when body is omitted/empty).",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Profile name." },
                    "description": { "type": "string" },
                    "format": { "type": "string", "enum": ["caddyfile", "json"], "default": "caddyfile" },
                    "body": { "type": "string", "description": "Raddyfile or raddy.json template body." },
                    "default_vars": { "type": "object", "description": "Default {{var}} key/value pairs." }
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "update_profile",
            "Update Config Profile",
            "Requires 'admin' scope. Updates an existing shared Raddyfile or raddy.json configuration profile.",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "profile_id": { "type": "string", "format": "uuid", "description": "UUID of the profile." },
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "format": { "type": "string", "enum": ["caddyfile", "json"] },
                    "body": { "type": "string" },
                    "default_vars": { "type": "object" }
                },
                "required": ["profile_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "delete_profile",
            "Delete Config Profile",
            "Requires 'admin' scope. Deletes a shared configuration profile (attached nodes have template_id cleared).",
            false,
            true,
            true,
            json!({
                "type": "object",
                "properties": {
                    "profile_id": { "type": "string", "format": "uuid", "description": "UUID of the profile." }
                },
                "required": ["profile_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "upsert_file",
            "Create or Update Managed File",
            "Requires 'admin' scope. Creates or updates a managed file (`managed/<rel_path>`). Preserves write-only ChaCha20-Poly1305 encryption and blocks secret-to-plaintext downgrades without new content.",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "file_id": { "type": "string", "format": "uuid", "description": "Optional existing file UUID to update (if omitted, matches by rel_path or creates a new file)." },
                    "name": { "type": "string", "description": "Display name (defaults to rel_path on create if omitted)." },
                    "rel_path": { "type": "string", "description": "Relative path under managed/ (e.g. 'cloudflare-ips.txt', 'snippets/headers.conf')." },
                    "kind": { "type": "string", "enum": ["", "snippet", "cidr_list", "waf_rules", "tls_cert", "tls_key"] },
                    "content": { "type": "string", "description": "File content (required when creating a file or replacing secret content)." },
                    "is_secret": { "type": "boolean", "description": "Store encrypted write-only in DB and deploy with 0600 permissions." }
                },
                "required": ["rel_path"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "delete_file",
            "Delete Managed File",
            "Requires 'admin' scope. Deletes a managed file from the panel.",
            false,
            true,
            true,
            json!({
                "type": "object",
                "properties": {
                    "file_id": { "type": "string", "format": "uuid", "description": "UUID of the file." }
                },
                "required": ["file_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "create_self_signed_certificate",
            "Create & Issue Self-Signed TLS Certificate",
            "Requires 'admin' scope. Instantly mints an ECDSA P-256 self-signed TLS certificate (CA:FALSE, ServerAuth) with zero external DNS/ACME providers, supporting DNS, *.wildcard, localhost, IPv4, and IPv6 SANs, and pushes to attached online nodes.",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Certificate slug (deployed to managed/certs/<name>.{crt,key})." },
                    "domains": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "description": "DNS names, *.wildcards, localhost, IPv4, or IPv6 SANs."
                    },
                    "validity_days": { "type": "integer", "minimum": 1, "maximum": 36500, "default": 365 },
                    "auto_renew": { "type": "boolean", "default": true },
                    "renew_before_days": { "type": "integer", "minimum": 1, "maximum": 365, "default": 30 },
                    "node_ids": {
                        "type": "array",
                        "items": { "type": "string", "format": "uuid" },
                        "description": "Optional node UUIDs to attach and push the certificate to."
                    }
                },
                "required": ["name", "domains"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "create_acme_certificate",
            "Create ACME DNS-01 TLS Certificate",
            "Requires 'admin' scope. Creates an ACME DNS-01 managed certificate using a configured Cloudflare provider ID and optionally starts background issuance.",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Certificate slug (deployed to managed/certs/<name>.{crt,key})." },
                    "domains": {
                        "type": "array",
                        "items": { "type": "string" },
                        "minItems": 1,
                        "description": "Public DNS domain names or *.wildcards."
                    },
                    "provider_id": { "type": "string", "format": "uuid", "description": "Configured ACME DNS provider UUID." },
                    "environment": { "type": "string", "enum": ["production", "staging"], "default": "production" },
                    "auto_renew": { "type": "boolean", "default": true },
                    "renew_before_days": { "type": "integer", "minimum": 1, "maximum": 60, "default": 30 },
                    "node_ids": { "type": "array", "items": { "type": "string", "format": "uuid" } },
                    "issue_now": { "type": "boolean", "default": true }
                },
                "required": ["name", "domains", "provider_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "renew_certificate",
            "Renew or Issue Certificate",
            "Requires 'admin' scope. Immediately re-mints a self-signed certificate (and pushes to attached nodes) or starts background ACME DNS-01 issuance/renewal.",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "certificate_id": { "type": "string", "format": "uuid", "description": "UUID of the certificate." }
                },
                "required": ["certificate_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "delete_certificate",
            "Delete Certificate",
            "Requires 'admin' scope. Deletes a managed certificate record from the panel.",
            false,
            true,
            true,
            json!({
                "type": "object",
                "properties": {
                    "certificate_id": { "type": "string", "format": "uuid", "description": "UUID of the certificate." }
                },
                "required": ["certificate_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "deploy_node",
            "Deploy Config & Files to Node",
            "Requires 'admin' scope. Renders the node's profile/config + attached managed files & certificates, validates via `raddy validate` on the node agent, atomically swaps files, and reloads Raddy (`SIGUSR1`).",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "sync_drifted_nodes",
            "Sync All Drifted Nodes",
            "Requires 'admin' scope. Validates and deploys desired configurations and file bundles across all enabled drifted nodes in the fleet.",
            false,
            false,
            true,
            empty_object_schema(),
        ),
        tool_def(
            "reload_node",
            "Reload Raddy on Node",
            "Requires 'admin' scope. Sends a zero-downtime `SIGUSR1` configuration reload to Raddy via the node agent.",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "rollback_node_deployment",
            "Rollback Node Deployment Revision",
            "Requires 'admin' scope. Rolls a node back to a previous configuration revision (specify either `revision_id` UUID or `revision_num` integer).",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "node_id": { "type": "string", "format": "uuid", "description": "UUID of the node." },
                    "revision_id": { "type": "string", "format": "uuid", "description": "UUID of the target revision (optional if revision_num is provided)." },
                    "revision_num": { "type": "integer", "minimum": 1, "description": "Revision number (e.g. 1, 2) on this node (optional if revision_id is provided)." }
                },
                "required": ["node_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "set_global_var",
            "Set Global Variable",
            "Requires 'admin' scope. Creates or updates a cluster-wide global variable (`[a-zA-Z0-9_.-]{1,128}`). When `is_secret: true`, value is encrypted at rest with ChaCha20-Poly1305 AEAD and masked in all API/MCP outputs; updating any global var automatically flags dependent nodes as drifted.",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Variable key (`[a-zA-Z0-9_.-]{1,128}`, excluding reserved `node.*`)." },
                    "value": { "type": "string", "description": "Variable value (optional when updating only description of an existing variable)." },
                    "is_secret": { "type": "boolean", "description": "Store encrypted at rest and mask in outputs/diffs." },
                    "description": { "type": "string", "description": "Optional operator description." }
                },
                "required": ["key"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "delete_global_var",
            "Delete Global Variable",
            "Requires 'admin' scope. Deletes a cluster-wide global variable by key.",
            false,
            true,
            true,
            json!({
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Global variable key to delete." }
                },
                "required": ["key"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "create_node_group",
            "Create Node Group",
            "Requires 'admin' scope. Creates a node group with shared plaintext `vars` and encrypted `secret_vars` (precedence above Profile `default_vars` and below per-Node `vars`).",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Unique group name (1..=64 chars)." },
                    "description": { "type": "string" },
                    "color": {
                        "type": "string",
                        "enum": ["indigo", "emerald", "amber", "sky", "rose", "violet", "slate"],
                        "default": "indigo"
                    },
                    "vars": { "type": "object", "description": "Key/value map of non-secret group variables." },
                    "secret_vars": { "type": "object", "description": "Key/value map of write-only encrypted secret group variables." }
                },
                "required": ["name"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "update_node_group",
            "Update Node Group",
            "Requires 'admin' scope. Updates a node group's name, color, description, plaintext `vars`, or encrypted `secret_vars` (pass `null` for a key in `secret_vars` or list it in `delete_secret_keys` to remove a secret variable).",
            false,
            false,
            true,
            json!({
                "type": "object",
                "properties": {
                    "group_id": { "type": "string", "format": "uuid", "description": "UUID of the node group." },
                    "name": { "type": "string" },
                    "description": { "type": "string" },
                    "color": {
                        "type": "string",
                        "enum": ["indigo", "emerald", "amber", "sky", "rose", "violet", "slate"]
                    },
                    "vars": { "type": "object" },
                    "secret_vars": { "type": "object" },
                    "delete_secret_keys": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["group_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "delete_node_group",
            "Delete Node Group",
            "Requires 'admin' scope. Deletes a node group (member nodes remain intact with `group_id = null`).",
            false,
            true,
            true,
            json!({
                "type": "object",
                "properties": {
                    "group_id": { "type": "string", "format": "uuid", "description": "UUID of the node group." }
                },
                "required": ["group_id"],
                "additionalProperties": false
            }),
        ),
        tool_def(
            "deploy_node_group",
            "Deploy All Nodes in Group",
            "Requires 'admin' scope. Renders and deploys desired configuration + attached files across all enabled nodes in the specified node group.",
            false,
            false,
            false,
            json!({
                "type": "object",
                "properties": {
                    "group_id": { "type": "string", "format": "uuid", "description": "UUID of the node group." }
                },
                "required": ["group_id"],
                "additionalProperties": false
            }),
        ),
    ]
}

// ---------------------------------------------------------------------------
// MCP Tool Execution
// ---------------------------------------------------------------------------

fn mcp_actor_user(principal: &ApiTokenPrincipal) -> AuthUser {
    AuthUser {
        id: principal.id,
        username: format!("mcp:{}", principal.name),
        role: principal.scope.clone(),
        ver: 0,
        must_change_credentials: false,
    }
}

fn api_err_to_rpc(err: ApiError) -> (i64, String) {
    (-32000, format!("{} ({})", err.1, err.0.as_u16()))
}

fn parse_uuid_arg(args: &Value, key: &str) -> std::result::Result<Uuid, (i64, String)> {
    let raw = args.get(key).and_then(Value::as_str).ok_or_else(|| {
        (
            -32602,
            format!("Invalid params: '{key}' UUID string is required"),
        )
    })?;
    Uuid::parse_str(raw.trim()).map_err(|_| {
        (
            -32602,
            format!("Invalid params: '{key}' must be a valid UUID"),
        )
    })
}

fn parse_optional_uuid_list(
    args: &Value,
    key: &str,
) -> std::result::Result<Option<Vec<Uuid>>, (i64, String)> {
    let Some(val) = args.get(key) else {
        return Ok(None);
    };
    let Some(arr) = val.as_array() else {
        return Err((
            -32602,
            format!("Invalid params: '{key}' must be an array of UUIDs"),
        ));
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item.as_str().ok_or_else(|| {
            (
                -32602,
                format!("Invalid params: '{key}' elements must be strings"),
            )
        })?;
        let u = Uuid::parse_str(s.trim()).map_err(|_| {
            (
                -32602,
                format!("Invalid params: invalid UUID {s:?} in '{key}'"),
            )
        })?;
        out.push(u);
    }
    Ok(Some(out))
}

fn wrap_tool_ok(payload: Value) -> Value {
    let structured = if payload.is_object() {
        payload
    } else {
        json!({ "data": payload })
    };
    let text = serde_json::to_string_pretty(&structured).unwrap_or_default();
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ],
        "structuredContent": structured,
        "isError": false
    })
}

fn wrap_tool_api_error(err: ApiError) -> Value {
    let msg = format!("Error ({}): {}", err.0.as_u16(), err.1);
    json!({
        "content": [
            {
                "type": "text",
                "text": msg
            }
        ],
        "isError": true
    })
}

async fn handle_tools_call(
    state: &Arc<AppState>,
    principal: &ApiTokenPrincipal,
    params: &Value,
) -> std::result::Result<Value, (i64, String)> {
    let Some(tool_name) = params.get("name").and_then(Value::as_str) else {
        return Err((
            -32602,
            "Invalid params: tool 'name' string is required".into(),
        ));
    };

    let Some(required_scope) = classify_tool(tool_name) else {
        return Err((-32602, format!("Unknown tool: {tool_name}")));
    };

    // Enforce token scope strictly BEFORE parsing tool arguments or touching any resource.
    if required_scope == ToolScope::Admin && !principal.is_admin() {
        return Err((
            -32003,
            format!(
                "Permission denied: tool '{tool_name}' requires 'admin' token scope (current token scope is '{}')",
                principal.scope
            ),
        ));
    }

    let args = match params.get("arguments") {
        None | Some(Value::Null) => Value::Object(Map::new()),
        Some(v) if v.is_object() => v.clone(),
        Some(_) => {
            return Err((
                -32602,
                "Invalid params: 'arguments' must be a JSON object".into(),
            ));
        }
    };

    let actor = mcp_actor_user(principal);

    let api_outcome: Result<Value, ApiError> = match tool_name {
        // --- READ TOOLS ---
        "dashboard_summary" => api::dashboard(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        "get_stats_overview" | "get_node_stats" | "get_site_stats" => {
            let range = args
                .get("range")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let from = args
                .get("from")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let to = args
                .get("to")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let group_id = match args.get("group_id").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => {
                    Some(Uuid::parse_str(raw.trim()).map_err(|_| {
                        (
                            -32602,
                            "Invalid params: 'group_id' must be a valid UUID".into(),
                        )
                    })?)
                }
                _ => None,
            };
            let node_id = match args.get("node_id").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => {
                    Some(Uuid::parse_str(raw.trim()).map_err(|_| {
                        (
                            -32602,
                            "Invalid params: 'node_id' must be a valid UUID".into(),
                        )
                    })?)
                }
                _ => None,
            };
            let site = args
                .get("site")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let q = Query(crate::stats::StatsQuery {
                range,
                from,
                to,
                group_id,
                node_id,
                site,
            });
            match tool_name {
                "get_node_stats" => api::stats_nodes(State(state.clone()), actor, q)
                    .await
                    .map(|j| j.0),
                "get_site_stats" => api::stats_sites(State(state.clone()), actor, q)
                    .await
                    .map(|j| j.0),
                _ => api::stats_overview(State(state.clone()), actor, q)
                    .await
                    .map(|j| j.0),
            }
        }

        "list_nodes" => {
            let status_filter = args.get("status").and_then(Value::as_str);
            let region_filter = args.get("region").and_then(Value::as_str);
            let group_filter = match args.get("group_id").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => {
                    Some(Uuid::parse_str(raw.trim()).map_err(|_| {
                        (
                            -32602,
                            "Invalid params: 'group_id' must be a valid UUID".into(),
                        )
                    })?)
                }
                _ => None,
            };
            let drifted_only = args
                .get("drifted_only")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            api::list_nodes(State(state.clone()), actor)
                .await
                .map(|Json(nodes)| {
                    let items: Vec<Value> = nodes
                        .into_iter()
                        .filter_map(|n| serde_json::to_value(n).ok())
                        .filter(|v| {
                            if let Some(st) = status_filter
                                && v.get("status").and_then(Value::as_str) != Some(st)
                            {
                                return false;
                            }
                            if let Some(reg) = region_filter
                                && !v
                                    .get("region")
                                    .and_then(Value::as_str)
                                    .is_some_and(|r| r.eq_ignore_ascii_case(reg.trim()))
                            {
                                return false;
                            }
                            if let Some(gid) = group_filter
                                && v.get("group_id").and_then(Value::as_str)
                                    != Some(gid.to_string().as_str())
                            {
                                return false;
                            }
                            !drifted_only
                                || v.get("drifted").and_then(Value::as_bool).unwrap_or(false)
                        })
                        .collect();
                    json!({ "count": items.len(), "nodes": items })
                })
        }

        "get_node" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::get_node(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "get_node_metrics" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            let minutes = args.get("minutes").and_then(Value::as_i64);
            api::node_metrics(
                State(state.clone()),
                actor,
                Path(node_id),
                Query(MetricsQuery { minutes }),
            )
            .await
            .map(|Json(points)| {
                json!({
                    "node_id": node_id,
                    "count": points.len(),
                    "metrics": points,
                })
            })
        }

        "get_node_live_config" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::fetch_live_config(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "get_node_diff" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::diff_node_config(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "get_node_effective_vars" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::node_effective_vars(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "list_global_vars" => api::list_global_vars(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        "list_node_groups" => api::list_node_groups(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        "list_node_deployments" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::list_revisions(State(state.clone()), actor, Path(node_id))
                .await
                .map(|Json(revs)| {
                    json!({
                        "node_id": node_id,
                        "count": revs.len(),
                        "deployments": revs,
                    })
                })
        }

        "list_profiles" => api::list_templates(State(state.clone()), actor)
            .await
            .map(|Json(rows)| json!({ "count": rows.len(), "profiles": rows })),

        "get_profile" => {
            let profile_id = parse_uuid_arg(&args, "profile_id")?;
            api::get_template(State(state.clone()), actor, Path(profile_id))
                .await
                .map(|Json(row)| serde_json::to_value(row).unwrap_or_default())
        }

        "validate_template" => {
            let req: ValidateTemplateReq = serde_json::from_value(args)
                .map_err(|e| (-32602, format!("Invalid params for validate_template: {e}")))?;
            api::validate_template_local(State(state.clone()), actor, Json(req))
                .await
                .map(|j| j.0)
        }

        "list_files" => api::list_files(State(state.clone()), actor)
            .await
            .map(|Json(rows)| json!({ "count": rows.len(), "files": rows })),

        "list_certificates" => api::list_certificates(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        "list_acme_providers" => api::list_acme_providers(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        "pki_status" => api::pki_status(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        // --- ADMIN TOOLS ---
        "poll_node" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::poll_node_now(State(state.clone()), actor, Path(node_id))
                .await
                .map(|Json(view)| serde_json::to_value(view).unwrap_or_default())
        }

        "create_node" => {
            let req: CreateNodeReq = serde_json::from_value(args)
                .map_err(|e| (-32602, format!("Invalid params for create_node: {e}")))?;
            api::create_node(State(state.clone()), actor, Json(req))
                .await
                .map(|(_, Json(val))| {
                    // SECURITY: Never return raw NODE_CERT private key material over MCP.
                    let node_val = val.get("node").cloned().unwrap_or(Value::Null);
                    let node_name = node_val
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("the new node");
                    let cert_sha256 = node_val
                        .get("cert_sha256")
                        .cloned()
                        .unwrap_or(Value::Null);
                    json!({
                        "node": node_val,
                        "cert_sha256": cert_sha256,
                        "setup_instructions": format!(
                            "Node '{node_name}' was created with an encrypted address-independent NODE_CERT stored in the panel. Open Nodes -> {node_name} -> Setup in the Raddy Panel Web UI to copy compose.yaml, agent.env, or systemd with NODE_CERT (private keys are never returned via MCP)."
                        )
                    })
                })
        }

        "update_node" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            let mut patch_obj = args.as_object().cloned().unwrap_or_default();
            patch_obj.remove("node_id");
            let req: UpdateNodeReq = serde_json::from_value(Value::Object(patch_obj))
                .map_err(|e| (-32602, format!("Invalid params for update_node: {e}")))?;
            api::update_node(State(state.clone()), actor, Path(node_id), Json(req))
                .await
                .map(|j| j.0)
        }

        "delete_node" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::delete_node(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "create_profile" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| (-32602, "Invalid params: 'name' string is required".into()))?
                .to_owned();
            let description = args
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let format = args
                .get("format")
                .and_then(Value::as_str)
                .unwrap_or("caddyfile")
                .to_owned();
            let body = args
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let default_vars = args
                .get("default_vars")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let req = UpsertTemplateReq {
                name,
                description,
                format,
                body,
                default_vars,
            };
            api::create_template(State(state.clone()), actor, Json(req))
                .await
                .map(|(_, Json(row))| serde_json::to_value(row).unwrap_or_default())
        }

        "update_profile" => {
            let profile_id = parse_uuid_arg(&args, "profile_id")?;
            let existing = match api::get_template(
                State(state.clone()),
                actor.clone(),
                Path(profile_id),
            )
            .await
            {
                Ok(row) => row,
                Err(err) => return Ok(wrap_tool_api_error(err)),
            };
            let cur = existing.0;
            let req = UpsertTemplateReq {
                name: args
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or(cur.name),
                description: args
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or(cur.description),
                format: args
                    .get("format")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or(cur.format),
                body: args
                    .get("body")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .unwrap_or(cur.body),
                default_vars: args
                    .get("default_vars")
                    .cloned()
                    .unwrap_or(cur.default_vars),
            };
            api::update_template(State(state.clone()), actor, Path(profile_id), Json(req))
                .await
                .map(|Json(row)| serde_json::to_value(row).unwrap_or_default())
        }

        "delete_profile" => {
            let profile_id = parse_uuid_arg(&args, "profile_id")?;
            api::delete_template(State(state.clone()), actor, Path(profile_id))
                .await
                .map(|j| j.0)
        }

        "upsert_file" => {
            let rel_path = args
                .get("rel_path")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    (
                        -32602,
                        "Invalid params: 'rel_path' string is required".into(),
                    )
                })?
                .trim()
                .to_owned();

            let explicit_id = match args.get("file_id").and_then(Value::as_str) {
                Some(raw) if !raw.trim().is_empty() => {
                    Some(Uuid::parse_str(raw.trim()).map_err(|_| {
                        (
                            -32602,
                            "Invalid params: 'file_id' must be a valid UUID".into(),
                        )
                    })?)
                }
                _ => None,
            };

            let target_existing: Option<(Uuid, String, String, bool)> =
                if let Some(fid) = explicit_id {
                    let row: Option<(Uuid, String, String, bool)> = match sqlx::query_as(
                        "SELECT id, name, kind, is_secret FROM managed_files WHERE id = $1",
                    )
                    .bind(fid)
                    .fetch_optional(&state.db)
                    .await
                    {
                        Ok(r) => r,
                        Err(err) => return Ok(wrap_tool_api_error(ApiError::from(err))),
                    };
                    row.or(Some((fid, rel_path.clone(), String::new(), false)))
                } else {
                    match sqlx::query_as(
                        "SELECT id, name, kind, is_secret FROM managed_files WHERE rel_path = $1",
                    )
                    .bind(&rel_path)
                    .fetch_optional(&state.db)
                    .await
                    {
                        Ok(r) => r,
                        Err(err) => return Ok(wrap_tool_api_error(ApiError::from(err))),
                    }
                };

            if let Some((fid, cur_name, cur_kind, cur_secret)) = target_existing {
                let req = UpdateFileReq {
                    name: args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .unwrap_or(cur_name),
                    rel_path,
                    kind: args
                        .get("kind")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .unwrap_or(cur_kind),
                    content: args
                        .get("content")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    is_secret: args
                        .get("is_secret")
                        .and_then(Value::as_bool)
                        .unwrap_or(cur_secret),
                };
                api::update_file(State(state.clone()), actor, Path(fid), Json(req))
                    .await
                    .map(|Json(row)| serde_json::to_value(row).unwrap_or_default())
            } else {
                let content = args
                    .get("content")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        (
                            -32602,
                            "Invalid params: 'content' string is required when creating a new file"
                                .into(),
                        )
                    })?
                    .to_owned();
                let name = args
                    .get("name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&rel_path)
                    .to_owned();
                let kind = args
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let is_secret = args
                    .get("is_secret")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let req = UpsertFileReq {
                    name,
                    rel_path,
                    kind,
                    content,
                    is_secret,
                };
                api::create_file(State(state.clone()), actor, Json(req))
                    .await
                    .map(|(_, Json(row))| serde_json::to_value(row).unwrap_or_default())
            }
        }

        "delete_file" => {
            let file_id = parse_uuid_arg(&args, "file_id")?;
            api::delete_file(State(state.clone()), actor, Path(file_id))
                .await
                .map(|j| j.0)
        }

        "create_self_signed_certificate" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| (-32602, "Invalid params: 'name' string is required".into()))?
                .to_owned();
            let domains: Vec<String> = args
                .get("domains")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    (
                        -32602,
                        "Invalid params: 'domains' array of SAN strings is required".into(),
                    )
                })?
                .iter()
                .map(|v| {
                    v.as_str().map(str::to_owned).ok_or_else(|| {
                        (
                            -32602,
                            "Invalid params: 'domains' entries must be strings".into(),
                        )
                    })
                })
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let validity_days = args
                .get("validity_days")
                .and_then(Value::as_i64)
                .unwrap_or(365) as i32;
            let auto_renew = args
                .get("auto_renew")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let renew_before_days = args
                .get("renew_before_days")
                .and_then(Value::as_i64)
                .unwrap_or(30) as i32;
            let node_ids = parse_optional_uuid_list(&args, "node_ids")?.unwrap_or_default();

            let req = CreateCertificateReq {
                name,
                domains,
                mode: "self_signed".to_owned(),
                validity_days,
                provider_id: None,
                environment: "production".to_owned(),
                auto_renew,
                renew_before_days,
                node_ids: node_ids.clone(),
                issue_now: true,
            };
            api::create_certificate(State(state.clone()), actor, Json(req))
                .await
                .map(|j| j.0)
        }

        "create_acme_certificate" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| (-32602, "Invalid params: 'name' string is required".into()))?
                .to_owned();
            let domains: Vec<String> = args
                .get("domains")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    (
                        -32602,
                        "Invalid params: 'domains' array of domain strings is required".into(),
                    )
                })?
                .iter()
                .map(|v| {
                    v.as_str().map(str::to_owned).ok_or_else(|| {
                        (
                            -32602,
                            "Invalid params: 'domains' entries must be strings".into(),
                        )
                    })
                })
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let provider_id = parse_uuid_arg(&args, "provider_id")?;
            let environment = args
                .get("environment")
                .and_then(Value::as_str)
                .unwrap_or("production")
                .to_owned();
            let auto_renew = args
                .get("auto_renew")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let renew_before_days = args
                .get("renew_before_days")
                .and_then(Value::as_i64)
                .unwrap_or(30) as i32;
            let node_ids = parse_optional_uuid_list(&args, "node_ids")?.unwrap_or_default();
            let issue_now = args
                .get("issue_now")
                .and_then(Value::as_bool)
                .unwrap_or(true);

            let req = CreateCertificateReq {
                name,
                domains,
                mode: "acme".to_owned(),
                validity_days: 90,
                provider_id: Some(provider_id),
                environment,
                auto_renew,
                renew_before_days,
                node_ids,
                issue_now,
            };
            api::create_certificate(State(state.clone()), actor, Json(req))
                .await
                .map(|j| j.0)
        }

        "renew_certificate" => {
            let cert_id = parse_uuid_arg(&args, "certificate_id")?;
            api::issue_certificate(State(state.clone()), actor, Path(cert_id))
                .await
                .map(|j| j.0)
        }

        "delete_certificate" => {
            let cert_id = parse_uuid_arg(&args, "certificate_id")?;
            api::delete_certificate(State(state.clone()), actor, Path(cert_id))
                .await
                .map(|j| j.0)
        }

        "deploy_node" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::deploy_node_config(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "sync_drifted_nodes" => api::sync_drifted_nodes(State(state.clone()), actor)
            .await
            .map(|j| j.0),

        "reload_node" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            api::reload_node(State(state.clone()), actor, Path(node_id))
                .await
                .map(|j| j.0)
        }

        "rollback_node_deployment" => {
            let node_id = parse_uuid_arg(&args, "node_id")?;
            let rev_id = if let Some(raw_rev_id) = args
                .get("revision_id")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                Uuid::parse_str(raw_rev_id.trim()).map_err(|_| {
                    (
                        -32602,
                        "Invalid params: 'revision_id' must be a valid UUID".into(),
                    )
                })?
            } else if let Some(rev_num) = args.get("revision_num").and_then(Value::as_i64) {
                let row: Option<(Uuid,)> = match sqlx::query_as(
                    "SELECT id FROM config_revisions WHERE node_id = $1 AND revision_num = $2",
                )
                .bind(node_id)
                .bind(rev_num as i32)
                .fetch_optional(&state.db)
                .await
                {
                    Ok(r) => r,
                    Err(err) => return Ok(wrap_tool_api_error(ApiError::from(err))),
                };
                match row {
                    Some((id,)) => id,
                    None => {
                        return Ok(wrap_tool_api_error(ApiError(
                            StatusCode::NOT_FOUND,
                            format!("revision #{rev_num} not found for node {node_id}"),
                        )));
                    }
                }
            } else {
                return Err((
                    -32602,
                    "Invalid params: provide either 'revision_id' (UUID) or 'revision_num' (integer)"
                        .into(),
                ));
            };

            api::rollback_revision(State(state.clone()), actor, Path((node_id, rev_id)))
                .await
                .map(|j| j.0)
        }

        "set_global_var" => {
            let key = args
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(|| (-32602, "Invalid params: 'key' string is required".into()))?
                .to_owned();
            let req = UpsertGlobalVarReq {
                value: args.get("value").and_then(Value::as_str).map(str::to_owned),
                is_secret: args.get("is_secret").and_then(Value::as_bool),
                description: args
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            };
            api::upsert_global_var(State(state.clone()), actor, Path(key), Json(req))
                .await
                .map(|Json(v)| serde_json::to_value(v).unwrap_or_default())
        }

        "delete_global_var" => {
            let key = args
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(|| (-32602, "Invalid params: 'key' string is required".into()))?
                .to_owned();
            api::delete_global_var(State(state.clone()), actor, Path(key))
                .await
                .map(|j| j.0)
        }

        "create_node_group" => {
            let req: CreateNodeGroupReq = serde_json::from_value(args)
                .map_err(|e| (-32602, format!("Invalid params for create_node_group: {e}")))?;
            api::create_node_group(State(state.clone()), actor, Json(req))
                .await
                .map(|(_, j)| j.0)
        }

        "update_node_group" => {
            let group_id = parse_uuid_arg(&args, "group_id")?;
            let mut patch_obj = args.as_object().cloned().unwrap_or_default();
            patch_obj.remove("group_id");
            let req: UpdateNodeGroupReq = serde_json::from_value(Value::Object(patch_obj))
                .map_err(|e| (-32602, format!("Invalid params for update_node_group: {e}")))?;
            api::update_node_group(State(state.clone()), actor, Path(group_id), Json(req))
                .await
                .map(|j| j.0)
        }

        "delete_node_group" => {
            let group_id = parse_uuid_arg(&args, "group_id")?;
            api::delete_node_group(State(state.clone()), actor, Path(group_id))
                .await
                .map(|j| j.0)
        }

        "deploy_node_group" => {
            let group_id = parse_uuid_arg(&args, "group_id")?;
            api::deploy_node_group(State(state.clone()), actor, Path(group_id))
                .await
                .map(|j| j.0)
        }

        _ => return Err((-32602, format!("Unknown tool: {tool_name}"))),
    };

    match api_outcome {
        Ok(payload) => Ok(wrap_tool_ok(payload)),
        Err(err) => Ok(wrap_tool_api_error(err)),
    }
}

// ---------------------------------------------------------------------------
// Local `stdio` CLI Bridge (`raddy-panel mcp`)
// ---------------------------------------------------------------------------

pub fn normalize_mcp_endpoint_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.ends_with("/api/v1/mcp") || trimmed.ends_with("/mcp") {
        trimmed.to_owned()
    } else {
        format!("{trimmed}/api/v1/mcp")
    }
}

pub async fn run_stdio_bridge(args: McpStdioArgs) -> Result<()> {
    let token = args.token.trim().to_owned();
    if token.is_empty() {
        bail!(
            "PANEL_API_TOKEN (or --token) is required for `raddy-panel mcp` (create an rpk_... token in Panel -> Other -> API & MCP)"
        );
    }
    let endpoint = normalize_mcp_endpoint_url(&args.url);

    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(60));
    if let Some(ca_path) = &args.ca_cert {
        let pem = std::fs::read(ca_path)
            .with_context(|| format!("failed to read CA certificate {}", ca_path.display()))?;
        let cert = reqwest::Certificate::from_pem(&pem)
            .with_context(|| format!("invalid PEM CA certificate in {}", ca_path.display()))?;
        builder = builder.add_root_certificate(cert);
    }
    if args.insecure {
        builder = builder.danger_accept_invalid_certs(true);
    }
    let client = builder.build().context("failed to build HTTP client")?;

    let stdin = BufReader::new(tokio::io::stdin());
    let mut lines = stdin.lines();
    let mut stdout = tokio::io::stdout();
    let mut session_id: Option<String> = None;

    while let Some(line) = lines
        .next_line()
        .await
        .context("failed reading JSON-RPC line from stdin")?
    {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Extract `id` (if this line is a single JSON-RPC request) so transport/HTTP failures
        // still return a valid single-line JSON-RPC error instead of hanging the stdio client.
        let parsed_line: Option<Value> = serde_json::from_str(trimmed).ok();
        let req_id_for_fallback = parsed_line.as_ref().and_then(|v| {
            let obj = v.as_object()?;
            obj.contains_key("id")
                .then(|| obj.get("id").cloned().unwrap_or(Value::Null))
        });

        let mut req = client
            .post(&endpoint)
            .header(CONTENT_TYPE, "application/json")
            .header("Accept", "application/json")
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .body(trimmed.to_owned());

        if let Some(ref sid) = session_id {
            req = req.header(MCP_SESSION_HEADER, sid);
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(err) => {
                eprintln!("raddy-panel mcp transport error: {err}");
                if let Some(id) = req_id_for_fallback {
                    let fallback = serde_json::to_string(&jsonrpc_error(
                        id,
                        -32000,
                        format!("MCP transport error connecting to {endpoint}: {err}"),
                    ))?;
                    stdout.write_all(fallback.as_bytes()).await?;
                    stdout.write_all(b"\n").await?;
                    stdout.flush().await?;
                }
                continue;
            }
        };

        if let Some(sid) = resp
            .headers()
            .get(MCP_SESSION_HEADER)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            session_id = Some(sid.to_owned());
        }

        let status = resp.status();
        let body_bytes = match resp.bytes().await {
            Ok(b) => b,
            Err(err) => {
                eprintln!("raddy-panel mcp response read error: {err}");
                if let Some(id) = req_id_for_fallback {
                    let fallback = serde_json::to_string(&jsonrpc_error(
                        id,
                        -32000,
                        format!("failed reading MCP HTTP response: {err}"),
                    ))?;
                    stdout.write_all(fallback.as_bytes()).await?;
                    stdout.write_all(b"\n").await?;
                    stdout.flush().await?;
                }
                continue;
            }
        };

        // Notifications return `202 Accepted` with empty body — emit NOTHING on stdout.
        if status == StatusCode::ACCEPTED || body_bytes.iter().all(u8::is_ascii_whitespace) {
            continue;
        }

        if let Ok(json_val) = serde_json::from_slice::<Value>(&body_bytes) {
            // If the HTTP layer returned a non-JSON-RPC error envelope (e.g. 401/429 `{"error":"..."}`),
            // wrap it into a single-line JSON-RPC error when `id` is known.
            let is_jsonrpc = json_val.is_array()
                || json_val
                    .as_object()
                    .is_some_and(|o| o.contains_key("jsonrpc"));
            let out_line = if is_jsonrpc {
                serde_json::to_string(&json_val)?
            } else {
                let err_msg = json_val
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("HTTP error from Raddy Panel MCP endpoint");
                eprintln!("raddy-panel mcp HTTP {}: {}", status.as_u16(), err_msg);
                let Some(id) = req_id_for_fallback else {
                    continue;
                };
                serde_json::to_string(&jsonrpc_error(
                    id,
                    -32000,
                    format!("HTTP {}: {err_msg}", status.as_u16()),
                ))?
            };
            stdout.write_all(out_line.as_bytes()).await?;
            stdout.write_all(b"\n").await?;
            stdout.flush().await?;
        } else {
            let snippet: String = String::from_utf8_lossy(&body_bytes)
                .chars()
                .take(200)
                .collect();
            eprintln!(
                "raddy-panel mcp unexpected non-JSON HTTP {} response: {}",
                status.as_u16(),
                snippet
            );
            if let Some(id) = req_id_for_fallback {
                let fallback = serde_json::to_string(&jsonrpc_error(
                    id,
                    -32000,
                    format!(
                        "HTTP {}: non-JSON response from MCP server",
                        status.as_u16()
                    ),
                ))?;
                stdout.write_all(fallback.as_bytes()).await?;
                stdout.write_all(b"\n").await?;
                stdout.flush().await?;
            }
        }
    }

    // Best-effort session close on clean EOF.
    if let Some(sid) = session_id {
        let _ = client
            .delete(&endpoint)
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .header(MCP_SESSION_HEADER, sid)
            .timeout(Duration::from_secs(3))
            .send()
            .await;
    }

    Ok(())
}
