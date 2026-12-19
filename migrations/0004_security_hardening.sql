-- Security & performance hardening: server-side JWT revocation, mTLS node cert pinning,
-- and an index for efficient node_metrics retention pruning.

ALTER TABLE admins ADD COLUMN IF NOT EXISTS token_version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE nodes ADD COLUMN IF NOT EXISTS cert_sha256 TEXT;
CREATE INDEX IF NOT EXISTS idx_node_metrics_recorded_at ON node_metrics (recorded_at);
