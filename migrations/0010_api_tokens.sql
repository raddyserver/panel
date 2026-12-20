-- Phase 5: Scoped API / MCP bearer tokens (SHA-256 hashed at rest; plaintext shown once on creation).
CREATE TABLE IF NOT EXISTS api_tokens (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_sha256 TEXT NOT NULL UNIQUE,
    scope TEXT NOT NULL CHECK (scope IN ('read', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_created_at ON api_tokens (created_at DESC);
