# Raddy Panel

Raddy Panel (`raddy-panel`) is the centralized fleet control plane and embedded Web UI for managing clusters of [Raddy](https://github.com/raddyserver/raddy) reverse proxy and Layer 4 edge nodes through [`raddy-agent`](https://github.com/raddyserver/agent).

[Русский](README.ru.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Releases](https://github.com/raddyserver/panel/releases) · [Raddy Proxy](https://github.com/raddyserver/raddy) · [Node Agent](https://github.com/raddyserver/agent)

## Highlights & Architecture

- **Single-binary Rust control plane (`~20 MiB` RAM)**:
  - **Backend**: Rust (`axum` + `sqlx`) backed by **PostgreSQL 17** (`JSONB`), compiled for `linux/amd64` and `linux/arm64` with zero AVX requirements and gzip-compressed responses.
  - **Embedded Web UI**: React 19 + TypeScript + Vite + Tailwind CSS compiled directly into the `raddy-panel` binary (`rust-embed`) with English and Russian localization.
  - **Bundled offline validator**: The official Docker image (`ghcr.io/raddyserver/panel:v0.1.0-rc.13`) bundles `raddy` (`v0.6.1`) at `/usr/local/bin/raddy` so profile edits (including Unix domain socket site listeners `unix//...` / `bind unix//...`, Layer 4 `tls_terminate` ACME `tls acme` / `tls { dns cloudflare|hostup }`, `tls internal`, and `tls managed/...`) are validated locally before touching any production node.
- **Global Variables, Node Groups & 4-Layer `{{var}}` Cascade**:
  - Organize nodes by tier or region (**Other → Node Groups**) and define cluster-wide defaults (**Other → Global Variables**) resolved in deterministic order: `Global -> Profile -> Node Group -> Node -> Built-ins` (`{{node.name}}`, `{{node.host}}`, `{{node.region}}`, `{{node.group}}`).
  - Both Global and Node Group variables support **ChaCha20-Poly1305 encrypted write-only secrets** (`is_secret`), masked (`••••••••`) across all API responses, MCP tools, diffs, and stored revision history, with automatic fleet drift detection and 1-click **Deploy group**.
- **Historical Statistics & Per-Site / L4 Analytics**:
  - Persistent PostgreSQL 1-minute (`14d`) and 1-hour (`90d`) rollup buckets (`stats_node_buckets`, `stats_site_buckets`) with restart-safe counter deltas across **Overview**, **Nodes & Groups**, **Sites** (with interactive **Site Detail Drawer**), and **Layer 4 & Security** (WAF, 429 rate limits, H2C/TCP upstream pool hit rate, static cache, and L4 EWMA backend health).
  - Includes Mist Glass searchable **Node** / **Group** selectors and a Grafana-style **Time Range Picker** (`5m..90d` presets, custom `<N>m|h|d` durations, calendar shortcuts, custom date/time windows, `‹`/`›` time-shift arrows, and auto-paused Historical mode).
- **Native 43-Tool Model Context Protocol (MCP) Server (Streamable HTTP + `stdio`) & Scoped `rpk_` Tokens**:
  - Built-in JSON-RPC 2.0 MCP server (`POST/GET/DELETE /api/v1/mcp` across `2025-06-18`, `2025-03-26`, and `2024-11-05`) exposing **43 tools** (`20` read-only + `23` admin) plus a local `raddy-panel mcp` `stdio` CLI bridge for **Antigravity**, **Cursor**, **Claude Desktop**, and **Claude Code CLI**.
  - Authenticated with scoped `rpk_` bearer tokens (`read` vs `admin`, SHA-256 hashed at rest, optional expiry, instant 1-click revocation) that never expose stored secrets, TLS private keys, Cloudflare tokens, or `NODE_CERT` material and cannot manage tokens, admin accounts, or PKI rotation.
- **Zero-trust `Panel -> Node` TLS 1.3 mTLS PKI (Address-Independent Pinning)**:
  - On first startup, the panel generates an internal **ECDSA P-256 Root CA** (10-year lifetime) and panel client identity (2-year lifetime) in PostgreSQL.
  - Nodes never initiate connections to the panel and never learn the panel's IP, domain, or CA private key.
  - Adding a node issues a CA-signed, SHA-256-fingerprint-pinned server certificate (`NODE_CERT`) decoupled from the node's IP, domain, and name (`CN = raddy-node`, `SAN = raddy-agent.internal`). Changing a node's `host`, `name`, `agent_port`, or `region` (`PATCH /api/v1/nodes/{id}`) requires **zero** certificate rotation on the node, and you can reopen a node's **Setup** (`compose.yaml` / `agent.env` / `systemd`) snippets anytime (`GET /api/v1/nodes/{id}/setup`).
  - The panel client certificate automatically renews on startup when `< 30 days` remain and can be rotated live with zero downtime via `POST /api/v1/pki/rotate-client-cert`.
- **Write-only secret storage at rest (`PANEL_MASTER_KEY`)**:
  - Cloudflare API tokens, ACME/self-signed private keys, encrypted `NODE_CERT` setup bundles, `is_secret` managed files, and secret Global / Node Group variables are encrypted in PostgreSQL with **HKDF-SHA256 + row-bound ChaCha20-Poly1305** (`v2:` envelope).
  - Secret managed files (`0600` on nodes) are strictly write-only: API reads redact content, and downgrading `is_secret: true -> false` without supplying new replacement content is rejected (`400 Bad Request`).
- **Continuous Fleet Drift, Live Config Diff Preview & 1-Click Sync**:
  - Tracks desired rendered config SHA-256, attached managed-file + issued-certificate bundle SHA-256, and live on-disk node config SHA-256 (`drift_reasons`: `disk`, `config`, `files`).
  - Inspect a line-by-line unified **Diff preview** (`GET /api/v1/nodes/{id}/diff`) against the node's live on-disk config before deploying, sync all drifted nodes in one click (`POST /api/v1/nodes/sync-drifted`), or roll back to any historical revision.

## Quick Start (Docker Compose)

```sh
cd deploy
cp -n .env.example .env
# Edit .env and set strong 32-byte random values (`openssl rand -hex 32`)
# for POSTGRES_PASSWORD, JWT_SECRET, and PANEL_MASTER_KEY:
docker compose up -d
```

1. **Verify container health**: Both `postgres` (`postgres:17-alpine`) and `panel` (`ghcr.io/raddyserver/panel:v0.1.0-rc.13`) include native Docker healthchecks (`raddy-panel --healthcheck` probes `GET /api/v1/readyz`).
2. **First-deploy bootstrap onboarding**:
   - By default, `deploy/docker-compose.yml` binds `127.0.0.1:8480:8480`.
   - On first start (when `admins` is empty and `ADMIN_PASSWORD` is unset), the panel generates a one-time 24-character bootstrap password and prints it once in `docker compose logs panel`.
   - Sign in with `admin` and the bootstrap password. Until permanent credentials are set (`POST /api/v1/auth/complete-setup`), `must_change_credentials` blocks all management routes (`403 Forbidden`); completing setup immediately increments `token_version` and invalidates the bootstrap session.

## Running Behind Raddy / Reverse Proxy

Expose the panel over HTTPS (HTTP/2 & TLS 1.3) by placing Raddy in front of `127.0.0.1:8480`:

```caddyfile
panel.example.com {
    reverse_proxy 127.0.0.1:8480
}
```

In `deploy/.env`, enable secure cookies and declare the reverse proxy IP/CIDR so rate limiting sees real client IPs:

```dotenv
COOKIE_SECURE=true
PANEL_TRUSTED_PROXIES=127.0.0.1,::1,172.16.0.0/12
```

- **Trusted proxy anti-spoofing**: `X-Forwarded-For` and `X-Real-IP` are honored **only** when the direct TCP peer matches `PANEL_TRUSTED_PROXIES`, selecting the rightmost non-trusted hop across IPv4/IPv6 CIDRs.
- **HTTP/2 CSRF & CSP**: Cookie-authenticated mutations (`POST`, `PUT`, `PATCH`, `DELETE`) verify `Origin` / `Referer` against both HTTP/1.1 `Host` and HTTP/2 `:authority` (rejecting headerless cookie mutations with `403`), and all responses set a strict `Content-Security-Policy`.
- **Failed-only login rate limiting**: `LOGIN_RATE_LIMIT_PER_MIN` tracks failed attempts per `(client_ip, username)` (with a `5×` per-IP password-spray cap) and refunds slots on successful authentication.

## Configuration Reference

All settings can be passed as environment variables or CLI flags (`raddy-panel --help`):

| Variable | CLI Flag | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | `--database-url` | *(required)* | PostgreSQL 17 connection URL (`postgres://user:pass@host:5432/db`) |
| `JWT_SECRET` | `--jwt-secret` | *(ephemeral in dev; required in prod)* | 32+ byte secret used to sign admin session JWTs (`openssl rand -hex 32`) |
| `PANEL_MASTER_KEY` | `--panel-master-key` | *(HKDF fallback; recommended in prod)* | 32+ byte master key for row-bound ChaCha20-Poly1305 secret encryption at rest |
| `PANEL_LISTEN` | `--listen` | `0.0.0.0:8480` | HTTP bind address for the API and embedded Web UI |
| `COOKIE_SECURE` | `--cookie-secure` | `false` | Adds the `Secure` attribute to `HttpOnly; SameSite=Lax` session cookies |
| `LOGIN_RATE_LIMIT_PER_MIN` | `--login-rate-limit-per-min` | `30` | Maximum failed login attempts per `(IP, username)` per minute (`0` disables) |
| `PANEL_TRUSTED_PROXIES` | `--trusted-proxies` | *(empty)* | Comma-separated proxy IPs/CIDRs trusted for `X-Forwarded-For` / `X-Real-IP` |
| `ADMIN_USERNAME` | `--admin-username` | `admin` | Username created on initial bootstrap when no administrator exists |
| `ADMIN_PASSWORD` | `--admin-password` | *(random 24-char)* | Optional initial one-time password; logged once on first boot if omitted |
| `RADDY_BIN` | `--raddy-bin` | `raddy` | Local `raddy` binary path for offline profile validation (`/usr/local/bin/raddy` in Docker) |
| `RADDY_IMAGE` | *(env only)* | `ghcr.io/raddyserver/raddy:v0.6.1` | Raddy image tag written into generated node `compose.yaml` snippets |
| `AGENT_IMAGE` | *(env only)* | `ghcr.io/raddyserver/agent:v0.1.0-rc.9` | Agent image tag written into generated node `compose.yaml` snippets |
| `POLL_INTERVAL_SECS` | `--poll-interval-secs` | `10` | Background node telemetry and health polling interval in seconds |
| `METRICS_RETENTION_DAYS` | `--metrics-retention-days` | `14` | Historical `node_metrics` and 1-minute rollup retention window in days (`90d` minimum for hourly stats rollups) |
| *(CLI only)* | `--healthcheck` | `false` | Runs a one-shot HTTP probe against local `/api/v1/readyz` and exits `0` when healthy |

## Onboarding Nodes (3 Deployment Modes)

When you add a node in the Web UI (**Nodes → Add node**), the panel issues a pinned `NODE_CERT` and generates ready-to-run setup snippets across three tabs:

1. **Docker Compose (`compose.yaml`)**:
   - Runs `raddy` (`v0.6.1`) and `raddy-agent` (`v0.1.0-rc.9`) with `network_mode: host`, `pid: "service:raddy"` (for zero-root `SIGUSR1` reloads), and shared named volumes (`raddy_etc:/etc/raddy`, `raddy_data:/data`) communicating telemetry over a private Unix domain socket (`/etc/raddy/metrics.sock`).
2. **`agent.env`**:
   - Standalone environment file (`AGENT_PORT`, `NODE_CERT`, `RADDY_BIN`, `RADDY_CONFIG_PATH`) compatible with [`raddyserver/agent`'s `deploy/docker-compose.yml`](https://github.com/raddyserver/agent) (including `raddy-init` empty-volume bootstrap).
3. **`systemd (Linux)`**:
   - Provisions `/etc/raddy/agent.env` (`0600`, `raddy:raddy`) and `/etc/systemd/system/raddy-agent.service` running unprivileged as `User=raddy`, `Group=raddy` (`UMask=0027`, `ProtectSystem=strict`, `ReadWritePaths=/etc/raddy -/run/raddy`, `MemoryDenyWriteExecute=true`).
   - Harmonizes out of the box with `raddy.service` (`RuntimeDirectory=raddy`): `raddy-agent` automatically discovers `/etc/raddy/metrics.sock` and `/run/raddy/metrics.sock` without hardcoding `RADDY_METRICS_URL`.

**Node health states, address-free `NODE_CERT` & anytime Setup snippets**:
- **`online`**: Agent mTLS handshake succeeded and `raddy` Unix-socket metrics/health are active.
- **`degraded`**: Agent is reachable over mTLS, but `raddy` or its metrics socket is unreachable/unhealthy (highlighted with dedicated amber indicators on Overview and during node onboarding).
- **`offline`**: Agent mTLS endpoint is unreachable or failed certificate pin verification.
- `NODE_CERT` is cryptographically bound to the Panel Root CA and the node's exact SHA-256 fingerprint rather than its IP or hostname, so migrating a node to a new IP/DNS address or renaming it keeps mTLS online with zero agent changes.
- Open **Node → Setup** at any time to copy `compose.yaml`, `agent.env`, or `systemd` rendered with the node's current `agent_port` and `format`, or intentionally rotate `NODE_CERT` via **Rotate certificate** (`POST /api/v1/nodes/{id}/rotate-cert`).

## Profiles, `tls internal`, Global Variables & Node Groups (4-Layer Cascade)

Profiles support both **`Raddyfile`** and **`raddy.json`** formats and start with a minimal, immediately runnable template (`:80 { respond "Hello world from Raddy!" }`):

- **Unix socket site listeners, Native Layer 4 `tls_terminate` ACME & `tls internal` support**: Profiles can bind HTTP/HTTPS sites directly to Unix domain sockets (`unix//...`, `bind unix//...`, `proxy_protocol` — `raddy v0.6.1+`), use native Layer 4 ACME directives (`tls acme`, `tls <email@domain>`, `tls { dns cloudflare|hostup {{cf_token}} }`, `tls_alpn`, `{ layer4 { ... } }`, and JSON `"tls_acme": true` — `raddy v0.6.0+`) for automatic HTTP-01/DNS-01 certificate issuance and zero-drop hot auto-renewal on raw TCP/VLESS/Trojan TLS listeners, as well as built-in `tls internal` (`raddy v0.6.0-rc.14+`) alongside panel-managed self-signed and ACME certificates.
- **4-layer `{{var}}` cascade**: Template variables resolve deterministically in precedence order **`Global → Profile → Node Group → Node → Built-in`**, while preserving Raddy's single-brace runtime placeholders (`{client_ip}`, `{request_id}`).
  - **Global Variables (`Other → Global Variables`)**: Cluster-wide `{{key}}` defaults and encrypted write-only secrets (`is_secret`), automatically flagging dependent nodes as drifted when updated.
  - **Node Groups (`Other → Node Groups`)**: Color-coded environment/tier groups (e.g. `EU Edge`, `Relay Tier`) with shared plaintext and encrypted secret group variables, group filter pills on **Nodes**, and 1-click **Deploy group** (`POST /api/v1/node-groups/{id}/deploy`).
  - **Effective Variables & Placeholder Coverage**: Inspect resolved provenance and overridden layers per node (**Node → Configuration → Effective Variables** / `GET /api/v1/nodes/{id}/effective-vars`), and preview detected `{{var}}` placeholders against any Node Group directly inside the **Profiles** studio.
- **Built-in node variables**: `{{node.name}}`, `{{node.host}}`, `{{node.region}}`, and `{{node.group}}` expand automatically (`node.name` and `node.region` enforce strict identifier validation to prevent directive injection).
- **Format-aware rendering**: In `Raddyfile` mode, variables substitute directly; in `raddy.json` mode, values inside `"..."` are JSON-escaped while standalone `"{{port}}"` / `{{port}}` tokens render valid JSON primitives or quoted strings consistently across the Rust backend, Web UI preview, and offline validator.
- **Unified Search (`⌘K` Command Palette)**: Press `⌘K` / `Ctrl+K` from anywhere to jump to sections, Node Groups, Nodes (searchable by group name and description), Profiles, Global Variables, Files, or Certificates with bilingual English/Russian keyword matching and direct jump-to-edit.

## Statistics & Historical Analytics

Open **Statistics** in the top navigation capsule (or click **Open in Statistics** from any node drawer) for real-time (`Live 5s`) and historical analytics powered by `raddy v0.6.0-rc.15+` per-site/L4 telemetry and persistent PostgreSQL rollups:

- **4 analytics views**: **Overview** (fleet RPS by `2xx`/`3xx`/`4xx`/`5xx`, inbound/outbound bandwidth, `p50`/`p95`/`p99` latency, CPU/RAM utilization, top sites & nodes), **Nodes & Groups** (group rollup cards and sortable per-node performance table), **Sites** (searchable per-domain leaderboard with TLS certificate expiry badges and interactive **Site Detail Drawer** showing per-node traffic split), and **Layer 4 & Security** (WAF blocks/detections, 429 rate limits, H2C/TCP upstream connection pool hit rate, static cache hit rate, L4 SNI stream routes, and EWMA backend health).
- **Flexible Time Range Picker & Searchable Selectors**: Filter by searchable **Node Group** or **Node** dropdowns across 13 quick presets (`5m`..`90d`), custom `<N>m|h|d` durations (`1m`..`90d`), calendar shortcuts (`Today`, `Yesterday`, `This week`, `This month`), custom absolute date/time windows (`from` / `to`), and `‹` / `›` time-shift controls with automatic `'1m'` (`14d` retention) / `'1h'` (`90d` retention) bucket granularity.

## Managed Files & Offline TLS Validation

Store shared configuration assets once under **Files** and attach them to any subset of nodes:

- **5 file kinds**: `snippet`, `cidr_list` (`trusted_proxies_file` / `remote_ip_file`), `waf_rules`, `tls_cert`, and `tls_key` (automatically inferred from `.key`/`.crt`/`.pem`/`.rules` extensions and PEM headers).
- **Config-relative paths**: Files are deployed atomically into `managed/<rel_path>` relative to the node's config directory (`0644` for regular files, `0600` for `is_secret` files). Detaching a file from a node removes it cleanly on the next deploy (`RENAME_EXCHANGE` clean-slate directory swap on the agent).
- **Zero-exposure offline TLS validation**: `POST /api/v1/templates/validate` runs `raddy validate` in an isolated `0700` temporary directory, extracting SANs from public `tls_cert` / ACME records and staging a freshly generated throwaway `(dummy_cert, dummy_key)` pair so `tls managed/...` directives validate accurately without ever decrypting real private keys.

## Fleet Drift, Diff Preview, Revisions & Managed Certificates (Self-Signed + ACME)

- **3-dimension drift tracking**: Nodes are marked **Drifted** whenever:
  - `disk`: Live on-disk config SHA-256 on the node differs from the last deployed revision (e.g. an unauthorized manual edit on the server).
  - `config`: Profile body, format, or node variables changed since the last deploy.
  - `files`: Attached managed files or issued certificates were added, edited, renewed, or detached.
- **Live Config Diff Preview & 1-Click Sync**: Open **Node → Configuration → Diff preview** to inspect the exact `+` / `-` unified diff against the node's live on-disk config, then deploy individually or click **Sync drifted** on Overview / Nodes to bring the entire fleet back into sync. Every deployment records an immutable revision enabling 1-click rollback.
- **Self-Signed Certificates (Zero Provider Required)**: Generate ECDSA P-256 end-entity TLS certificates (`BasicConstraints: CA:FALSE`, `DigitalSignature`, `ExtendedKeyUsage: ServerAuth`) instantaneously with zero external DNS/ACME accounts — supporting DNS names, `*.wildcard` SANs, internal single-label hostnames (`localhost`), IPv4/IPv6 addresses (`10.0.0.5`, `::1`), configurable validity (`30d` / `90d` / `365d` / `3650d` / custom), manual re-issuance, background auto-renewal, and automatic push to `managed/certs/<name>.{crt,key}` on attached nodes.
- **ACME DNS-01 Certificates (Cloudflare)**: Configure encrypted Cloudflare API tokens (with live zone verification), issue and auto-renew production or staging wildcard/SAN certificates, and push `.crt` (`0644`) / `.key` (`0600`) bundles directly to `managed/certs/<name>.{crt,key}` on attached nodes.

## Native Model Context Protocol (MCP) Server & Scoped API Tokens

Raddy Panel includes a native **Model Context Protocol** server supporting both **Streamable HTTP** (`POST/GET/DELETE /api/v1/mcp`, alias `/mcp`, protocol versions `2025-06-18`, `2025-03-26`, and `2024-11-05`) and a local **`stdio` CLI bridge** (`raddy-panel mcp`).

### 1. Create a Scoped `rpk_` Token

Open **Other → API & MCP** in the top navigation capsule (or press `⌘K` / `Ctrl+K` → **API & MCP**):

- **`Read-only` (`read`)**: Grants read-only access to **20** observability, cascade-inspection, and offline-validation tools (`dashboard_summary`, `get_stats_overview`, `get_node_stats`, `get_site_stats`, `list_nodes`, `get_node`, `get_node_metrics`, `get_node_live_config`, `get_node_diff`, `get_node_effective_vars`, `list_node_deployments`, `list_profiles`, `get_profile`, `validate_template`, `list_files`, `list_certificates`, `list_acme_providers`, `list_global_vars`, `list_node_groups`, `pki_status`), built-in resources (`raddy://fleet/summary`, `raddy://syntax/reference`, `raddy://nodes/{node_id}`, `raddy://profiles/{profile_id}`), and prompts (`diagnose-fleet`, `author-and-deploy-profile`). All mutating tools are strictly rejected.
- **`Admin` (`admin`)**: Adds **23** fleet, cascade, and certificate management tools (`poll_node`, `create_node`, `update_node`, `delete_node`, `create_profile`, `update_profile`, `delete_profile`, `upsert_file`, `delete_file`, `create_self_signed_certificate`, `create_acme_certificate`, `renew_certificate`, `delete_certificate`, `deploy_node`, `sync_drifted_nodes`, `reload_node`, `rollback_node_deployment`, `set_global_var`, `delete_global_var`, `create_node_group`, `update_node_group`, `delete_node_group`, `deploy_node_group`) — **43 tools** in total.
- **Least-privilege isolation**: Only the SHA-256 hash (`token_sha256`) is stored in PostgreSQL; the plaintext `rpk_<64-hex>` token is shown once on creation. Neither `read` nor `admin` tokens can access `/api/v1/tokens`, change admin passwords, rotate PKI/node certificates, read `/api/v1/nodes/{id}/setup`, or decrypt `is_secret` files, secret Global / Node Group variables, TLS private keys, Cloudflare tokens, or `NODE_CERT` keys.

### 2. Connect AI Clients

- **Antigravity (`mcp_config.json` — Streamable HTTP)**:
  ```json
  {
    "mcpServers": {
      "raddy-panel": {
        "serverUrl": "https://panel.example.com/api/v1/mcp",
        "headers": {
          "Authorization": "Bearer rpk_<your_token>"
        }
      }
    }
  }
  ```
- **Cursor / Claude Desktop (`stdio` bridge via `raddy-panel mcp`)**:
  ```json
  {
    "mcpServers": {
      "raddy-panel": {
        "command": "raddy-panel",
        "args": ["mcp"],
        "env": {
          "PANEL_URL": "https://panel.example.com",
          "PANEL_API_TOKEN": "rpk_<your_token>"
        }
      }
    }
  }
  ```
  *(Pass `--ca-cert /path/to/ca.crt` or `PANEL_CA_CERT` when connecting to a panel served with a private/internal CA, or `--insecure` for local development.)*
- **Claude Code CLI**:
  ```sh
  claude mcp add --transport http raddy-panel https://panel.example.com/api/v1/mcp \
    --header "Authorization: Bearer rpk_<your_token>"
  ```

## Health, Readiness & PKI Operations

- `GET /api/v1/healthz` — Unauthenticated liveness probe returning `{"ok": true, "version": "0.1.0-rc.13", "git_commit": "..."}`.
- `GET /api/v1/readyz` — Unauthenticated readiness probe verifying PostgreSQL connectivity (`SELECT 1` with 3s timeout) and `panel_pki` CA/client certificate validity (`200 OK` or `503 Service Unavailable`).
- `GET /api/v1/pki/status` — Authenticated summary of Root CA and mTLS client certificate fingerprints and remaining lifetimes.
- `POST /api/v1/pki/rotate-client-cert` — Issues a fresh CA-signed mTLS client certificate and hot-swaps the active `AgentClient` with zero downtime.

## Interactive Demo Mode & Building from Source

Build a standalone static preview of the entire Web UI (with a full in-browser mock API supporting drift detection, Diff Preview, 1-click Sync Drifted, 3-tab snippets, and secret guards — no backend required):

```sh
cd web
npm ci
npm run build:demo
# Static bundle is emitted to web/dist-demo/
```

Build the production single-binary control plane from source (Rust `1.94+` and Node.js `22+`):

```sh
cd web
npm ci
npm run build
cd ..
cargo build --release --locked
./target/release/raddy-panel --version
```
