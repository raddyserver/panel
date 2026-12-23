# Security Policy

Raddy Panel (`raddyserver/panel`) is developed alongside [`raddyserver/raddy`](https://github.com/raddyserver/raddy) and [`raddyserver/agent`](https://github.com/raddyserver/agent). Security fixes are developed on `main` and released for the latest version; older prereleases or minor versions are not maintained separately.

## Reporting a Vulnerability

Use **Security → Advisories → Report a vulnerability** in this repository (`https://github.com/raddyserver/panel/security/advisories/new`) when GitHub private vulnerability reporting is available, or email **security@rawtls.dev** (or `358998566+rawtls@users.noreply.github.com` / private contact on the `@rawtls` GitHub profile). If you cannot reach the maintainer privately, open an issue asking for a private contact channel without disclosing vulnerability details.

Include the affected version (`raddy-panel --version`), deployment mode (Docker Compose or binary behind a reverse proxy), sanitized configuration with secrets removed, expected vs. observed behavior, and minimal reproduction steps. Do not post production tokens, private keys, `NODE_CERT` bundles, or exploit details in public issues. Test only systems you own or are explicitly authorized to test.

## Security Architecture

- **Authentication & Instant Session Revocation**:
  - Passwords are hashed with **Argon2id** (constant-time dummy-hash verification prevents username enumeration timing leaks).
  - First boot generates a cryptographically random 24-character one-time bootstrap password (`must_change_credentials = TRUE`), blocking all management API routes (`403 Forbidden`) until permanent credentials are chosen via `POST /api/v1/auth/complete-setup`.
  - Session JWTs are stored in `HttpOnly; SameSite=Lax` cookies (`Secure` when `COOKIE_SECURE=true`) and carry a per-admin `token_version` (`ver`) verified against PostgreSQL on every request, enabling immediate server-side revocation on credential changes.
- **HTTP/2-Aware CSRF & Content-Security-Policy**:
  - State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) authenticated via session cookies enforce strict same-origin `Origin` / `Referer` validation against both HTTP/1.1 `Host` and HTTP/2 `:authority`, rejecting headerless cookie mutations (`403 Forbidden`).
  - All responses include `Content-Security-Policy` (`default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
- **Write-Only Encryption at Rest (`PANEL_MASTER_KEY`)**:
  - Cloudflare API tokens, ACME and self-signed certificate private keys, Panel Root CA and mTLS client private keys (`panel_pki`), stored `NODE_CERT` setup bundles (`node_cert_enc`), `is_secret` managed files, secret Global / Node Group variables, and stored `config_revisions` are encrypted at rest in PostgreSQL using **HKDF-SHA256 + row-bound ChaCha20-Poly1305** (`v2:` ciphertext bound to the row's table, column, and UUID as AAD).
  - `is_secret` managed files are strictly write-only: API read/list endpoints redact content, offline `raddy validate` stages throwaway ephemeral dummy TLS keypairs in `0700` temporary directories with `env_clear()`, and `is_secret: true -> false` downgrades without explicit replacement content are rejected (`400 Bad Request`).
- **Zero-Trust `Panel -> Node` mTLS PKI & Certificate Pinning**:
  - The panel maintains an internal **ECDSA P-256 Root CA** (10-year lifetime) and client certificate (2-year lifetime, auto-renewed on startup when `< 30 days` remain and rotatable with zero downtime via `POST /api/v1/pki/rotate-client-cert`).
  - Nodes never initiate connections to the panel and never hold the CA private key. Each node receives a CA-signed leaf certificate (`NODE_CERT`, `CN = raddy-node`, `SAN = raddy-agent.internal`) pinned by exact SHA-256 fingerprint (`PinnedServerCertVerifier`: Panel Root CA chain + validity window + `ServerAuth` EKU + SHA-256 pin) so node IP/hostname updates never break mTLS while non-pinned certificates remain rejected. Explicit rotation (`POST /api/v1/nodes/{id}/rotate-cert`) immediately evicts the previous pin. Agent HTTP responses are bounded to `18 MiB`.
- **Scoped `rpk_` MCP Bearer Tokens & Least-Privilege Isolation**:
  - API/MCP tokens (`rpk_<64-hex>`, 256-bit `OsRng` entropy) are shown once at creation; PostgreSQL stores only `token_sha256` and a 12-character `token_prefix`. Invalid bearer attempts are rate-limited per client IP.
  - `rpk_` tokens authenticate exclusively against `/api/v1/mcp` (`/mcp`) and are rejected (`401 Unauthorized`) by interactive admin JWT endpoints (`/api/v1/tokens`, `/api/v1/auth/*`, `/api/v1/pki/rotate-client-cert`, `/api/v1/nodes/{id}/rotate-cert`, `/api/v1/nodes/{id}/setup`).
  - `read`-scoped tokens are restricted to read-only observability and offline `raddy validate`; neither `read` nor `admin` MCP tools ever expose `is_secret` file plaintext, TLS private keys, Cloudflare API tokens, or `NODE_CERT` private key bundles.
- **Proxy-Aware Login Rate Limiting & Input Hardening**:
  - `X-Forwarded-For` / `X-Real-IP` headers are honored **only** when the direct TCP peer matches `PANEL_TRUSTED_PROXIES` (right-to-left untrusted hop selection across IPv4/IPv6 CIDRs).
  - `LoginRateLimiter` penalizes **failed** login attempts per `(IP, username)` (plus a `5×` per-IP password-spray cap) and refunds slots on valid sign-in.
  - Node hosts block cloud instance metadata IPs (`169.254.169.254` and `::ffff:169.254.169.254`), managed file paths block traversal/absolute paths, and `node.name` / `node.region` enforce strict identifier syntax (`[A-Za-z0-9._-]`) with format-aware `Raddyfile` / JSON `{{var}}` escaping.
