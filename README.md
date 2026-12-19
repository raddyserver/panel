# raddy-panel

Centralized control plane and embedded Web UI for managing clusters of [Raddy](https://github.com/raddyserver/raddy) reverse proxy nodes via [`raddyserver/agent`](https://github.com/raddyserver/agent).

## Architecture (`Panel -> Node` over TLS 1.3 mTLS)

- **Backend**: Rust (`axum`) + PostgreSQL (`sqlx` + `JSONB`, zero AVX requirement, ~20 MiB RAM, gzip-compressed responses).
- **Web UI**: React + TypeScript + Vite + Tailwind CSS compiled and embedded directly into the single `raddy-panel` binary (`rust-embed`).
- **PKI & Security**: On first startup, the panel generates an internal ECDSA P-256 **Panel Root CA** and client identity in PostgreSQL. Adding a node issues a signed, SHA-256 pinned node certificate (`NODE_CERT`) with key rotation support. Nodes never know the panel's IP, domain, or CA private key. Secrets at rest (Cloudflare API tokens, ACME private keys, write-only secret files) are encrypted with HKDF-SHA256 + row-bound AEAD (`PANEL_MASTER_KEY`). Sessions use server-side revocable JWTs, CSRF origin checks, and per-IP Argon2id login rate limiting.
- **Profiles, Files & Safe Deploys**: Manage shared `Raddyfile` / `raddy.json` profiles with `{{var}}` variables (preserving Raddy's `{client_ip}` / `{request_id}` single-brace placeholders) and shared managed files (CIDR lists, WAF rules, write-only secret PEMs). Validate profiles locally with the bundled `raddy` binary (`RADDY_BIN`) using ephemeral certificates, deploy atomically with `SIGUSR1` reload + automatic rollback, rolling-deploy profiles, inspect live node configs, and roll back to any revision in one click.
- **Certificates (ACME DNS-01)**: Issue and automatically renew Let's Encrypt TLS certificates via Cloudflare DNS-01 and deliver `.crt` (`0644`) / `.key` (`0600`) bundles directly into `managed/certs/` on selected nodes.

## Quick start (Docker Compose)

```sh
cd deploy
cp -n .env.example .env
# Edit .env and generate strong random values (`openssl rand -hex 32`) for POSTGRES_PASSWORD, JWT_SECRET, and PANEL_MASTER_KEY
docker compose up -d
```

Open `http://127.0.0.1:8480` (put Raddy or a TLS reverse proxy in front for HTTPS with `COOKIE_SECURE=true`) and sign in with the one-time bootstrap password printed in `docker compose logs panel` (or configured via `ADMIN_PASSWORD`). Immediately after the first sign-in, the panel prompts you to set your permanent username and password. Then add your first node and copy the generated `compose.yaml` (`raddy` + `raddy-agent`, both with `network_mode: host` and private Unix socket metrics) onto your node and run `docker compose up -d`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | *(required)* | PostgreSQL connection string |
| `JWT_SECRET` | *(required in Compose)* | 32+ byte random secret for signing admin session JWTs |
| `PANEL_MASTER_KEY` | *(optional, recommended)* | 32+ byte random master key for encrypting secrets at rest in PostgreSQL |
| `PANEL_LISTEN` | `0.0.0.0:8480` | HTTP listen address for API & embedded Web UI |
| `COOKIE_SECURE` | `false` | Set `true` behind HTTPS so session cookies carry the `Secure` flag |
| `LOGIN_RATE_LIMIT_PER_MIN` | `30` | Per-IP login attempts per minute (`0` disables) |
| `ADMIN_USERNAME` | `admin` | Initial username used for the first-deploy bootstrap login |
| `ADMIN_PASSWORD` | *(auto-generated)* | Optional one-time first-login password; if unset, a random 24-char password is generated and logged on first start |
| `RADDY_BIN` | `raddy` | Path to local `raddy` binary for profile validation (preinstalled in Docker image) |
| `RADDY_IMAGE` | `ghcr.io/raddyserver/raddy:v0.6.0-rc.12` | Docker image embedded in the generated node `compose.yaml` |
| `AGENT_IMAGE` | `ghcr.io/raddyserver/agent:v0.1.0-rc.4` | Agent Docker image embedded in the generated node `compose.yaml` |
| `POLL_INTERVAL_SECS` | `10` | Node telemetry polling interval in seconds |
| `METRICS_RETENTION_DAYS` | `14` | Historical `node_metrics` retention window in days |
