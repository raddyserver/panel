-- Built-in minimalist ACME / CertWarden tables: DNS providers, managed TLS certificates, and per-node push tracking.

CREATE TABLE IF NOT EXISTS acme_providers (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL DEFAULT 'cloudflare' CHECK (provider IN ('cloudflare')),
    email TEXT NOT NULL DEFAULT '',
    token_hint TEXT NOT NULL DEFAULT '',
    api_token_enc TEXT NOT NULL,
    account_prod_enc TEXT,
    account_staging_enc TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS certificates (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    domains TEXT[] NOT NULL,
    provider_id UUID REFERENCES acme_providers(id) ON DELETE SET NULL,
    environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging')),
    auto_renew BOOLEAN NOT NULL DEFAULT TRUE,
    renew_before_days INTEGER NOT NULL DEFAULT 30,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'issuing', 'valid', 'expiring', 'expired', 'error')),
    cert_pem TEXT,
    key_pem_enc TEXT,
    sha256 TEXT,
    issuer TEXT,
    serial TEXT,
    not_before TIMESTAMPTZ,
    not_after TIMESTAMPTZ,
    last_error TEXT,
    last_issued_at TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS node_certificates (
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    cert_id UUID NOT NULL REFERENCES certificates(id) ON DELETE CASCADE,
    last_pushed_sha256 TEXT,
    last_pushed_at TIMESTAMPTZ,
    last_push_error TEXT,
    PRIMARY KEY (node_id, cert_id)
);

CREATE INDEX IF NOT EXISTS idx_certificates_status_not_after ON certificates(status, not_after);
CREATE INDEX IF NOT EXISTS idx_node_certificates_cert_id ON node_certificates(cert_id);
