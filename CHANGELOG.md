# Changelog

All notable changes to Raddy Panel are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0-rc.13] - 2026-12-23

### Added

- **Persistent Drag-and-Drop Reordering for Nodes (`migrations/0014_nodes_sort_order.sql`, `src/models.rs`, `src/api.rs`, `src/mcp.rs`, `src/stats.rs`, `web/src/components/useSortableGrid.ts`, `web/src/pages/NodesPage.tsx`, `web/src/App.tsx`, `web/src/api.ts`, `web/src/demoApi.ts`, `web/src/i18n.tsx`)**:
  - Added `nodes.sort_order` (`idx_nodes_sort_order`) and `PUT /api/v1/nodes/reorder` (`node.reorder` audit log), appending newly enrolled nodes at `MAX(sort_order) + 1` and ordering fleet queries (`list_nodes`, `dashboard`, `sync_drifted_nodes`, profile/group deploys, certificate pushes, MCP node resources, and statistics queries) by `sort_order ASC, name ASC`.
  - Added `useSortableGrid` and `<GripVertical>` drag handles across all three **Nodes** views (**Cards** 2-column grid with hysteresis deadband, **Rows**, and **Table**) with viewport auto-scroll, `Escape` cancel, `Alt + Arrow` keyboard reordering, mobile touch-scroll safety (touch drag restricted to `<GripVertical>` handles), in-place reordering within active Node Group filter pills, and optimistic live-poll race protection in `App.tsx`.

**Full Changelog**: https://github.com/raddyserver/panel/compare/v0.1.0-rc.12...v0.1.0-rc.13

## [0.1.0-rc.12] - 2026-12-23

### Changed

- **Bundled stable `raddy v0.6.0` validator & node image defaults (`Dockerfile`, `src/api.rs`, `src/mcp.rs`, `deploy/`, `web/src/demoApi.ts`, `README.md`, `README.ru.md`)**:
  - Updated the bundled offline validator inside `ghcr.io/raddyserver/panel:v0.1.0-rc.12` / `raddyserver/panel:v0.1.0-rc.12` and the default `RADDY_IMAGE` written into generated node `compose.yaml` snippets to stable `ghcr.io/raddyserver/raddy:v0.6.0`.
- **Nodes list cleanup (`web/src/pages/NodesPage.tsx`, `README.md`, `README.ru.md`)**:
  - Removed the redundant quick **Setup / Config** icon button and overflow item from the general nodes list (Cards, Rows, and Table views), leaving the dedicated **Setup** tab inside the node drawer.

### Fixed

- **Statistics time-series rollover, boundary-splitting & multi-node staggered poll normalization (`src/stats.rs`, `src/poller.rs`)**:
  - Persisted rollup buckets (`record_poll_rollups`) before advancing `nodes.last_seen_at`, eliminating the brief read race between node timestamps and bucket rows.
  - Added `split_batch_for_granularity` to proportionally distribute boundary-straddling poll deltas across overlapped `1m`/`1h` buckets with exact integer counter conservation (`sum(parts) == total`) and final-bucket gauge isolation.
  - Added `build_aligned_series_points` to compute tail-bucket rates per node against each fresh node's actual polled coverage (`min(last_seen_at, ep_end) - ep`) with live-rate fallback on newly opened buckets before a node's first poll lands, eliminating `0 bps` cliff drops at minute/hour rollovers, early-poll spikes, and mid-interval dips while still reporting `0` for offline/stale nodes.
- **Global Variables live sync, Studio `Variables` visibility & `GlobalVarsModal` draft safety (`web/src/App.tsx`, `web/src/pages/ProfilesPage.tsx`, `web/src/components/modals/GlobalVarsModal.tsx`, `web/src/components/modals/NodeGroupsModal.tsx`, `web/src/i18n.tsx`)**:
  - Added `api.listGlobalVars()` to `refreshLive` so cluster Global Variables stay live-synced every 5s and on tab focus alongside Node Groups.
  - Excluded Global- and Group-covered placeholders from `missingTemplateVars` on `ProfilesPage`, added a **Global Variables** card in the Profile Studio `Variables` tab, wired clicking unresolved placeholder badges to open `GlobalVarsModal` pre-filled with the key, auto-stripped `{`/`}` when pasting `{{key}}` into variable key inputs, and auto-saved valid pending drafts when clicking **Done** in `GlobalVarsModal`.

**Full Changelog**: https://github.com/raddyserver/panel/compare/v0.1.0-rc.11...v0.1.0-rc.12

## [0.1.0-rc.11] - 2026-12-23

### Added

- **Layer 4 UDP (`udp://`), QUIC SNI (`quic://`), Port Ranges & Wildcard ACME Deduplication (`Dockerfile`, `src/acme.rs`, `src/mcp.rs`, `web/src/components/CodeEditor.tsx`, `web/src/components/CodeEditorImpl.tsx`, `web/src/demoApi.ts`)**:
  - Bundled `raddy v0.6.0-rc.17` into `ghcr.io/raddyserver/panel:v0.1.0-rc.11` (and mirrored multi-arch images to Docker Hub `raddyserver/panel:v0.1.0-rc.11`) for offline validation of `udp://`, `quic://`, `:start-end` port ranges (`{port}`), and native Layer 4 ACME directives.
  - Added `prune_wildcard_redundant_domains` in `issue_certificate_dns01` so `*.example.com` automatically deduplicates single-label subdomains (`sub.example.com`) while preserving apex (`example.com`) and multi-level subdomains.
  - Upgraded the `Raddyfile` CodeMirror studio with `udp://`, `quic://`, port-range, and `{port}` / `{{var}}`-inside-URI syntax highlighting, `@codemirror/autocomplete` completions (`{{var}}` cascade keys, `{port}` / `{client_ip}`, `managed/...` paths, and directives), `@codemirror/lint` inline error diagnostics, expandable validation output, and lazy `React.lazy` chunk splitting (`codemirror-*.js` is no longer preloaded on non-editor views).
  - Expanded MCP `raddy://syntax/reference`, server instructions, and `author-and-deploy-profile` with `udp://`, `quic://`, port-range (`{port}`), and wildcard ACME examples, and debounced `api_tokens.last_used_at` writes.
- **Security, PKI & Admin Account Hardening (`src/pki.rs`, `src/api.rs`, `src/lib.rs`, `SECURITY.md`)**:
  - Added `POST /api/v1/auth/change-password` with current-password Argon2id verification, `token_version` increment (revoking prior sessions), and fresh session cookie issuance.
  - Encrypted `panel_pki` Root CA and mTLS client private keys at rest when `PANEL_MASTER_KEY` is set (transparently upgrading plaintext rows and preserving encryption across `rotate-client-cert`), added RFC 5280 Authority Key Identifier (`AKI`) & `ExplicitNoCa` extensions across generated PKI certificates, surfaced `< 30d` node mTLS `NODE_CERT` expiries in `dashboard.expiring_certs`, and guarded local `raddy validate` subprocess concurrency.
  - Hardened `rollback_revision` (syncing `nodes.override_body` on custom-config nodes to prevent phantom post-rollback drift) and `push_certificate_to_nodes` (preferring each node's active `'applied'` revision when config drift exists so background ACME renewals never deploy un-reviewed template drafts or overwrite rollbacks).

### Changed

- **High-scale Port-Range Rollups, Retention & UX Polish (`migrations/0013_udp_drops_and_site_node_index.sql`, `src/stats.rs`, `src/poller.rs`, `src/agent_client.rs`, `web/src/**`)**:
  - Added `udp_sessions_dropped` telemetry & `idx_stats_site_node_lookup`, batched `record_poll_rollups` via single-query PostgreSQL `UNNEST` with zero-delta idle filtering, pushed `kind = 'stream'` aggregation down into SQL `GROUP BY`, excluded `udp://`/`quic://` from HTTP site discovery, and pruned old `node_metrics`, `audit_logs`, and non-active `config_revisions`.
  - Raised `agent_client` response cap to `18 MiB` and `deploy`/`reload` timeout to `95s` to match `raddy-agent v0.1.0-rc.9`, and configured generated node `compose.yaml` snippets with `ulimits.nofile = 1,000,000` (`soft`/`hard`) and `json-file` log rotation (`max-size: "10m"`, `max-file: "3"`).
  - Restricted touch drag initiation to `<GripVertical>` handles so mobile/tablet sidebars scroll natively, made `EditNodeModal` dirty diff previews reactive to live variable/override edits, aligned live oscilloscope scroll duration (`5100ms`) with the `5s` polling interval, fixed empty-string node variable override previews in `computeClientEffectiveVars`, added a Mist Glass `ErrorBoundary` and `StatisticsPage` load-error retry state, and aligned documentation with `ChaCha20-Poly1305` encryption at rest.

**Full Changelog**: https://github.com/raddyserver/panel/compare/v0.1.0-rc.10...v0.1.0-rc.11

## [0.1.0-rc.10] - 2026-12-22

### Added

- **Native Layer 4 `tls_terminate` ACME Support & MCP Syntax Reference (`Dockerfile`, `src/mcp.rs`, `web/src/components/CodeEditor.tsx`, `web/src/demoApi.ts`)**:
  - Bundled `raddy v0.6.0-rc.16` into `ghcr.io/raddyserver/panel:v0.1.0-rc.10` so `POST /api/v1/templates/validate` (`Profiles → Validate` and MCP `validate_template`) natively validates Layer 4 `tls_terminate` ACME directives offline (`tls acme`, `tls <email@domain>`, `tls force_automate`, `tls { dns cloudflare|hostup [token]; email <addr>; ca <url>; protocols tls1.2 tls1.3 }`, `tls_alpn`, `{ layer4 { ... } }`, and JSON `"type": "tls_terminate"` with `"tls_acme": true` & `"dns_provider"`) with zero network calls or secret leakage when combined with secret Global / Node Group variables (`{{cf_token}}`).
  - Expanded the built-in MCP `raddy://syntax/reference` resource with complete Layer 4 `tls_terminate` ACME HTTP-01, Cloudflare/HostUp DNS-01 wildcard, `layer4` block, shared `:443` muxing, JSON `"tls_acme"`, and 4-layer `{{var}}` cascade examples.
  - Updated the `Raddyfile` CodeMirror syntax highlighter (`CodeEditor.tsx`) for `tls://` / `tcp://` listener blocks and L4 ACME keywords (`layer4`, `tls_alpn`, `acme`, `dns`, `cloudflare`, `hostup`, `acme_dns`, `issuer`, `ca`, `email`, `protocols`, `force_automate`, `on_demand`), and updated Demo Mode `validateTemplate` to count `tls://` listeners as L4 streams.

### Changed

- **Ecosystem image defaults (`Dockerfile`, `src/api.rs`, `deploy/docker-compose.yml`, `deploy/.env.example`, `web/src/demoApi.ts`, `README.md`, `README.ru.md`)**:
  - Updated bundled validator and default generated node images to `ghcr.io/raddyserver/raddy:v0.6.0-rc.16` and `ghcr.io/raddyserver/agent:v0.1.0-rc.8`.

**Full Changelog**: https://github.com/raddyserver/panel/compare/v0.1.0-rc.9...v0.1.0-rc.10

## [0.1.0-rc.9] - 2026-12-21

### Added

- **Global Variables & Node Groups — 4-layer configuration cascade (`migrations/0011_global_vars_and_node_groups.sql`, `src/api.rs`, `src/template.rs`, `web/src/cascade.ts`, `web/src/components/CascadeUi.tsx`, `web/src/components/modals/GlobalVarsModal.tsx`, `web/src/components/modals/NodeGroupsModal.tsx`)**:
  - Added deterministic 4-layer `{{var}}` variable resolution (`Global -> Profile -> Node Group -> Node -> Built-ins` including `{{node.group}}`) across config rendering, fleet drift detection, offline profile validation, and live diff previews.
  - Added **Global Variables** (`GET/PUT/DELETE /api/v1/global-vars`) and **Node Groups** (`GET/POST /api/v1/node-groups`, `PATCH/DELETE /api/v1/node-groups/{id}`, `POST /api/v1/node-groups/{id}/deploy`, and `GET /api/v1/nodes/{id}/effective-vars`) under **Other → Global Variables / Node Groups**, with row-bound HKDF-SHA256 + AES-256-GCM encrypted write-only secrets (`global_var:{key}` and `node_group_var:{group_id}:{key}`) that are masked (`••••••••`) across all API responses, MCP outputs, rendered previews, unified diffs, and stored `config_revisions` history.
  - Added color-coded Node Group filter pills & 1-click **Deploy group** on **Nodes**, an **Effective Variables** cascade inspector showing active layer provenance and overridden layers on **Create / Edit Node**, and detected `{{var}}` placeholder coverage badges + group validation preview on **Profiles**.
- **Statistics & Historical Analytics (`migrations/0012_statistics_rollups.sql`, `src/stats.rs`, `src/poller.rs`, `web/src/pages/StatisticsPage.tsx`)**:
  - Added persistent PostgreSQL 1-minute (`14-day` retention) and 1-hour (`90-day` retention) rollup tables (`stats_node_buckets` and `stats_site_buckets`) populated from `raddy v0.6.0-rc.15` per-site/per-L4-stream telemetry and HTTP byte counters (`http_bytes_{in,out}_total`) using restart-safe monotonic counter deltas (`reload_epoch` / `since_reload_seconds` aware).
  - Added `GET /api/v1/stats/overview`, `GET /api/v1/stats/nodes/{id}`, and `GET /api/v1/stats/sites` powering the new top-level **Statistics** (`Статистика`) page across four tabs (**Overview**, **Nodes & Groups**, **Sites** with interactive **Site Detail Drawer**, and **Layer 4 & Security** covering WAF blocks, 429 rate limits, H2C/TCP upstream pool hit rate, static cache hit rate, and L4 EWMA backend health).
  - Added Mist Glass portal-rendered searchable **Node** and **Node Group** selector dropdowns and a Grafana-style **Time Range Picker** supporting 13 quick presets (`5m`..`90d`), custom `<N>m|h|d` relative durations (`1m`..`90d`), calendar shortcuts (`Today`, `Yesterday`, `This week`, `This month`), custom absolute date/time ranges, `‹` / `›` window-shift arrows, auto-selected `'1m'` / `'1h'` bucket granularity, and auto-paused `Historical` mode with 1-click `Back to Live 5s`.
- **Unified Node Groups & Global Variables Search (`web/src/components/CommandPalette.tsx`, `web/src/pages/NodesPage.tsx`, `web/src/components/modals/NodeGroupsModal.tsx`, `web/src/components/CascadeUi.tsx`)**:
  - Indexed Node Groups and Global Variables directly in the `⌘K` Command Palette with multi-token matching, bilingual English/Russian keywords (regardless of active UI locale), member-node group enrichment, zero secret-value exposure, and direct click/Enter jump-to-edit in `NodeGroupsModal` / `GlobalVarsModal`.
  - Added multi-token group/description/host search and a cross-group filter hint (`Show all groups`) on **Nodes**, plus in-place search inputs and `ArrowUp`/`ArrowDown`/`Enter` keyboard navigation across `NodeGroupsModal`, `StatsGroupDropdown`, `StatsNodeDropdown`, and `NodeGroupDropdown`.
- **Expanded 43-tool Native MCP Server (`src/mcp.rs`)**:
  - Added 12 new MCP tools (`6` `read`+`admin` tools: `list_global_vars`, `list_node_groups`, `get_node_effective_vars`, `get_stats_overview`, `get_node_stats`, `get_site_stats`; and `6` `admin`-only tools: `set_global_var`, `delete_global_var`, `create_node_group`, `update_node_group`, `delete_node_group`, `deploy_node_group`), bringing the catalog to **43 tools** (`20` read-only + `23` admin) with full flexible time-window (`range`, `from`, `to`, `granularity`) support.

### Changed

- **Ecosystem image defaults (`Dockerfile`, `src/api.rs`, `deploy/docker-compose.yml`, `deploy/.env.example`, `web/src/demoApi.ts`)**:
  - Updated bundled validator and default generated node images to `ghcr.io/raddyserver/raddy:v0.6.0-rc.15` and `ghcr.io/raddyserver/agent:v0.1.0-rc.7`, with complete English/Russian localization and standalone Demo Mode (`VITE_DEMO_MODE=true`) parity.

**Full Changelog**: https://github.com/raddyserver/panel/compare/v0.1.0-rc.8...v0.1.0-rc.9

## [0.1.0-rc.8] - 2026-12-20

### Changed

- **Top navigation `Other` (`Другое`) dropdown menu (`web/src/components/TopNav.tsx`, `web/src/App.tsx`, `web/src/i18n.tsx`)**:
  - Replaced the standalone right-bar **API & MCP** button with an extensible **`Other` (`Другое`)** dropdown trigger inside the Floating Capsule Nav (`Overview` | `Nodes` | `Profiles` | `Files` | `Certificates` | `Other ▾`), keeping the right utility bar focused on `Search (⌘K)`, panel version, and `Sign out`.
  - Rendered the Mist Glass dropdown via a viewport-clamped `createPortal(..., document.body)` menu anchored to `getBoundingClientRect()` (updating on `resize` and captured `scroll`) so `<nav class="overflow-x-auto">` horizontal mobile scrolling never clips the menu across desktop or mobile viewports, with full keyboard/focus management (`aria-haspopup="menu"`, `aria-expanded`, `role="menu"` / `role="menuitem"`, `ArrowUp`/`ArrowDown`, `Escape` focus restoration, and outside-click dismissal).

## [0.1.0-rc.7] - 2026-12-20

### Added

- **Native Model Context Protocol (MCP) server — Streamable HTTP & `stdio` CLI bridge (`src/mcp.rs`, `src/config.rs`, `src/main.rs`)**:
  - Added native Streamable HTTP MCP endpoints (`POST`, `GET`, and `DELETE` on `/api/v1/mcp` and `/mcp`) compatible with MCP protocol versions `2025-06-18`, `2025-03-26`, and `2024-11-05` (`202 Accepted` empty-body notification handling, stateless `Mcp-Session-Id` echo, `405` on `GET`, `204` on `DELETE`, bounded `2 MiB` payloads, and JSON-RPC batching up to `32` messages).
  - Added 31 MCP tools with full JSON Schema validation and MCP tool annotations (`14` `read`+`admin` tools: `dashboard_summary`, `list_nodes`, `get_node`, `get_node_metrics`, `get_node_live_config`, `get_node_diff`, `list_node_deployments`, `list_profiles`, `get_profile`, `validate_template`, `list_files`, `list_certificates`, `list_acme_providers`, `pki_status`; and `17` `admin`-only tools: `poll_node`, `create_node`, `update_node`, `delete_node`, `create_profile`, `update_profile`, `delete_profile`, `upsert_file`, `delete_file`, `create_self_signed_certificate`, `create_acme_certificate`, `renew_certificate`, `delete_certificate`, `deploy_node`, `sync_drifted_nodes`, `reload_node`, `rollback_node_deployment`).
  - Added built-in MCP resources (`raddy://fleet/summary`, `raddy://syntax/reference`, and URI templates `raddy://nodes/{node_id}` & `raddy://profiles/{profile_id}`) and operational workflow prompts (`diagnose-fleet`, `author-and-deploy-profile`).
  - Added `raddy-panel mcp` local `stdio` CLI subcommand (`PANEL_URL`, `PANEL_API_TOKEN`, `--url`, `--token`, `--ca-cert`, `--insecure`) forwarding newline-delimited JSON-RPC 2.0 over HTTP/HTTPS with zero `stdout` log pollution.
- **Scoped `rpk_` API / MCP tokens & `API & MCP` Web UI drawer (`migrations/0010_api_tokens.sql`, `src/auth.rs`, `src/api.rs`, `web/src/components/modals/ApiMcpModal.tsx`, `web/src/components/TopNav.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/demoApi.ts`)**:
  - Added `api_tokens` table storing SHA-256 token hashes (`token_sha256`), display prefixes (`rpk_xxxxxxxx`), scopes (`read` | `admin`), `last_used_at`, and optional `expires_at`, managed exclusively by interactive admin sessions via `GET /api/v1/tokens`, `POST /api/v1/tokens`, and `DELETE /api/v1/tokens/{id}`.
  - Added the **API & MCP** drawer (accessible from the top navigation bar and `⌘K` Command Palette) with one-time `rpk_...` token reveal, active token management, ready-to-copy client snippets for **Antigravity**, **Cursor / Claude Desktop**, and **Claude Code CLI**, English/Russian translations, and full Demo Mode parity.

### Security

- **Least-privilege MCP token isolation & secret non-exfiltration (`src/auth.rs`, `src/mcp.rs`, `src/api.rs`)**:
  - Restricted `rpk_` bearer tokens strictly to `/api/v1/mcp` (`/mcp`) with failed-attempt rate limiting; `rpk_` tokens are rejected (`401 Unauthorized`) on `/api/v1/tokens`, `/api/v1/auth/*`, `/api/v1/pki/*`, `/api/v1/nodes/{id}/rotate-cert`, and `/api/v1/nodes/{id}/setup`.
  - Enforced strict scope gating (`read` tokens rejected with JSON-RPC `-32003` before any mutating tool executes) and stripped `NODE_CERT` private keys from `create_node` MCP output while preserving `is_secret` write-only redaction and downgrade protection.

## [0.1.0-rc.6] - 2026-12-20

### Added

- **Provider-free Self-Signed TLS certificates (`migrations/0009_self_signed_and_node_setup.sql`, `src/pki.rs`, `src/acme.rs`, `src/api.rs`, `web/src/pages/CertificatesPage.tsx`)**:
  - Added `mode` (`'self_signed'` | `'acme'`) and `validity_days` (`1..=36500`, default `365`) on `certificates`, enabling instant ECDSA P-256 end-entity certificate issuance (`BasicConstraints: critical, CA:FALSE`, `DigitalSignature`, `ExtendedKeyUsage: ServerAuth`) with zero external DNS or ACME providers configured.
  - Added SAN support for DNS domains, `*.wildcard` domains, single-label internal hostnames (`localhost`), IPv4 addresses, and IPv6 addresses, alongside manual re-issuance, automatic background renewal when `auto_renew = true`, and automatic push to `managed/certs/<name>.{crt,key}` on attached nodes.
- **Anytime node `Setup` snippets viewer (`migrations/0009_self_signed_and_node_setup.sql`, `src/api.rs`, `web/src/components/modals/EditNodeModal.tsx`, `web/src/pages/NodesPage.tsx`)**:
  - Encrypted each node's `NODE_CERT` bundle at rest (`nodes.node_cert_enc`, row-bound AES-256-GCM AAD `node_cert:{id}`) and exposed `GET /api/v1/nodes/{id}/setup` returning dynamically rendered **Docker Compose** (`compose.yaml`), **`agent.env`**, and **`systemd (Linux)`** setup snippets reflecting the node's current `agent_port` and `format` (with a 1-click **Generate / Rotate certificate** prompt for pre-`0.1.0-rc.6` nodes).
  - Added a dedicated **Setup** (`Установка`) tab in the node drawer and a quick-open **Setup / Config** action across all node list views.

### Changed

- **Address- and name-independent `NODE_CERT` mTLS pinning (`src/pki.rs`, `src/agent_client.rs`, `src/api.rs`)**:
  - Decoupled `PanelPki::issue_node_cert` from `node.name` and `node.host` (`CN = "raddy-node"`, `SAN = DnsName("raddy-agent.internal")`) while `PinnedServerCertVerifier` continues enforcing cryptographic chain verification against the Panel Root CA, validity timestamps, `ExtendedKeyUsage::ServerAuth`, and exact per-node SHA-256 fingerprint pinning (remaining backward-compatible with pre-`0.1.0-rc.6` node certificates).
  - Updating a node's `host`, `name`, `agent_port`, `region`, or `format` via `PATCH /api/v1/nodes/{id}` no longer invalidates or reissues `NODE_CERT`; intentional certificate rotation remains available via `POST /api/v1/nodes/{id}/rotate-cert`.
- **Minimal starter profile template & `tls internal` ecosystem alignment (`src/api.rs`, `web/src/pages/ProfilesPage.tsx`, `web/src/demoApi.ts`, `Dockerfile`, `deploy/docker-compose.yml`)**:
  - Simplified the default starter profile template to `:80 {\n    respond "Hello world from Raddy!"\n}` (and JSON equivalent `{"sites":[{"hosts":["*"],"tls":false,"responses":[{"body":"Hello world from Raddy!"}]}]}`).
  - Updated bundled validator and generated node images to `ghcr.io/raddyserver/raddy:v0.6.0-rc.14` (supporting Caddy-style `tls internal`) and `ghcr.io/raddyserver/agent:v0.1.0-rc.6`, with full English/Russian localization and Demo Mode (`VITE_DEMO_MODE=true`) parity.

## [0.1.0-rc.5] - 2026-12-20

### Added

- **Fleet drift engine, live Config Diff Preview & 1-click Sync Drifted (`migrations/0008_deploy_bundle_tracking.sql`, `src/api.rs`, `src/template.rs`, `web/src/components/modals/EditNodeModal.tsx`, `web/src/pages/HomePage.tsx`, `web/src/pages/NodesPage.tsx`)**:
  - Added `nodes.last_deployed_files_sha256` migration and `FleetDriftContext` continuously evaluating desired rendered config SHA-256, canonical attached managed-file + issued-certificate bundle SHA-256, and live on-disk agent config SHA-256 (`drifted`, `drift_reasons`: `disk`, `config`, `files`).
  - Added `GET /api/v1/nodes/{id}/diff` and an interactive **Diff preview** view in the node drawer (`Configuration` tab) comparing the live on-disk node configuration (or last applied revision) against the desired rendered configuration with `+N` / `-M` line counts and file-bundle change indicators.
  - Added `POST /api/v1/nodes/sync-drifted` and a 1-click **Sync drifted** fleet action on the Overview and Nodes pages to validate and deploy desired configs and file bundles across all drifted enabled nodes concurrently.
- **Health, readiness, PKI lifecycle endpoints & container self-probe (`src/main.rs`, `src/config.rs`, `src/pki.rs`, `src/api.rs`, `Dockerfile`, `deploy/docker-compose.yml`)**:
  - Added `GET /api/v1/healthz` (liveness, `version`, `git_commit`) and `GET /api/v1/readyz` (PostgreSQL `SELECT 1` probe + `panel_pki` CA/client certificate validity check, returning `200` or `503`).
  - Added `raddy-panel --healthcheck` one-shot CLI readiness probe (runs without `DATABASE_URL`) wired into `Dockerfile` `HEALTHCHECK` and `deploy/docker-compose.yml`.
  - Added `GET /api/v1/pki/status`, automatic `< 30 days` `panel_pki` client certificate renewal on startup, and zero-downtime `POST /api/v1/pki/rotate-client-cert` hot-swapping the live mTLS `AgentClient` without restarting panel or node agents.
- **3-tab node setup snippets & automatic host-change certificate reissuance (`src/api.rs`, `web/src/components/modals/CreateNodeModal.tsx`, `web/src/components/modals/EditNodeModal.tsx`)**:
  - Added a 3-tab setup switcher (**Docker Compose** `compose.yaml` | **`agent.env`** | **`systemd (Linux)`**) aligned with `raddy.service` and `raddy-agent.service` running under `User=raddy` (`UMask=0027`, `ProtectSystem=strict`, automatic `/etc/raddy/metrics.sock` & `/run/raddy/metrics.sock` discovery).
  - Updating a node's `host` via `PATCH /api/v1/nodes/{id}` now automatically reissues a SAN-matching `NODE_CERT`, updates `cert_sha256`, evicts the old pin, and returns fresh setup snippets (`cert_reissued: true`).
- **Profile & managed-file drag-and-drop ordering (`migrations/0007_sort_order.sql`, `src/api.rs`, `web/src/components/useSortableList.ts`)**:
  - Added persistent custom sort ordering (`PUT /api/v1/templates/reorder` and `PUT /api/v1/files/reorder`) for profiles and managed files.
- **Build provenance & fresh Cargo ergonomics (`build.rs`, `src/config.rs`, `Dockerfile`, `.github/workflows/release.yml`)**:
  - Embedded git short SHA into `raddy-panel --version` (`raddy-panel 0.1.0-rc.5 (<sha>)`), `/api/v1/healthz`, `/api/v1/readyz`, and `/api/v1/auth/status`, and auto-created a placeholder `web/dist/index.html` in `build.rs` so `cargo check` / `clippy` / `test` work cleanly before building the frontend.

### Changed

- **Multi-arch Docker packaging & ecosystem defaults (`Dockerfile`, `.dockerignore`, `.github/workflows/release.yml`, `.github/workflows/ci.yml`, `src/api.rs`)**:
  - Updated default generated node images to `ghcr.io/raddyserver/raddy:v0.6.0-rc.13` and `ghcr.io/raddyserver/agent:v0.1.0-rc.5`.
  - Replaced `amd64`-only `curl` download in `Dockerfile` with multi-arch `ARG RADDY_IMAGE=ghcr.io/raddyserver/raddy:v0.6.0-rc.13` (`COPY --from=raddy_bin /usr/local/bin/raddy /usr/local/bin/raddy`), bidirectional `amd64 <-> arm64` Rust cross-compilation, `.dockerignore`, and strict `npm ci`.
- **Managed file kinds, offline TLS profile validation & Demo Mode parity (`src/api.rs`, `web/src/pages/FilesPage.tsx`, `web/src/demoApi.ts`)**:
  - Restored the 5-option file `kind` selector (`snippet`, `cidr_list`, `waf_rules`, `tls_cert`, `tls_key`) with extension and PEM header auto-detection, and staged SAN-preserving paired ephemeral dummy certificates/keys in `POST /api/v1/templates/validate` so manual `tls managed/...` profiles validate offline without decrypting stored private keys.
  - Updated interactive Demo Mode (`VITE_DEMO_MODE=true`) for complete parity with all `v0.1.0-rc.5` features.

### Security

- **Write-only secret downgrade protection (`src/api.rs`, `web/src/pages/FilesPage.tsx`)**:
  - Blocked `is_secret: true -> false` downgrades on `PATCH /api/v1/files/{id}` (`400 Bad Request`) unless explicit non-empty replacement `content` is supplied, and removed stored-secret decryption from metadata update/read paths so encrypted private keys and tokens can never be exfiltrated via flag toggling.
- **HTTP/2-compatible CSRF guard & strict Content-Security-Policy (`src/auth.rs`, `src/lib.rs`)**:
  - Updated `csrf_origin_guard` to fall back to HTTP/2 `:authority` (`req.uri().authority()`) when `Host` is absent and to reject (`403 Forbidden`) cookie-authenticated state-changing requests missing both `Origin` and `Referer`.
  - Added strict `Content-Security-Policy` response headers across all UI and API routes.
- **Trusted-proxy client IP extraction & failed-only `(IP, username)` login rate limiting (`src/auth.rs`, `src/config.rs`, `src/api.rs`)**:
  - Added `PANEL_TRUSTED_PROXIES` (IPv4/IPv6 CIDR right-to-left untrusted hop extraction from `X-Forwarded-For` / `X-Real-IP` when the TCP peer is trusted) and refactored `LoginRateLimiter` to track failed attempts per `(IP, username)` (plus a `5×` per-IP spray cap), refunding slots on successful logins.
- **Node variable injection hardening & bounded agent responses (`src/api.rs`, `src/template.rs`, `src/agent_client.rs`)**:
  - Enforced strict identifier validation (`[A-Za-z0-9._-]`, `1..=64` chars, leading alphanumeric) on `node.name` and `node.region`, unified format-aware JSON vs `Raddyfile` `{{var}}` escaping across backend and Web UI, and capped mTLS `AgentClient` HTTP responses at `4 MiB`.

### Fixed

- **Degraded fleet status banners (`web/src/pages/HomePage.tsx`, `web/src/components/modals/CreateNodeModal.tsx`)**:
  - Rendered dedicated amber degraded indicators (`"{count} degraded"`) when an agent is reachable over mTLS while its local `raddy` instance or metrics socket is unhealthy, instead of displaying `"All reachable"` or waiting indefinitely during node onboarding.

## [0.1.0-rc.4] - 2026-12-19

### Changed

- Generated host-networking node `compose.yaml` (`network_mode: host`, `pid: "service:raddy"`) sharing a named `/etc/raddy` volume for zero-TCP Unix domain socket metrics (`/etc/raddy/metrics.sock`).
- Switched `deploy/docker-compose.yml` to published `ghcr.io/raddyserver/panel` container images.

## [0.1.0-rc.3] - 2026-12-19

### Added

- First-deploy bootstrap onboarding with auto-generated 24-character one-time setup credentials, `must_change_credentials` enforcement, and permanent credential selection screen.
- Redesigned login experience and updated Raddy brand identity across Web UI and favicons.

## [0.1.0-rc.2] - 2026-12-19

### Changed

- Changed default listen ports to `8480` (`raddy-panel`) and `8481` (`raddy-agent`).
- Displayed post-reload and process uptime (`since_reload_seconds` / `uptime_seconds`) across node drawers and fleet tables.

## [0.1.0-rc.1] - 2026-12-19

### Added

- Initial public release candidate of `raddy-panel`: Rust (`axum` + `sqlx` + PostgreSQL) control plane with embedded React + TypeScript + Tailwind CSS Web UI (`rust-embed`).
- Internal ECDSA P-256 mTLS PKI with SHA-256 node certificate pinning, HKDF-SHA256 + AES-256-GCM encryption at rest (`PANEL_MASTER_KEY`), Argon2id password hashing, and revocable session JWTs.
- Shared `Raddyfile` & `raddy.json` config profiles with `{{var}}` templating, offline `raddy validate` checking, managed files, Cloudflare DNS-01 ACME certificate issuance & auto-renewal, revision history with 1-click rollback, live telemetry charts, audit log, English/Russian localization, and standalone interactive Demo Mode (`VITE_DEMO_MODE=true`).

[0.1.0-rc.10]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.9...v0.1.0-rc.10
[0.1.0-rc.9]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.8...v0.1.0-rc.9
[0.1.0-rc.8]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.7...v0.1.0-rc.8
[0.1.0-rc.7]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.6...v0.1.0-rc.7
[0.1.0-rc.6]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.5...v0.1.0-rc.6
[0.1.0-rc.5]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.4...v0.1.0-rc.5
[0.1.0-rc.4]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.3...v0.1.0-rc.4
[0.1.0-rc.3]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.2...v0.1.0-rc.3
[0.1.0-rc.2]: https://github.com/raddyserver/panel/compare/v0.1.0-rc.1...v0.1.0-rc.2
[0.1.0-rc.1]: https://github.com/raddyserver/panel/releases/tag/v0.1.0-rc.1
