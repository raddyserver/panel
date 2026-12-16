# raddy-panel

Centralized control plane and embedded Web UI for managing clusters of [Raddy](https://github.com/raddyserver/raddy) reverse proxy nodes via [`raddyserver/agent`](https://github.com/raddyserver/agent).

## Architecture (`Panel -> Node` over TLS 1.3 mTLS)

- **Backend**: Rust (`axum`) + PostgreSQL (`sqlx` + `JSONB`, zero AVX requirement, ~60 MiB RAM).
- **Web UI**: React + TypeScript + Vite + Tailwind CSS compiled and embedded directly into the single `raddy-panel` binary (`rust-embed`).
- **PKI & Security**: On first startup, the panel generates an internal ECDSA P-256 **Panel Root CA** and client identity in PostgreSQL. Adding a node issues a signed node server certificate (`NODE_CERT`). Nodes never know the panel's IP, domain, or CA private key.
- **Templates & Safe Deploys**: Manage shared `Raddyfile` / `raddy.json` templates with `{{var}}` variables (preserving Raddy's `{client_ip}` / `{request_id}` single-brace placeholders) and shared managed files (CIDR lists, WAF rules, secret PEMs). Validate on nodes (`dry_run`), deploy atomically with `SIGUSR1` reload + automatic rollback, rolling-deploy templates, and roll back to any revision in one click.

## Quick start (Docker Compose)

```sh
cd deploy
cp -n .env.example .env 2>/dev/null || true
docker compose up -d --build
```

Open `http://127.0.0.1:3000` (put Raddy or a TLS reverse proxy in front for HTTPS) to create the initial admin account, then add your first node and copy the generated `/etc/raddy/agent.env` onto your node running `raddy-agent`.
