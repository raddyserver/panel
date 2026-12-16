CREATE TABLE IF NOT EXISTS admins (
    id UUID PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS panel_pki (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    ca_cert_pem TEXT NOT NULL,
    ca_key_pem TEXT NOT NULL,
    client_cert_pem TEXT NOT NULL,
    client_key_pem TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS templates (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    format TEXT NOT NULL DEFAULT 'caddyfile' CHECK (format IN ('caddyfile', 'json')),
    body TEXT NOT NULL,
    default_vars JSONB NOT NULL DEFAULT '{}'::jsonb,
    structured_spec JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS managed_files (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    rel_path TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL DEFAULT 'cidr_list' CHECK (kind IN ('cidr_list', 'waf_rules', 'tls_cert', 'tls_key', 'snippet')),
    content TEXT NOT NULL,
    is_secret BOOLEAN NOT NULL DEFAULT FALSE,
    sha256 TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nodes (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    host TEXT NOT NULL,
    agent_port INTEGER NOT NULL DEFAULT 2222 CHECK (agent_port BETWEEN 1 AND 65535),
    region TEXT NOT NULL DEFAULT '',
    tags TEXT[] NOT NULL DEFAULT '{}',
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    template_id UUID REFERENCES templates(id) ON DELETE SET NULL,
    format TEXT NOT NULL DEFAULT 'caddyfile' CHECK (format IN ('caddyfile', 'json')),
    override_body TEXT,
    vars JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown', 'online', 'offline', 'degraded')),
    raddy_healthy BOOLEAN NOT NULL DEFAULT FALSE,
    raddy_version TEXT,
    agent_version TEXT,
    active_config_sha256 TEXT,
    last_deployed_sha256 TEXT,
    last_error TEXT,
    last_seen_at TIMESTAMPTZ,
    last_metrics JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS node_files (
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    file_id UUID NOT NULL REFERENCES managed_files(id) ON DELETE CASCADE,
    PRIMARY KEY (node_id, file_id)
);

CREATE TABLE IF NOT EXISTS config_revisions (
    id UUID PRIMARY KEY,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    revision_num INTEGER NOT NULL,
    format TEXT NOT NULL DEFAULT 'caddyfile',
    rendered_content TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'failed', 'rolled_back')),
    error_output TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    applied_at TIMESTAMPTZ,
    UNIQUE (node_id, revision_num)
);

CREATE INDEX IF NOT EXISTS idx_config_revisions_node_created
    ON config_revisions (node_id, revision_num DESC);

CREATE TABLE IF NOT EXISTS node_metrics (
    id BIGSERIAL PRIMARY KEY,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    payload JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_node_metrics_node_time
    ON node_metrics (node_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
    ON audit_logs (created_at DESC);
