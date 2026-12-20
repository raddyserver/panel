use std::net::SocketAddr;

use clap::Parser;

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
}
