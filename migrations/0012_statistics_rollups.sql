CREATE TABLE IF NOT EXISTS stats_node_buckets (
    granularity TEXT NOT NULL CHECK (granularity IN ('1m', '1h')),
    bucket_ts TIMESTAMPTZ NOT NULL,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    req_2xx BIGINT NOT NULL DEFAULT 0,
    req_3xx BIGINT NOT NULL DEFAULT 0,
    req_4xx BIGINT NOT NULL DEFAULT 0,
    req_5xx BIGINT NOT NULL DEFAULT 0,
    http_bytes_in BIGINT NOT NULL DEFAULT 0,
    http_bytes_out BIGINT NOT NULL DEFAULT 0,
    stream_conns BIGINT NOT NULL DEFAULT 0,
    stream_bytes_in BIGINT NOT NULL DEFAULT 0,
    stream_bytes_out BIGINT NOT NULL DEFAULT 0,
    rate_limited BIGINT NOT NULL DEFAULT 0,
    waf_blocked BIGINT NOT NULL DEFAULT 0,
    waf_detected BIGINT NOT NULL DEFAULT 0,
    per_ip_rejected BIGINT NOT NULL DEFAULT 0,
    upstream_errors BIGINT NOT NULL DEFAULT 0,
    active_conns_sum BIGINT NOT NULL DEFAULT 0,
    active_conns_max BIGINT NOT NULL DEFAULT 0,
    cpu_sum DOUBLE PRECISION NOT NULL DEFAULT 0,
    cpu_max DOUBLE PRECISION NOT NULL DEFAULT 0,
    mem_used_sum BIGINT NOT NULL DEFAULT 0,
    mem_total_max BIGINT NOT NULL DEFAULT 0,
    net_rx_bytes BIGINT NOT NULL DEFAULT 0,
    net_tx_bytes BIGINT NOT NULL DEFAULT 0,
    samples BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (granularity, bucket_ts, node_id)
);

CREATE INDEX IF NOT EXISTS idx_stats_node_buckets_lookup
    ON stats_node_buckets(granularity, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_stats_node_buckets_node_ts
    ON stats_node_buckets(node_id, granularity, bucket_ts DESC);

CREATE TABLE IF NOT EXISTS stats_site_buckets (
    granularity TEXT NOT NULL CHECK (granularity IN ('1m', '1h')),
    bucket_ts TIMESTAMPTZ NOT NULL,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('http', 'stream')),
    site TEXT NOT NULL,
    req_2xx BIGINT NOT NULL DEFAULT 0,
    req_3xx BIGINT NOT NULL DEFAULT 0,
    req_4xx BIGINT NOT NULL DEFAULT 0,
    req_5xx BIGINT NOT NULL DEFAULT 0,
    conns BIGINT NOT NULL DEFAULT 0,
    bytes_in BIGINT NOT NULL DEFAULT 0,
    bytes_out BIGINT NOT NULL DEFAULT 0,
    upstream_errors BIGINT NOT NULL DEFAULT 0,
    rate_limited BIGINT NOT NULL DEFAULT 0,
    waf_blocked BIGINT NOT NULL DEFAULT 0,
    duration_micros_sum BIGINT NOT NULL DEFAULT 0,
    duration_count BIGINT NOT NULL DEFAULT 0,
    lat_le_1 BIGINT NOT NULL DEFAULT 0,
    lat_le_5 BIGINT NOT NULL DEFAULT 0,
    lat_le_25 BIGINT NOT NULL DEFAULT 0,
    lat_le_100 BIGINT NOT NULL DEFAULT 0,
    lat_le_500 BIGINT NOT NULL DEFAULT 0,
    lat_le_2000 BIGINT NOT NULL DEFAULT 0,
    lat_gt_2000 BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (granularity, bucket_ts, node_id, kind, site)
);

CREATE INDEX IF NOT EXISTS idx_stats_site_buckets_lookup
    ON stats_site_buckets(kind, granularity, bucket_ts DESC);

CREATE INDEX IF NOT EXISTS idx_stats_site_buckets_site_ts
    ON stats_site_buckets(site, kind, granularity, bucket_ts DESC);

CREATE TABLE IF NOT EXISTS stats_meta (
    key TEXT PRIMARY KEY,
    value_text TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
