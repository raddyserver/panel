use std::{net::SocketAddr, path::PathBuf};

use clap::{Args, Parser, Subcommand};

#[derive(Parser, Debug, Clone)]
#[command(
    name = "raddy-panel",
    version = env!("RADDY_PANEL_LONG_VERSION"),
    about = "Centralized control plane and Web UI for managing Raddy proxy nodes"
)]
pub struct PanelConfig {
    /// HTTP listen address for the panel API & embedded Web UI.
    #[arg(long, env = "PANEL_LISTEN", default_value = "0.0.0.0:8480")]
    pub listen: SocketAddr,

    /// PostgreSQL connection string (e.g. postgres://raddy:pass@postgres:5432/raddy_panel).
    #[arg(long, env = "DATABASE_URL", default_value = "")]
    pub database_url: String,

    /// Secret used to sign admin session JWTs (auto-generated ephemerally if omitted in dev).
    #[arg(long, env = "JWT_SECRET")]
    pub jwt_secret: Option<String>,

    /// Optional external master key for encrypting secrets at rest in PostgreSQL.
    #[arg(long, env = "PANEL_MASTER_KEY")]
    pub panel_master_key: Option<String>,

    /// Set true when serving behind HTTPS so session cookies include the `Secure` attribute.
    #[arg(long, env = "COOKIE_SECURE", default_value_t = false)]
    pub cookie_secure: bool,

    /// Per-(IP, username) failed login rate limit (failed attempts per minute on POST /api/v1/auth/login; 0 disables).
    #[arg(long, env = "LOGIN_RATE_LIMIT_PER_MIN", default_value_t = 30)]
    pub login_rate_limit_per_min: u32,

    /// Optional comma-separated reverse-proxy IPs or CIDRs trusted for X-Forwarded-For / X-Real-IP.
    #[arg(
        long,
        env = "PANEL_TRUSTED_PROXIES",
        value_delimiter = ',',
        default_value = ""
    )]
    pub trusted_proxies: Vec<String>,

    /// Optional bootstrap admin username created automatically if no admins exist.
    #[arg(long, env = "ADMIN_USERNAME")]
    pub admin_username: Option<String>,

    /// Optional bootstrap admin password (used together with ADMIN_USERNAME).
    #[arg(long, env = "ADMIN_PASSWORD")]
    pub admin_password: Option<String>,

    /// Node telemetry polling interval in seconds.
    #[arg(long, env = "POLL_INTERVAL_SECS", default_value_t = 10)]
    pub poll_interval_secs: u64,

    /// Historical node_metrics retention window in days.
    #[arg(long, env = "METRICS_RETENTION_DAYS", default_value_t = 14)]
    pub metrics_retention_days: i64,

    /// Path to local `raddy` binary used to validate config profiles directly on the panel.
    #[arg(long, env = "RADDY_BIN", default_value = "raddy")]
    pub raddy_bin: String,

    /// Run a one-shot HTTP readiness probe against `/api/v1/readyz` and exit 0 if healthy.
    #[arg(long, default_value_t = false)]
    pub healthcheck: bool,

    #[command(subcommand)]
    pub command: Option<PanelSubcommand>,
}

#[derive(Subcommand, Debug, Clone)]
pub enum PanelSubcommand {
    /// Run a local MCP stdio bridge forwarding JSON-RPC 2.0 over HTTP/HTTPS to `/api/v1/mcp`.
    Mcp(McpStdioArgs),
}

#[derive(Args, Debug, Clone)]
pub struct McpStdioArgs {
    /// Base URL of the Raddy Panel (or full `/api/v1/mcp` endpoint URL).
    #[arg(long, env = "PANEL_URL", default_value = "http://127.0.0.1:8480")]
    pub url: String,

    /// Scoped Raddy Panel API token (`rpk_...`).
    #[arg(long, env = "PANEL_API_TOKEN", default_value = "")]
    pub token: String,

    /// Optional PEM CA certificate file to trust when connecting to an HTTPS panel.
    #[arg(long, env = "PANEL_CA_CERT")]
    pub ca_cert: Option<PathBuf>,

    /// Skip TLS certificate verification when connecting to a local self-signed HTTPS panel.
    #[arg(long, env = "PANEL_INSECURE", default_value_t = false)]
    pub insecure: bool,
}
