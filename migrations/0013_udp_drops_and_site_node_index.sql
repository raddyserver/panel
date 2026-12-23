ALTER TABLE stats_node_buckets
    ADD COLUMN IF NOT EXISTS udp_sessions_dropped BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_stats_site_buckets_node_ts
    ON stats_site_buckets(node_id, granularity, bucket_ts DESC);
