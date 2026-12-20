# Changelog

All notable changes to Raddy Panel are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
