use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, Duration, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgPool};
use tracing::{info, warn};
use uuid::Uuid;

use crate::{
    AppState,
    models::{NodeGroupRow, NodeRow, TemplateRow},
    poller::inject_reload_uptime,
};

pub const LATENCY_BUCKET_BOUNDS_MS: [(f64, f64); 7] = [
    (0.0, 1.0),
    (1.0, 5.0),
    (5.0, 25.0),
    (25.0, 100.0),
    (100.0, 500.0),
    (500.0, 2000.0),
    (2000.0, 4000.0),
];

/// Computes a restart-safe monotonic counter delta.
///
/// Returns `0` whenever `curr < prev` or the process/host `uptime` decreased between polls,
/// preventing bogus terabyte/million-request spikes across `raddy` or OS restarts.
pub fn safe_counter_delta(
    curr: u64,
    prev: u64,
    curr_uptime: Option<u64>,
    prev_uptime: Option<u64>,
) -> u64 {
    let same_epoch = match (curr_uptime, prev_uptime) {
        (Some(cu), Some(pu)) => cu >= pu,
        _ => true,
    };
    if same_epoch && curr >= prev {
        curr - prev
    } else {
        0
    }
}

/// Normalizes 7 latency histogram buckets into mutually-exclusive interval counts
/// (`[0..=1, 1..=5, 5..=25, 25..=100, 100..=500, 500..=2000, >2000]` ms), supporting both
/// Raddy's native per-interval bucket counts and cumulative `le_*` histograms.
pub fn normalize_latency_buckets(raw: [u64; 7], duration_count: u64) -> [u64; 7] {
    let sum: u64 = raw.iter().sum();
    let monotonic_le = raw[0] <= raw[1]
        && raw[1] <= raw[2]
        && raw[2] <= raw[3]
        && raw[3] <= raw[4]
        && raw[4] <= raw[5];
    if duration_count > 0
        && monotonic_le
        && raw[5].saturating_add(raw[6]) == duration_count
        && sum > duration_count
    {
        [
            raw[0],
            raw[1].saturating_sub(raw[0]),
            raw[2].saturating_sub(raw[1]),
            raw[3].saturating_sub(raw[2]),
            raw[4].saturating_sub(raw[3]),
            raw[5].saturating_sub(raw[4]),
            raw[6],
        ]
    } else {
        raw
    }
}

/// Estimates a latency percentile in milliseconds (e.g. `0.50`, `0.95`, `0.99`) via linear
/// interpolation across the 7 mutually-exclusive histogram buckets.
pub fn estimate_histogram_quantile_ms(buckets: [u64; 7], quantile: f64) -> f64 {
    let total: u64 = buckets.iter().sum();
    if total == 0 {
        return 0.0;
    }
    let target = (total as f64) * quantile.clamp(0.0, 1.0);
    let mut cum = 0.0_f64;
    for (idx, &count) in buckets.iter().enumerate() {
        let c = count as f64;
        let (low, high) = LATENCY_BUCKET_BOUNDS_MS[idx];
        if cum + c >= target && c > 0.0 {
            let frac = ((target - cum) / c).clamp(0.0, 1.0);
            return round2(low + frac * (high - low));
        }
        cum += c;
    }
    LATENCY_BUCKET_BOUNDS_MS[6].1
}

fn round2(v: f64) -> f64 {
    if !v.is_finite() {
        0.0
    } else {
        (v * 100.0).round() / 100.0
    }
}

fn round1(v: f64) -> f64 {
    if !v.is_finite() {
        0.0
    } else {
        (v * 10.0).round() / 10.0
    }
}

fn trunc_to_minute(ts: DateTime<Utc>) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(ts.year(), ts.month(), ts.day(), ts.hour(), ts.minute(), 0)
        .single()
        .unwrap_or(ts)
}

fn trunc_to_hour(ts: DateTime<Utc>) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(ts.year(), ts.month(), ts.day(), ts.hour(), 0, 0)
        .single()
        .unwrap_or(ts)
}

use chrono::Datelike;

#[derive(Debug, Clone, Default)]
pub struct NodeDeltaRecord {
    pub req_2xx: u64,
    pub req_3xx: u64,
    pub req_4xx: u64,
    pub req_5xx: u64,
    pub http_bytes_in: u64,
    pub http_bytes_out: u64,
    pub stream_conns: u64,
    pub stream_bytes_in: u64,
    pub stream_bytes_out: u64,
    pub rate_limited: u64,
    pub waf_blocked: u64,
    pub waf_detected: u64,
    pub per_ip_rejected: u64,
    pub upstream_errors: u64,
    pub udp_sessions_dropped: u64,
    pub active_conns: u64,
    pub cpu_pct: f64,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub net_rx_bytes: u64,
    pub net_tx_bytes: u64,
    pub record_gauge_sample: bool,
}

#[derive(Debug, Clone, Default)]
pub struct SiteDeltaRecord {
    pub kind: &'static str, // "http" | "stream"
    pub site: String,
    pub req_2xx: u64,
    pub req_3xx: u64,
    pub req_4xx: u64,
    pub req_5xx: u64,
    pub conns: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub upstream_errors: u64,
    pub rate_limited: u64,
    pub waf_blocked: u64,
    pub duration_micros_sum: u64,
    pub duration_count: u64,
    pub lat_buckets: [u64; 7],
}

impl SiteDeltaRecord {
    #[inline]
    pub fn has_activity(&self) -> bool {
        self.req_2xx > 0
            || self.req_3xx > 0
            || self.req_4xx > 0
            || self.req_5xx > 0
            || self.conns > 0
            || self.bytes_in > 0
            || self.bytes_out > 0
            || self.upstream_errors > 0
            || self.rate_limited > 0
            || self.waf_blocked > 0
            || self.duration_count > 0
    }
}

#[derive(Debug, Clone)]
pub struct PollRollupBatch {
    pub ts: DateTime<Utc>,
    pub node: NodeDeltaRecord,
    pub sites: Vec<SiteDeltaRecord>,
}

#[derive(Debug, Clone, Default)]
struct ParsedSiteSnap {
    site: String,
    req_2xx: u64,
    req_3xx: u64,
    req_4xx: u64,
    req_5xx: u64,
    bytes_in: u64,
    bytes_out: u64,
    upstream_errors: u64,
    rate_limited: u64,
    waf_blocked: u64,
    duration_micros_sum: u64,
    duration_count: u64,
    lat_buckets: [u64; 7],
    prev_rps: f64,
    prev_rx_bps: u64,
    prev_tx_bps: u64,
}

#[derive(Debug, Clone, Default)]
struct ParsedStreamSnap {
    total_conns: u64,
    bytes_in: u64,
    bytes_out: u64,
    dial_errors: u64,
    prev_rx_bps: u64,
    prev_tx_bps: u64,
}

fn read_u64(v: Option<&Value>, key: &str) -> u64 {
    v.and_then(|o| o.get(key))
        .and_then(|x| x.as_u64().or_else(|| x.as_i64().map(|i| i.max(0) as u64)))
        .unwrap_or(0)
}

fn read_f64(v: Option<&Value>, key: &str) -> f64 {
    v.and_then(|o| o.get(key))
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
}

fn parse_sites_map(raddy: Option<&Value>) -> HashMap<(String, bool), ParsedSiteSnap> {
    let mut out = HashMap::new();
    let Some(arr) = raddy.and_then(|r| r.get("sites")).and_then(Value::as_array) else {
        return out;
    };
    for item in arr {
        let Some(site_name) = item.get("site").and_then(Value::as_str) else {
            continue;
        };
        let site = site_name.trim();
        if site.is_empty() {
            continue;
        }
        let tls = item.get("tls").and_then(Value::as_bool).unwrap_or(false);
        let reqs = item.get("requests");
        let dur_cnt = read_u64(Some(item), "duration_count");
        let lb = item.get("latency_buckets_ms");
        let raw_b = [
            read_u64(lb, "le_1"),
            read_u64(lb, "le_5"),
            read_u64(lb, "le_25"),
            read_u64(lb, "le_100"),
            read_u64(lb, "le_500"),
            read_u64(lb, "le_2000"),
            read_u64(lb, "gt_2000"),
        ];
        let snap = ParsedSiteSnap {
            site: site.to_owned(),
            req_2xx: read_u64(reqs, "2xx"),
            req_3xx: read_u64(reqs, "3xx"),
            req_4xx: read_u64(reqs, "4xx"),
            req_5xx: read_u64(reqs, "5xx"),
            bytes_in: read_u64(Some(item), "bytes_in"),
            bytes_out: read_u64(Some(item), "bytes_out"),
            upstream_errors: read_u64(Some(item), "upstream_errors"),
            rate_limited: read_u64(Some(item), "rate_limited"),
            waf_blocked: read_u64(Some(item), "waf_blocked"),
            duration_micros_sum: read_u64(Some(item), "duration_micros_sum"),
            duration_count: dur_cnt,
            lat_buckets: normalize_latency_buckets(raw_b, dur_cnt),
            prev_rps: read_f64(Some(item), "rps"),
            prev_rx_bps: read_u64(Some(item), "rx_bps"),
            prev_tx_bps: read_u64(Some(item), "tx_bps"),
        };
        out.insert((site.to_owned(), tls), snap);
    }
    out
}

fn parse_streams_map(raddy: Option<&Value>) -> HashMap<String, ParsedStreamSnap> {
    let mut out = HashMap::new();
    let Some(arr) = raddy
        .and_then(|r| r.get("streams"))
        .and_then(Value::as_array)
    else {
        return out;
    };
    for item in arr {
        let listener = item
            .get("listener")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if listener.is_empty() {
            continue;
        }
        let sni = item
            .get("sni")
            .and_then(Value::as_str)
            .unwrap_or("*")
            .trim();
        let mode = item
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("tcp")
            .trim();
        let key = format!(
            "{listener}|{}|{}",
            if sni.is_empty() { "*" } else { sni },
            if mode.is_empty() { "tcp" } else { mode }
        );
        let entry = out.entry(key).or_default();
        entry.total_conns = entry
            .total_conns
            .saturating_add(read_u64(Some(item), "total_conns"));
        entry.bytes_in = entry
            .bytes_in
            .saturating_add(read_u64(Some(item), "bytes_in"));
        entry.bytes_out = entry
            .bytes_out
            .saturating_add(read_u64(Some(item), "bytes_out"));
        entry.dial_errors = entry
            .dial_errors
            .saturating_add(read_u64(Some(item), "dial_errors"));
        entry.prev_rx_bps = entry
            .prev_rx_bps
            .saturating_add(read_u64(Some(item), "rx_bps"));
        entry.prev_tx_bps = entry
            .prev_tx_bps
            .saturating_add(read_u64(Some(item), "tx_bps"));
    }
    out
}

/// Enriches a freshly polled agent metrics payload with live instantaneous rates (`http_rps`,
/// `http_*_rps`, `http_rx_bps`, `http_tx_bps`, `stream_rx_bps`, `stream_tx_bps`,
/// `host_net_rx_bps`, `host_net_tx_bps`, per-site `rps`/`rx_bps`/`tx_bps`/`avg_ms`/`p95_ms`)
/// and returns restart-safe counter deltas ready for `1m` and `1h` rollup persistence.
pub fn process_polled_metrics(
    payload: &mut Value,
    prev: Option<(Option<DateTime<Utc>>, Option<Value>)>,
    now: DateTime<Utc>,
) -> PollRollupBatch {
    inject_reload_uptime(payload, prev.as_ref());

    let cur_host = payload.get("host");
    let cur_raddy = payload.get("raddy");

    let cur_raddy_up = cur_raddy
        .and_then(|r| r.get("uptime_seconds"))
        .and_then(Value::as_u64);
    let cur_host_up = cur_host
        .and_then(|h| h.get("host_uptime_secs"))
        .and_then(Value::as_u64);

    let cur_http_reqs = cur_raddy.and_then(|r| r.get("http_requests"));
    let cur_2xx = read_u64(cur_http_reqs, "2xx");
    let cur_3xx = read_u64(cur_http_reqs, "3xx");
    let cur_4xx = read_u64(cur_http_reqs, "4xx");
    let cur_5xx = read_u64(cur_http_reqs, "5xx");

    let cur_sites = parse_sites_map(cur_raddy);
    let sites_sum_in: u64 = cur_sites.values().map(|s| s.bytes_in).sum();
    let sites_sum_out: u64 = cur_sites.values().map(|s| s.bytes_out).sum();

    let raw_http_in = read_u64(cur_raddy, "http_bytes_in_total");
    let raw_http_out = read_u64(cur_raddy, "http_bytes_out_total");
    let cur_http_in = if raw_http_in > 0 {
        raw_http_in
    } else {
        sites_sum_in
    };
    let cur_http_out = if raw_http_out > 0 {
        raw_http_out
    } else {
        sites_sum_out
    };

    let cur_stream = cur_raddy.and_then(|r| r.get("stream"));
    let cur_stream_conns = read_u64(cur_stream, "connections");
    let cur_stream_in = read_u64(cur_stream, "bytes_in");
    let cur_stream_out = read_u64(cur_stream, "bytes_out");

    let cur_rl = read_u64(cur_raddy, "rate_limited_total");
    let cur_wb = read_u64(cur_raddy, "waf_blocked_total");
    let cur_wd = read_u64(cur_raddy, "waf_detected_total");
    let cur_pir = read_u64(cur_raddy, "per_ip_rejected_total");
    let cur_ue = read_u64(cur_raddy, "upstream_errors_total");
    let cur_udp_drop = {
        let top = read_u64(cur_raddy, "udp_sessions_dropped_total");
        if top > 0 {
            top
        } else {
            read_u64(cur_stream, "udp_sessions_dropped")
        }
    };

    let cur_ac = cur_raddy.and_then(|r| r.get("active_connections"));
    let active_conns = read_u64(cur_ac, "http")
        .saturating_add(read_u64(cur_ac, "https"))
        .saturating_add(read_u64(cur_ac, "stream"))
        .saturating_add(read_u64(cur_ac, "websocket"));

    let cpu_pct = read_f64(cur_host, "cpu_usage_percent").clamp(0.0, 100.0);
    let mem_used = read_u64(cur_host, "memory_used_bytes");
    let mem_total = read_u64(cur_host, "memory_total_bytes");
    let cur_net_rx = read_u64(cur_host, "net_rx_bytes");
    let cur_net_tx = read_u64(cur_host, "net_tx_bytes");

    let cur_streams_map = parse_streams_map(cur_raddy);

    let mut node_delta = NodeDeltaRecord {
        active_conns,
        cpu_pct,
        mem_used_bytes: mem_used,
        mem_total_bytes: mem_total,
        record_gauge_sample: true,
        ..Default::default()
    };

    let mut http_rps = 0.0_f64;
    let mut http_2xx_rps = 0.0_f64;
    let mut http_3xx_rps = 0.0_f64;
    let mut http_4xx_rps = 0.0_f64;
    let mut http_5xx_rps = 0.0_f64;
    let mut http_rx_bps = 0_u64;
    let mut http_tx_bps = 0_u64;
    let mut stream_rx_bps = 0_u64;
    let mut stream_tx_bps = 0_u64;
    let mut host_net_rx_bps = 0_u64;
    let mut host_net_tx_bps = 0_u64;

    type PerSiteLiveRates = (f64, u64, u64, f64, f64);
    let mut per_site_live: HashMap<(String, bool), PerSiteLiveRates> = HashMap::new();
    let mut per_stream_live: HashMap<String, (u64, u64)> = HashMap::new();
    let mut site_deltas_by_name: BTreeMap<String, SiteDeltaRecord> = BTreeMap::new();
    let mut stream_deltas: Vec<SiteDeltaRecord> = Vec::new();

    if let Some((Some(prev_ts), Some(ref prev_val))) = prev {
        let elapsed_secs = (now - prev_ts).num_milliseconds() as f64 / 1000.0;
        if elapsed_secs < 2.0 {
            node_delta.record_gauge_sample = false;
        }

        let prev_host = prev_val.get("host");
        let prev_raddy = prev_val.get("raddy");
        let prev_raddy_up = prev_raddy
            .and_then(|r| r.get("uptime_seconds"))
            .and_then(Value::as_u64);
        let prev_host_up = prev_host
            .and_then(|h| h.get("host_uptime_secs"))
            .and_then(Value::as_u64);

        if (0.0..=600.0).contains(&elapsed_secs) {
            let prev_http_reqs = prev_raddy.and_then(|r| r.get("http_requests"));
            node_delta.req_2xx = safe_counter_delta(
                cur_2xx,
                read_u64(prev_http_reqs, "2xx"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.req_3xx = safe_counter_delta(
                cur_3xx,
                read_u64(prev_http_reqs, "3xx"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.req_4xx = safe_counter_delta(
                cur_4xx,
                read_u64(prev_http_reqs, "4xx"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.req_5xx = safe_counter_delta(
                cur_5xx,
                read_u64(prev_http_reqs, "5xx"),
                cur_raddy_up,
                prev_raddy_up,
            );

            let prev_sites = parse_sites_map(prev_raddy);
            let prev_sites_in: u64 = prev_sites.values().map(|s| s.bytes_in).sum();
            let prev_sites_out: u64 = prev_sites.values().map(|s| s.bytes_out).sum();
            let prev_raw_http_in = read_u64(prev_raddy, "http_bytes_in_total");
            let prev_raw_http_out = read_u64(prev_raddy, "http_bytes_out_total");
            let prev_http_in = if prev_raw_http_in > 0 {
                prev_raw_http_in
            } else {
                prev_sites_in
            };
            let prev_http_out = if prev_raw_http_out > 0 {
                prev_raw_http_out
            } else {
                prev_sites_out
            };

            node_delta.http_bytes_in =
                safe_counter_delta(cur_http_in, prev_http_in, cur_raddy_up, prev_raddy_up);
            node_delta.http_bytes_out =
                safe_counter_delta(cur_http_out, prev_http_out, cur_raddy_up, prev_raddy_up);

            let prev_stream = prev_raddy.and_then(|r| r.get("stream"));
            node_delta.stream_conns = safe_counter_delta(
                cur_stream_conns,
                read_u64(prev_stream, "connections"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.stream_bytes_in = safe_counter_delta(
                cur_stream_in,
                read_u64(prev_stream, "bytes_in"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.stream_bytes_out = safe_counter_delta(
                cur_stream_out,
                read_u64(prev_stream, "bytes_out"),
                cur_raddy_up,
                prev_raddy_up,
            );

            node_delta.rate_limited = safe_counter_delta(
                cur_rl,
                read_u64(prev_raddy, "rate_limited_total"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.waf_blocked = safe_counter_delta(
                cur_wb,
                read_u64(prev_raddy, "waf_blocked_total"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.waf_detected = safe_counter_delta(
                cur_wd,
                read_u64(prev_raddy, "waf_detected_total"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.per_ip_rejected = safe_counter_delta(
                cur_pir,
                read_u64(prev_raddy, "per_ip_rejected_total"),
                cur_raddy_up,
                prev_raddy_up,
            );
            node_delta.upstream_errors = safe_counter_delta(
                cur_ue,
                read_u64(prev_raddy, "upstream_errors_total"),
                cur_raddy_up,
                prev_raddy_up,
            );
            let prev_udp_drop = {
                let top = read_u64(prev_raddy, "udp_sessions_dropped_total");
                if top > 0 {
                    top
                } else {
                    read_u64(prev_stream, "udp_sessions_dropped")
                }
            };
            node_delta.udp_sessions_dropped =
                safe_counter_delta(cur_udp_drop, prev_udp_drop, cur_raddy_up, prev_raddy_up);

            node_delta.net_rx_bytes = safe_counter_delta(
                cur_net_rx,
                read_u64(prev_host, "net_rx_bytes"),
                cur_host_up,
                prev_host_up,
            );
            node_delta.net_tx_bytes = safe_counter_delta(
                cur_net_tx,
                read_u64(prev_host, "net_tx_bytes"),
                cur_host_up,
                prev_host_up,
            );

            if (0.5..=300.0).contains(&elapsed_secs) {
                let d_req_tot = node_delta.req_2xx
                    + node_delta.req_3xx
                    + node_delta.req_4xx
                    + node_delta.req_5xx;
                http_rps = round2(d_req_tot as f64 / elapsed_secs);
                http_2xx_rps = round2(node_delta.req_2xx as f64 / elapsed_secs);
                http_3xx_rps = round2(node_delta.req_3xx as f64 / elapsed_secs);
                http_4xx_rps = round2(node_delta.req_4xx as f64 / elapsed_secs);
                http_5xx_rps = round2(node_delta.req_5xx as f64 / elapsed_secs);
                http_rx_bps = (node_delta.http_bytes_in as f64 / elapsed_secs).round() as u64;
                http_tx_bps = (node_delta.http_bytes_out as f64 / elapsed_secs).round() as u64;
                stream_rx_bps = (node_delta.stream_bytes_in as f64 / elapsed_secs).round() as u64;
                stream_tx_bps = (node_delta.stream_bytes_out as f64 / elapsed_secs).round() as u64;
                host_net_rx_bps = (node_delta.net_rx_bytes as f64 / elapsed_secs).round() as u64;
                host_net_tx_bps = (node_delta.net_tx_bytes as f64 / elapsed_secs).round() as u64;
            } else if elapsed_secs < 0.5 {
                let prev_rates = prev_val.get("rates");
                http_rps = read_f64(prev_rates, "http_rps");
                http_2xx_rps = read_f64(prev_rates, "http_2xx_rps");
                http_3xx_rps = read_f64(prev_rates, "http_3xx_rps");
                http_4xx_rps = read_f64(prev_rates, "http_4xx_rps");
                http_5xx_rps = read_f64(prev_rates, "http_5xx_rps");
                http_rx_bps = read_u64(prev_rates, "http_rx_bps");
                http_tx_bps = read_u64(prev_rates, "http_tx_bps");
                stream_rx_bps = read_u64(prev_stream, "bytes_in_per_sec");
                stream_tx_bps = read_u64(prev_stream, "bytes_out_per_sec");
                host_net_rx_bps = read_u64(prev_rates, "host_net_rx_bps");
                host_net_tx_bps = read_u64(prev_rates, "host_net_tx_bps");
            }

            // Per-site deltas & live rates
            for (key, cur_s) in &cur_sites {
                let (d2, d3, d4, d5, dbi, dbo, due, drl, dwb, ddur_sum, ddur_cnt, dbuckets) =
                    if let Some(prev_s) = prev_sites.get(key) {
                        let b: [u64; 7] = std::array::from_fn(|i| {
                            safe_counter_delta(
                                cur_s.lat_buckets[i],
                                prev_s.lat_buckets[i],
                                cur_raddy_up,
                                prev_raddy_up,
                            )
                        });
                        (
                            safe_counter_delta(
                                cur_s.req_2xx,
                                prev_s.req_2xx,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.req_3xx,
                                prev_s.req_3xx,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.req_4xx,
                                prev_s.req_4xx,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.req_5xx,
                                prev_s.req_5xx,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.bytes_in,
                                prev_s.bytes_in,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.bytes_out,
                                prev_s.bytes_out,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.upstream_errors,
                                prev_s.upstream_errors,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.rate_limited,
                                prev_s.rate_limited,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.waf_blocked,
                                prev_s.waf_blocked,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.duration_micros_sum,
                                prev_s.duration_micros_sum,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            safe_counter_delta(
                                cur_s.duration_count,
                                prev_s.duration_count,
                                cur_raddy_up,
                                prev_raddy_up,
                            ),
                            b,
                        )
                    } else {
                        // Newly added site after SIGUSR1 reload (process didn't restart):
                        let is_reload_addition = matches!((cur_raddy_up, prev_raddy_up), (Some(cu), Some(pu)) if cu >= pu);
                        if is_reload_addition {
                            (
                                cur_s.req_2xx,
                                cur_s.req_3xx,
                                cur_s.req_4xx,
                                cur_s.req_5xx,
                                cur_s.bytes_in,
                                cur_s.bytes_out,
                                cur_s.upstream_errors,
                                cur_s.rate_limited,
                                cur_s.waf_blocked,
                                cur_s.duration_micros_sum,
                                cur_s.duration_count,
                                cur_s.lat_buckets,
                            )
                        } else {
                            (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, [0; 7])
                        }
                    };

                let d_req_all = d2 + d3 + d4 + d5;
                let (s_rps, s_rx_bps, s_tx_bps) = if (0.5..=300.0).contains(&elapsed_secs) {
                    (
                        round2(d_req_all as f64 / elapsed_secs),
                        (dbi as f64 / elapsed_secs).round() as u64,
                        (dbo as f64 / elapsed_secs).round() as u64,
                    )
                } else if elapsed_secs < 0.5 {
                    let prev_s = prev_sites.get(key);
                    (
                        prev_s.map_or(0.0, |p| p.prev_rps),
                        prev_s.map_or(0, |p| p.prev_rx_bps),
                        prev_s.map_or(0, |p| p.prev_tx_bps),
                    )
                } else {
                    (0.0, 0, 0)
                };

                let (s_avg_ms, s_p95_ms) = if ddur_cnt > 0 {
                    (
                        round2((ddur_sum as f64 / 1000.0) / (ddur_cnt as f64)),
                        estimate_histogram_quantile_ms(dbuckets, 0.95),
                    )
                } else if cur_s.duration_count > 0 {
                    (
                        round2(
                            (cur_s.duration_micros_sum as f64 / 1000.0)
                                / (cur_s.duration_count as f64),
                        ),
                        estimate_histogram_quantile_ms(cur_s.lat_buckets, 0.95),
                    )
                } else {
                    (0.0, 0.0)
                };

                per_site_live.insert(key.clone(), (s_rps, s_rx_bps, s_tx_bps, s_avg_ms, s_p95_ms));

                let agg = site_deltas_by_name
                    .entry(cur_s.site.clone())
                    .or_insert_with(|| SiteDeltaRecord {
                        kind: "http",
                        site: cur_s.site.clone(),
                        ..Default::default()
                    });
                agg.req_2xx += d2;
                agg.req_3xx += d3;
                agg.req_4xx += d4;
                agg.req_5xx += d5;
                agg.bytes_in += dbi;
                agg.bytes_out += dbo;
                agg.upstream_errors += due;
                agg.rate_limited += drl;
                agg.waf_blocked += dwb;
                agg.duration_micros_sum += ddur_sum;
                agg.duration_count += ddur_cnt;
                for (dst, &src) in agg.lat_buckets.iter_mut().zip(&dbuckets) {
                    *dst += src;
                }
            }

            // Per-stream L4 deltas
            let prev_streams = parse_streams_map(prev_raddy);
            for (key, cur_st) in &cur_streams_map {
                let (dc, dbi, dbo, dde) = if let Some(prev_st) = prev_streams.get(key) {
                    (
                        safe_counter_delta(
                            cur_st.total_conns,
                            prev_st.total_conns,
                            cur_raddy_up,
                            prev_raddy_up,
                        ),
                        safe_counter_delta(
                            cur_st.bytes_in,
                            prev_st.bytes_in,
                            cur_raddy_up,
                            prev_raddy_up,
                        ),
                        safe_counter_delta(
                            cur_st.bytes_out,
                            prev_st.bytes_out,
                            cur_raddy_up,
                            prev_raddy_up,
                        ),
                        safe_counter_delta(
                            cur_st.dial_errors,
                            prev_st.dial_errors,
                            cur_raddy_up,
                            prev_raddy_up,
                        ),
                    )
                } else {
                    let is_reload_addition = matches!(
                        (cur_raddy_up, prev_raddy_up),
                        (Some(cu), Some(pu)) if cu >= pu
                    );
                    if is_reload_addition {
                        (
                            cur_st.total_conns,
                            cur_st.bytes_in,
                            cur_st.bytes_out,
                            cur_st.dial_errors,
                        )
                    } else {
                        (0, 0, 0, 0)
                    }
                };
                let (st_rx_bps, st_tx_bps) = if (0.5..=300.0).contains(&elapsed_secs) {
                    (
                        (dbi as f64 / elapsed_secs).round() as u64,
                        (dbo as f64 / elapsed_secs).round() as u64,
                    )
                } else if elapsed_secs < 0.5 {
                    let prev_st = prev_streams.get(key);
                    (
                        prev_st.map_or(0, |p| p.prev_rx_bps),
                        prev_st.map_or(0, |p| p.prev_tx_bps),
                    )
                } else {
                    (0, 0)
                };
                per_stream_live.insert(key.clone(), (st_rx_bps, st_tx_bps));

                if dc > 0 || dbi > 0 || dbo > 0 || dde > 0 {
                    stream_deltas.push(SiteDeltaRecord {
                        kind: "stream",
                        site: key.clone(),
                        conns: dc,
                        bytes_in: dbi,
                        bytes_out: dbo,
                        upstream_errors: dde,
                        ..Default::default()
                    });
                }
            }
        }
    } else {
        // First baseline poll: populate cumulative avg/p95 on sites with 0 live rate
        for (key, cur_s) in &cur_sites {
            let (s_avg_ms, s_p95_ms) = if cur_s.duration_count > 0 {
                (
                    round2(
                        (cur_s.duration_micros_sum as f64 / 1000.0) / (cur_s.duration_count as f64),
                    ),
                    estimate_histogram_quantile_ms(cur_s.lat_buckets, 0.95),
                )
            } else {
                (0.0, 0.0)
            };
            per_site_live.insert(key.clone(), (0.0, 0, 0, s_avg_ms, s_p95_ms));
        }
    }

    // Inject computed live rates back into payload JSON
    if let Some(root) = payload.as_object_mut() {
        root.insert(
            "rates".into(),
            json!({
                "http_rps": http_rps,
                "http_2xx_rps": http_2xx_rps,
                "http_3xx_rps": http_3xx_rps,
                "http_4xx_rps": http_4xx_rps,
                "http_5xx_rps": http_5xx_rps,
                "http_rx_bps": http_rx_bps,
                "http_tx_bps": http_tx_bps,
                "stream_rx_bps": stream_rx_bps,
                "stream_tx_bps": stream_tx_bps,
                "host_net_rx_bps": host_net_rx_bps,
                "host_net_tx_bps": host_net_tx_bps,
            }),
        );

        if let Some(host_obj) = root.get_mut("host").and_then(Value::as_object_mut) {
            host_obj.insert("host_net_rx_bps".into(), Value::from(host_net_rx_bps));
            host_obj.insert("host_net_tx_bps".into(), Value::from(host_net_tx_bps));
        }

        if let Some(raddy_obj) = root.get_mut("raddy").and_then(Value::as_object_mut) {
            raddy_obj.insert("http_rps".into(), Value::from(http_rps));
            raddy_obj.insert("http_2xx_rps".into(), Value::from(http_2xx_rps));
            raddy_obj.insert("http_4xx_rps".into(), Value::from(http_4xx_rps));
            raddy_obj.insert("http_5xx_rps".into(), Value::from(http_5xx_rps));
            raddy_obj.insert("http_rx_bps".into(), Value::from(http_rx_bps));
            raddy_obj.insert("http_tx_bps".into(), Value::from(http_tx_bps));
            raddy_obj.insert("stream_rx_bps".into(), Value::from(stream_rx_bps));
            raddy_obj.insert("stream_tx_bps".into(), Value::from(stream_tx_bps));

            if let Some(stream_obj) = raddy_obj.get_mut("stream").and_then(Value::as_object_mut) {
                stream_obj.insert("bytes_in_per_sec".into(), Value::from(stream_rx_bps));
                stream_obj.insert("bytes_out_per_sec".into(), Value::from(stream_tx_bps));
            }

            if let Some(sites_arr) = raddy_obj.get_mut("sites").and_then(Value::as_array_mut) {
                for item in sites_arr {
                    let Some(obj) = item.as_object_mut() else {
                        continue;
                    };
                    let site_name = obj
                        .get("site")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_owned();
                    let tls = obj.get("tls").and_then(Value::as_bool).unwrap_or(false);
                    if let Some(&(rps, rx_bps, tx_bps, avg_ms, p95_ms)) =
                        per_site_live.get(&(site_name, tls))
                    {
                        obj.insert("rps".into(), Value::from(rps));
                        obj.insert("rx_bps".into(), Value::from(rx_bps));
                        obj.insert("tx_bps".into(), Value::from(tx_bps));
                        obj.insert("avg_ms".into(), Value::from(avg_ms));
                        obj.insert("p95_ms".into(), Value::from(p95_ms));
                    }
                }
            }

            if let Some(streams_arr) = raddy_obj.get_mut("streams").and_then(Value::as_array_mut) {
                for item in streams_arr {
                    let Some(obj) = item.as_object_mut() else {
                        continue;
                    };
                    let listener = obj
                        .get("listener")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if listener.is_empty() {
                        continue;
                    }
                    let sni = obj.get("sni").and_then(Value::as_str).unwrap_or("*").trim();
                    let mode = obj
                        .get("mode")
                        .and_then(Value::as_str)
                        .unwrap_or("tcp")
                        .trim();
                    let key = format!(
                        "{listener}|{}|{}",
                        if sni.is_empty() { "*" } else { sni },
                        if mode.is_empty() { "tcp" } else { mode }
                    );
                    if let Some(&(rx_bps, tx_bps)) = per_stream_live.get(&key) {
                        obj.insert("rx_bps".into(), Value::from(rx_bps));
                        obj.insert("tx_bps".into(), Value::from(tx_bps));
                    }
                }
            }
        }
    }

    let mut sites: Vec<SiteDeltaRecord> = site_deltas_by_name
        .into_values()
        .filter(SiteDeltaRecord::has_activity)
        .collect();
    sites.extend(
        stream_deltas
            .into_iter()
            .filter(SiteDeltaRecord::has_activity),
    );

    PollRollupBatch {
        ts: now,
        node: node_delta,
        sites,
    }
}

/// Persists a `PollRollupBatch` into both `'1m'` and `'1h'` time-bucket rollups.
pub async fn record_poll_rollups(
    pool: &PgPool,
    node_id: Uuid,
    batch: &PollRollupBatch,
) -> Result<(), sqlx::Error> {
    let bucket_1m = trunc_to_minute(batch.ts);
    let bucket_1h = trunc_to_hour(batch.ts);
    let n = &batch.node;

    let sample_inc: i64 = if n.record_gauge_sample { 1 } else { 0 };
    let cpu_add: f64 = if n.record_gauge_sample {
        n.cpu_pct
    } else {
        0.0
    };
    let mem_used_add: i64 = if n.record_gauge_sample {
        n.mem_used_bytes as i64
    } else {
        0
    };
    let active_add: i64 = if n.record_gauge_sample {
        n.active_conns as i64
    } else {
        0
    };

    let active_sites: Vec<&SiteDeltaRecord> =
        batch.sites.iter().filter(|s| s.has_activity()).collect();
    let mut b_kinds = Vec::with_capacity(active_sites.len());
    let mut b_names = Vec::with_capacity(active_sites.len());
    let mut b_r2 = Vec::with_capacity(active_sites.len());
    let mut b_r3 = Vec::with_capacity(active_sites.len());
    let mut b_r4 = Vec::with_capacity(active_sites.len());
    let mut b_r5 = Vec::with_capacity(active_sites.len());
    let mut b_conns = Vec::with_capacity(active_sites.len());
    let mut b_bi = Vec::with_capacity(active_sites.len());
    let mut b_bo = Vec::with_capacity(active_sites.len());
    let mut b_ue = Vec::with_capacity(active_sites.len());
    let mut b_rl = Vec::with_capacity(active_sites.len());
    let mut b_wb = Vec::with_capacity(active_sites.len());
    let mut b_dsum = Vec::with_capacity(active_sites.len());
    let mut b_dcnt = Vec::with_capacity(active_sites.len());
    let mut b_l0 = Vec::with_capacity(active_sites.len());
    let mut b_l1 = Vec::with_capacity(active_sites.len());
    let mut b_l2 = Vec::with_capacity(active_sites.len());
    let mut b_l3 = Vec::with_capacity(active_sites.len());
    let mut b_l4 = Vec::with_capacity(active_sites.len());
    let mut b_l5 = Vec::with_capacity(active_sites.len());
    let mut b_l6 = Vec::with_capacity(active_sites.len());
    for s in &active_sites {
        b_kinds.push(s.kind);
        b_names.push(s.site.as_str());
        b_r2.push(s.req_2xx as i64);
        b_r3.push(s.req_3xx as i64);
        b_r4.push(s.req_4xx as i64);
        b_r5.push(s.req_5xx as i64);
        b_conns.push(s.conns as i64);
        b_bi.push(s.bytes_in as i64);
        b_bo.push(s.bytes_out as i64);
        b_ue.push(s.upstream_errors as i64);
        b_rl.push(s.rate_limited as i64);
        b_wb.push(s.waf_blocked as i64);
        b_dsum.push(s.duration_micros_sum as i64);
        b_dcnt.push(s.duration_count as i64);
        b_l0.push(s.lat_buckets[0] as i64);
        b_l1.push(s.lat_buckets[1] as i64);
        b_l2.push(s.lat_buckets[2] as i64);
        b_l3.push(s.lat_buckets[3] as i64);
        b_l4.push(s.lat_buckets[4] as i64);
        b_l5.push(s.lat_buckets[5] as i64);
        b_l6.push(s.lat_buckets[6] as i64);
    }

    for (granularity, bucket_ts) in [("1m", bucket_1m), ("1h", bucket_1h)] {
        sqlx::query(
            "INSERT INTO stats_node_buckets (
                granularity, bucket_ts, node_id,
                req_2xx, req_3xx, req_4xx, req_5xx,
                http_bytes_in, http_bytes_out,
                stream_conns, stream_bytes_in, stream_bytes_out,
                rate_limited, waf_blocked, waf_detected, per_ip_rejected, upstream_errors, udp_sessions_dropped,
                active_conns_sum, active_conns_max,
                cpu_sum, cpu_max, mem_used_sum, mem_total_max,
                net_rx_bytes, net_tx_bytes, samples
             ) VALUES (
                $1, $2, $3,
                $4, $5, $6, $7,
                $8, $9,
                $10, $11, $12,
                $13, $14, $15, $16, $17, $27,
                $18, $19,
                $20, $21, $22, $23,
                $24, $25, $26
             )
             ON CONFLICT (granularity, bucket_ts, node_id) DO UPDATE SET
                req_2xx = stats_node_buckets.req_2xx + EXCLUDED.req_2xx,
                req_3xx = stats_node_buckets.req_3xx + EXCLUDED.req_3xx,
                req_4xx = stats_node_buckets.req_4xx + EXCLUDED.req_4xx,
                req_5xx = stats_node_buckets.req_5xx + EXCLUDED.req_5xx,
                http_bytes_in = stats_node_buckets.http_bytes_in + EXCLUDED.http_bytes_in,
                http_bytes_out = stats_node_buckets.http_bytes_out + EXCLUDED.http_bytes_out,
                stream_conns = stats_node_buckets.stream_conns + EXCLUDED.stream_conns,
                stream_bytes_in = stats_node_buckets.stream_bytes_in + EXCLUDED.stream_bytes_in,
                stream_bytes_out = stats_node_buckets.stream_bytes_out + EXCLUDED.stream_bytes_out,
                rate_limited = stats_node_buckets.rate_limited + EXCLUDED.rate_limited,
                waf_blocked = stats_node_buckets.waf_blocked + EXCLUDED.waf_blocked,
                waf_detected = stats_node_buckets.waf_detected + EXCLUDED.waf_detected,
                per_ip_rejected = stats_node_buckets.per_ip_rejected + EXCLUDED.per_ip_rejected,
                upstream_errors = stats_node_buckets.upstream_errors + EXCLUDED.upstream_errors,
                udp_sessions_dropped = stats_node_buckets.udp_sessions_dropped + EXCLUDED.udp_sessions_dropped,
                active_conns_sum = stats_node_buckets.active_conns_sum + EXCLUDED.active_conns_sum,
                active_conns_max = GREATEST(stats_node_buckets.active_conns_max, EXCLUDED.active_conns_max),
                cpu_sum = stats_node_buckets.cpu_sum + EXCLUDED.cpu_sum,
                cpu_max = GREATEST(stats_node_buckets.cpu_max, EXCLUDED.cpu_max),
                mem_used_sum = stats_node_buckets.mem_used_sum + EXCLUDED.mem_used_sum,
                mem_total_max = GREATEST(stats_node_buckets.mem_total_max, EXCLUDED.mem_total_max),
                net_rx_bytes = stats_node_buckets.net_rx_bytes + EXCLUDED.net_rx_bytes,
                net_tx_bytes = stats_node_buckets.net_tx_bytes + EXCLUDED.net_tx_bytes,
                samples = stats_node_buckets.samples + EXCLUDED.samples",
        )
        .bind(granularity)
        .bind(bucket_ts)
        .bind(node_id)
        .bind(n.req_2xx as i64)
        .bind(n.req_3xx as i64)
        .bind(n.req_4xx as i64)
        .bind(n.req_5xx as i64)
        .bind(n.http_bytes_in as i64)
        .bind(n.http_bytes_out as i64)
        .bind(n.stream_conns as i64)
        .bind(n.stream_bytes_in as i64)
        .bind(n.stream_bytes_out as i64)
        .bind(n.rate_limited as i64)
        .bind(n.waf_blocked as i64)
        .bind(n.waf_detected as i64)
        .bind(n.per_ip_rejected as i64)
        .bind(n.upstream_errors as i64)
        .bind(active_add)
        .bind(n.active_conns as i64)
        .bind(cpu_add)
        .bind(n.cpu_pct)
        .bind(mem_used_add)
        .bind(n.mem_total_bytes as i64)
        .bind(n.net_rx_bytes as i64)
        .bind(n.net_tx_bytes as i64)
        .bind(sample_inc)
        .bind(n.udp_sessions_dropped as i64)
        .execute(pool)
        .await?;

        if !active_sites.is_empty() {
            sqlx::query(
                "INSERT INTO stats_site_buckets (
                    granularity, bucket_ts, node_id, kind, site,
                    req_2xx, req_3xx, req_4xx, req_5xx, conns,
                    bytes_in, bytes_out, upstream_errors, rate_limited, waf_blocked,
                    duration_micros_sum, duration_count,
                    lat_le_1, lat_le_5, lat_le_25, lat_le_100, lat_le_500, lat_le_2000, lat_gt_2000
                 )
                 SELECT
                    $1, $2, $3, u.kind, u.site,
                    u.r2, u.r3, u.r4, u.r5, u.conns,
                    u.bi, u.bo, u.ue, u.rl, u.wb,
                    u.dsum, u.dcnt,
                    u.l0, u.l1, u.l2, u.l3, u.l4, u.l5, u.l6
                 FROM UNNEST(
                    $4::text[], $5::text[],
                    $6::bigint[], $7::bigint[], $8::bigint[], $9::bigint[], $10::bigint[],
                    $11::bigint[], $12::bigint[], $13::bigint[], $14::bigint[], $15::bigint[],
                    $16::bigint[], $17::bigint[],
                    $18::bigint[], $19::bigint[], $20::bigint[], $21::bigint[], $22::bigint[], $23::bigint[], $24::bigint[]
                 ) AS u(
                    kind, site,
                    r2, r3, r4, r5, conns,
                    bi, bo, ue, rl, wb,
                    dsum, dcnt,
                    l0, l1, l2, l3, l4, l5, l6
                 )
                 ON CONFLICT (granularity, bucket_ts, node_id, kind, site) DO UPDATE SET
                    req_2xx = stats_site_buckets.req_2xx + EXCLUDED.req_2xx,
                    req_3xx = stats_site_buckets.req_3xx + EXCLUDED.req_3xx,
                    req_4xx = stats_site_buckets.req_4xx + EXCLUDED.req_4xx,
                    req_5xx = stats_site_buckets.req_5xx + EXCLUDED.req_5xx,
                    conns = stats_site_buckets.conns + EXCLUDED.conns,
                    bytes_in = stats_site_buckets.bytes_in + EXCLUDED.bytes_in,
                    bytes_out = stats_site_buckets.bytes_out + EXCLUDED.bytes_out,
                    upstream_errors = stats_site_buckets.upstream_errors + EXCLUDED.upstream_errors,
                    rate_limited = stats_site_buckets.rate_limited + EXCLUDED.rate_limited,
                    waf_blocked = stats_site_buckets.waf_blocked + EXCLUDED.waf_blocked,
                    duration_micros_sum = stats_site_buckets.duration_micros_sum + EXCLUDED.duration_micros_sum,
                    duration_count = stats_site_buckets.duration_count + EXCLUDED.duration_count,
                    lat_le_1 = stats_site_buckets.lat_le_1 + EXCLUDED.lat_le_1,
                    lat_le_5 = stats_site_buckets.lat_le_5 + EXCLUDED.lat_le_5,
                    lat_le_25 = stats_site_buckets.lat_le_25 + EXCLUDED.lat_le_25,
                    lat_le_100 = stats_site_buckets.lat_le_100 + EXCLUDED.lat_le_100,
                    lat_le_500 = stats_site_buckets.lat_le_500 + EXCLUDED.lat_le_500,
                    lat_le_2000 = stats_site_buckets.lat_le_2000 + EXCLUDED.lat_le_2000,
                    lat_gt_2000 = stats_site_buckets.lat_gt_2000 + EXCLUDED.lat_gt_2000",
            )
            .bind(granularity)
            .bind(bucket_ts)
            .bind(node_id)
            .bind(&b_kinds)
            .bind(&b_names)
            .bind(&b_r2)
            .bind(&b_r3)
            .bind(&b_r4)
            .bind(&b_r5)
            .bind(&b_conns)
            .bind(&b_bi)
            .bind(&b_bo)
            .bind(&b_ue)
            .bind(&b_rl)
            .bind(&b_wb)
            .bind(&b_dsum)
            .bind(&b_dcnt)
            .bind(&b_l0)
            .bind(&b_l1)
            .bind(&b_l2)
            .bind(&b_l3)
            .bind(&b_l4)
            .bind(&b_l5)
            .bind(&b_l6)
            .execute(pool)
            .await?;
        }
    }

    Ok(())
}

/// Prunes `'1m'` rollup buckets older than 48 hours, `'1h'` rollup buckets older than
/// `hourly_retention_days` (minimum 90 days), `node_metrics` older than `configured_retention_days`,
/// and stale `audit_logs` / `config_revisions` beyond operational retention bounds.
pub async fn prune_old_stats_buckets(pool: &PgPool, configured_retention_days: i64) {
    let metrics_days = configured_retention_days.max(1);
    let hourly_days = configured_retention_days.max(90);
    if let Err(err) = sqlx::query(
        "DELETE FROM node_metrics WHERE recorded_at < NOW() - ($1::bigint * INTERVAL '1 day')",
    )
    .bind(metrics_days)
    .execute(pool)
    .await
    {
        warn!(%err, "failed to prune old node_metrics rows");
    }
    for q in [
        "DELETE FROM stats_node_buckets WHERE granularity = '1m' AND bucket_ts < NOW() - INTERVAL '48 hours'",
        "DELETE FROM stats_site_buckets WHERE granularity = '1m' AND bucket_ts < NOW() - INTERVAL '48 hours'",
    ] {
        if let Err(err) = sqlx::query(q).execute(pool).await {
            warn!(%err, "failed to prune 1m stats rollup buckets");
        }
    }
    for q in [
        "DELETE FROM stats_node_buckets WHERE granularity = '1h' AND bucket_ts < NOW() - ($1::bigint * INTERVAL '1 day')",
        "DELETE FROM stats_site_buckets WHERE granularity = '1h' AND bucket_ts < NOW() - ($1::bigint * INTERVAL '1 day')",
    ] {
        if let Err(err) = sqlx::query(q).bind(hourly_days).execute(pool).await {
            warn!(%err, "failed to prune 1h stats rollup buckets");
        }
    }
    // Bound audit_logs and config_revisions growth while preserving recent history per node/cluster.
    let _ = sqlx::query(
        "DELETE FROM audit_logs
         WHERE created_at < NOW() - ($1::bigint * INTERVAL '1 day')
           AND id < COALESCE((SELECT id FROM audit_logs ORDER BY id DESC OFFSET 1000 LIMIT 1), 0)",
    )
    .bind(hourly_days)
    .execute(pool)
    .await;
    let _ = sqlx::query(
        "DELETE FROM config_revisions cr
         WHERE cr.created_at < NOW() - ($1::bigint * INTERVAL '1 day')
           AND cr.id NOT IN (
               SELECT sub.id FROM (
                   SELECT id, ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY revision_num DESC) AS rn
                   FROM config_revisions
               ) sub
               WHERE sub.rn <= 50
           )",
    )
    .bind(hourly_days)
    .execute(pool)
    .await;
}

/// Idempotently backfills `stats_node_buckets` (`1h` and `1m`) from pre-existing `node_metrics`
/// snapshots on first startup after migration `0012` so charts display historical trends immediately.
pub async fn backfill_from_node_metrics_once(pool: &PgPool, configured_retention_days: i64) {
    let already_done: Option<(String,)> =
        match sqlx::query_as("SELECT value_text FROM stats_meta WHERE key = 'backfill_v1'")
            .fetch_optional(pool)
            .await
        {
            Ok(row) => row,
            Err(err) => {
                warn!(%err, "failed to query stats_meta backfill state");
                return;
            }
        };
    if already_done.is_some() {
        return;
    }

    let hourly_days = configured_retention_days.max(30);
    let backfill_sql = r#"
        WITH ordered AS (
            SELECT
                nm.node_id,
                nm.recorded_at,
                COALESCE((nm.payload->'raddy'->>'uptime_seconds')::bigint, 0) AS up,
                LAG(COALESCE((nm.payload->'raddy'->>'uptime_seconds')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS prev_up,
                COALESCE((nm.payload->'raddy'->'http_requests'->>'2xx')::bigint, 0) AS r2,
                LAG(COALESCE((nm.payload->'raddy'->'http_requests'->>'2xx')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pr2,
                COALESCE((nm.payload->'raddy'->'http_requests'->>'3xx')::bigint, 0) AS r3,
                LAG(COALESCE((nm.payload->'raddy'->'http_requests'->>'3xx')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pr3,
                COALESCE((nm.payload->'raddy'->'http_requests'->>'4xx')::bigint, 0) AS r4,
                LAG(COALESCE((nm.payload->'raddy'->'http_requests'->>'4xx')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pr4,
                COALESCE((nm.payload->'raddy'->'http_requests'->>'5xx')::bigint, 0) AS r5,
                LAG(COALESCE((nm.payload->'raddy'->'http_requests'->>'5xx')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pr5,
                COALESCE((nm.payload->'raddy'->>'http_bytes_in_total')::bigint, 0) AS hbi,
                LAG(COALESCE((nm.payload->'raddy'->>'http_bytes_in_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS phbi,
                COALESCE((nm.payload->'raddy'->>'http_bytes_out_total')::bigint, 0) AS hbo,
                LAG(COALESCE((nm.payload->'raddy'->>'http_bytes_out_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS phbo,
                COALESCE((nm.payload->'raddy'->'stream'->>'connections')::bigint, 0) AS sc,
                LAG(COALESCE((nm.payload->'raddy'->'stream'->>'connections')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS psc,
                COALESCE((nm.payload->'raddy'->'stream'->>'bytes_in')::bigint, 0) AS sbi,
                LAG(COALESCE((nm.payload->'raddy'->'stream'->>'bytes_in')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS psbi,
                COALESCE((nm.payload->'raddy'->'stream'->>'bytes_out')::bigint, 0) AS sbo,
                LAG(COALESCE((nm.payload->'raddy'->'stream'->>'bytes_out')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS psbo,
                COALESCE((nm.payload->'raddy'->>'rate_limited_total')::bigint, 0) AS rl,
                LAG(COALESCE((nm.payload->'raddy'->>'rate_limited_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS prl,
                COALESCE((nm.payload->'raddy'->>'waf_blocked_total')::bigint, 0) AS wb,
                LAG(COALESCE((nm.payload->'raddy'->>'waf_blocked_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pwb,
                COALESCE((nm.payload->'raddy'->>'waf_detected_total')::bigint, 0) AS wd,
                LAG(COALESCE((nm.payload->'raddy'->>'waf_detected_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pwd,
                COALESCE((nm.payload->'raddy'->>'per_ip_rejected_total')::bigint, 0) AS pir,
                LAG(COALESCE((nm.payload->'raddy'->>'per_ip_rejected_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS ppir,
                COALESCE((nm.payload->'raddy'->>'upstream_errors_total')::bigint, 0) AS ue,
                LAG(COALESCE((nm.payload->'raddy'->>'upstream_errors_total')::bigint, 0))
                    OVER (PARTITION BY nm.node_id ORDER BY nm.recorded_at) AS pue,
                COALESCE((nm.payload->'raddy'->'active_connections'->>'http')::bigint, 0)
                  + COALESCE((nm.payload->'raddy'->'active_connections'->>'https')::bigint, 0)
                  + COALESCE((nm.payload->'raddy'->'active_connections'->>'stream')::bigint, 0)
                  + COALESCE((nm.payload->'raddy'->'active_connections'->>'websocket')::bigint, 0) AS ac,
                COALESCE((nm.payload->'host'->>'cpu_usage_percent')::double precision, 0.0) AS cpu,
                COALESCE((nm.payload->'host'->>'memory_used_bytes')::bigint, 0) AS mu,
                COALESCE((nm.payload->'host'->>'memory_total_bytes')::bigint, 0) AS mt
            FROM node_metrics nm
            INNER JOIN nodes n ON n.id = nm.node_id
            WHERE nm.recorded_at >= NOW() - ($1::bigint * INTERVAL '1 day')
        ),
        deltas AS (
            SELECT
                node_id,
                recorded_at,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r2 >= pr2 THEN r2 - pr2 ELSE 0 END AS d2,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r3 >= pr3 THEN r3 - pr3 ELSE 0 END AS d3,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r4 >= pr4 THEN r4 - pr4 ELSE 0 END AS d4,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r5 >= pr5 THEN r5 - pr5 ELSE 0 END AS d5,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND hbi >= phbi THEN hbi - phbi ELSE 0 END AS dhbi,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND hbo >= phbo THEN hbo - phbo ELSE 0 END AS dhbo,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND sc >= psc THEN sc - psc ELSE 0 END AS dsc,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND sbi >= psbi THEN sbi - psbi ELSE 0 END AS dsbi,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND sbo >= psbo THEN sbo - psbo ELSE 0 END AS dsbo,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND rl >= prl THEN rl - prl ELSE 0 END AS drl,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND wb >= pwb THEN wb - pwb ELSE 0 END AS dwb,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND wd >= pwd THEN wd - pwd ELSE 0 END AS dwd,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND pir >= ppir THEN pir - ppir ELSE 0 END AS dpir,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND ue >= pue THEN ue - pue ELSE 0 END AS due,
                ac,
                cpu,
                mu,
                mt
            FROM ordered
        )
        INSERT INTO stats_node_buckets (
            granularity, bucket_ts, node_id,
            req_2xx, req_3xx, req_4xx, req_5xx,
            http_bytes_in, http_bytes_out,
            stream_conns, stream_bytes_in, stream_bytes_out,
            rate_limited, waf_blocked, waf_detected, per_ip_rejected, upstream_errors,
            active_conns_sum, active_conns_max,
            cpu_sum, cpu_max, mem_used_sum, mem_total_max, samples
        )
        SELECT
            g.gran,
            date_trunc(g.trunc_unit, d.recorded_at) AS bts,
            d.node_id,
            COALESCE(SUM(d.d2), 0)::bigint,
            COALESCE(SUM(d.d3), 0)::bigint,
            COALESCE(SUM(d.d4), 0)::bigint,
            COALESCE(SUM(d.d5), 0)::bigint,
            COALESCE(SUM(d.dhbi), 0)::bigint,
            COALESCE(SUM(d.dhbo), 0)::bigint,
            COALESCE(SUM(d.dsc), 0)::bigint,
            COALESCE(SUM(d.dsbi), 0)::bigint,
            COALESCE(SUM(d.dsbo), 0)::bigint,
            COALESCE(SUM(d.drl), 0)::bigint,
            COALESCE(SUM(d.dwb), 0)::bigint,
            COALESCE(SUM(d.dwd), 0)::bigint,
            COALESCE(SUM(d.dpir), 0)::bigint,
            COALESCE(SUM(d.due), 0)::bigint,
            COALESCE(SUM(d.ac), 0)::bigint,
            COALESCE(MAX(d.ac), 0)::bigint,
            COALESCE(SUM(d.cpu), 0.0)::double precision,
            COALESCE(MAX(d.cpu), 0.0)::double precision,
            COALESCE(SUM(d.mu), 0)::bigint,
            COALESCE(MAX(d.mt), 0)::bigint,
            COUNT(*)::bigint
        FROM deltas d
        CROSS JOIN (VALUES ('1h', 'hour'), ('1m', 'minute')) AS g(gran, trunc_unit)
        WHERE (g.gran = '1h' OR d.recorded_at >= NOW() - INTERVAL '48 hours')
        GROUP BY g.gran, date_trunc(g.trunc_unit, d.recorded_at), d.node_id
        ON CONFLICT (granularity, bucket_ts, node_id) DO NOTHING
    "#;

    let backfill_site_sql = r#"
        WITH site_raw AS (
            SELECT
                nm.node_id,
                nm.recorded_at,
                COALESCE((nm.payload->'raddy'->>'uptime_seconds')::bigint, 0) AS up,
                LOWER(TRIM(COALESCE(s.elem->>'site', ''))) AS site,
                SUM(COALESCE((s.elem->'requests'->>'2xx')::bigint, 0))::bigint AS r2,
                SUM(COALESCE((s.elem->'requests'->>'3xx')::bigint, 0))::bigint AS r3,
                SUM(COALESCE((s.elem->'requests'->>'4xx')::bigint, 0))::bigint AS r4,
                SUM(COALESCE((s.elem->'requests'->>'5xx')::bigint, 0))::bigint AS r5,
                SUM(COALESCE((s.elem->>'bytes_in')::bigint, 0))::bigint AS bi,
                SUM(COALESCE((s.elem->>'bytes_out')::bigint, 0))::bigint AS bo,
                SUM(COALESCE((s.elem->>'upstream_errors')::bigint, 0))::bigint AS ue,
                SUM(COALESCE((s.elem->>'rate_limited')::bigint, 0))::bigint AS rl,
                SUM(COALESCE((s.elem->>'waf_blocked')::bigint, 0))::bigint AS wb,
                SUM(
                    COALESCE(
                        (s.elem->>'duration_micros_sum')::bigint,
                        ROUND(COALESCE((s.elem->>'duration_seconds_sum')::double precision, 0.0) * 1000000.0)::bigint
                    )
                )::bigint AS dsum,
                SUM(COALESCE((s.elem->>'duration_count')::bigint, 0))::bigint AS dcnt,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'le_1')::bigint, 0))::bigint AS b0,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'le_5')::bigint, 0))::bigint AS b1,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'le_25')::bigint, 0))::bigint AS b2,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'le_100')::bigint, 0))::bigint AS b3,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'le_500')::bigint, 0))::bigint AS b4,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'le_2000')::bigint, 0))::bigint AS b5,
                SUM(COALESCE((s.elem->'latency_buckets_ms'->>'gt_2000')::bigint, 0))::bigint AS b6
            FROM node_metrics nm
            INNER JOIN nodes n ON n.id = nm.node_id
            CROSS JOIN LATERAL jsonb_array_elements(nm.payload->'raddy'->'sites') AS s(elem)
            WHERE nm.recorded_at >= NOW() - ($1::bigint * INTERVAL '1 day')
              AND jsonb_typeof(nm.payload->'raddy'->'sites') = 'array'
              AND TRIM(COALESCE(s.elem->>'site', '')) <> ''
            GROUP BY
                nm.node_id,
                nm.recorded_at,
                COALESCE((nm.payload->'raddy'->>'uptime_seconds')::bigint, 0),
                LOWER(TRIM(COALESCE(s.elem->>'site', '')))
        ),
        site_ordered AS (
            SELECT
                sr.*,
                LAG(sr.up) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS prev_up,
                LAG(sr.r2) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pr2,
                LAG(sr.r3) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pr3,
                LAG(sr.r4) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pr4,
                LAG(sr.r5) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pr5,
                LAG(sr.bi) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pbi,
                LAG(sr.bo) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pbo,
                LAG(sr.ue) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pue,
                LAG(sr.rl) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS prl,
                LAG(sr.wb) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pwb,
                LAG(sr.dsum) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pdsum,
                LAG(sr.dcnt) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pdcnt,
                LAG(sr.b0) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb0,
                LAG(sr.b1) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb1,
                LAG(sr.b2) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb2,
                LAG(sr.b3) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb3,
                LAG(sr.b4) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb4,
                LAG(sr.b5) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb5,
                LAG(sr.b6) OVER (PARTITION BY sr.node_id, sr.site ORDER BY sr.recorded_at) AS pb6
            FROM site_raw sr
        ),
        site_deltas AS (
            SELECT
                node_id,
                recorded_at,
                site,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r2 >= pr2 THEN r2 - pr2 ELSE 0 END AS d2,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r3 >= pr3 THEN r3 - pr3 ELSE 0 END AS d3,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r4 >= pr4 THEN r4 - pr4 ELSE 0 END AS d4,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND r5 >= pr5 THEN r5 - pr5 ELSE 0 END AS d5,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND bi >= pbi THEN bi - pbi ELSE 0 END AS dbi,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND bo >= pbo THEN bo - pbo ELSE 0 END AS dbo,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND ue >= pue THEN ue - pue ELSE 0 END AS due,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND rl >= prl THEN rl - prl ELSE 0 END AS drl,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND wb >= pwb THEN wb - pwb ELSE 0 END AS dwb,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND dsum >= pdsum THEN dsum - pdsum ELSE 0 END AS ddsum,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND dcnt >= pdcnt THEN dcnt - pdcnt ELSE 0 END AS ddcnt,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b0 >= pb0 THEN b0 - pb0 ELSE 0 END AS db0,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b1 >= pb1 THEN b1 - pb1 ELSE 0 END AS db1,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b2 >= pb2 THEN b2 - pb2 ELSE 0 END AS db2,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b3 >= pb3 THEN b3 - pb3 ELSE 0 END AS db3,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b4 >= pb4 THEN b4 - pb4 ELSE 0 END AS db4,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b5 >= pb5 THEN b5 - pb5 ELSE 0 END AS db5,
                CASE WHEN prev_up IS NOT NULL AND up >= prev_up AND b6 >= pb6 THEN b6 - pb6 ELSE 0 END AS db6
            FROM site_ordered
        )
        INSERT INTO stats_site_buckets (
            granularity, bucket_ts, node_id, kind, site,
            req_2xx, req_3xx, req_4xx, req_5xx, conns,
            bytes_in, bytes_out, upstream_errors, rate_limited, waf_blocked,
            duration_micros_sum, duration_count,
            lat_le_1, lat_le_5, lat_le_25, lat_le_100, lat_le_500, lat_le_2000, lat_gt_2000
        )
        SELECT
            g.gran,
            date_trunc(g.trunc_unit, sd.recorded_at) AS bts,
            sd.node_id,
            'http',
            sd.site,
            COALESCE(SUM(sd.d2), 0)::bigint,
            COALESCE(SUM(sd.d3), 0)::bigint,
            COALESCE(SUM(sd.d4), 0)::bigint,
            COALESCE(SUM(sd.d5), 0)::bigint,
            0::bigint,
            COALESCE(SUM(sd.dbi), 0)::bigint,
            COALESCE(SUM(sd.dbo), 0)::bigint,
            COALESCE(SUM(sd.due), 0)::bigint,
            COALESCE(SUM(sd.drl), 0)::bigint,
            COALESCE(SUM(sd.dwb), 0)::bigint,
            COALESCE(SUM(sd.ddsum), 0)::bigint,
            COALESCE(SUM(sd.ddcnt), 0)::bigint,
            COALESCE(SUM(sd.db0), 0)::bigint,
            COALESCE(SUM(sd.db1), 0)::bigint,
            COALESCE(SUM(sd.db2), 0)::bigint,
            COALESCE(SUM(sd.db3), 0)::bigint,
            COALESCE(SUM(sd.db4), 0)::bigint,
            COALESCE(SUM(sd.db5), 0)::bigint,
            COALESCE(SUM(sd.db6), 0)::bigint
        FROM site_deltas sd
        CROSS JOIN (VALUES ('1h', 'hour'), ('1m', 'minute')) AS g(gran, trunc_unit)
        WHERE (g.gran = '1h' OR sd.recorded_at >= NOW() - INTERVAL '48 hours')
        GROUP BY g.gran, date_trunc(g.trunc_unit, sd.recorded_at), sd.node_id, sd.site
        ON CONFLICT (granularity, bucket_ts, node_id, kind, site) DO NOTHING
    "#;

    match sqlx::query(backfill_sql)
        .bind(hourly_days)
        .execute(pool)
        .await
    {
        Ok(res) => {
            if let Err(err) = sqlx::query(backfill_site_sql)
                .bind(hourly_days)
                .execute(pool)
                .await
            {
                warn!(%err, "failed to backfill stats_site_buckets from node_metrics");
            }
            info!(
                buckets_inserted = res.rows_affected(),
                "backfilled historical stats_node_buckets from node_metrics"
            );
            let _ = sqlx::query(
                "INSERT INTO stats_meta (key, value_text, updated_at)
                 VALUES ('backfill_v1', 'done', NOW())
                 ON CONFLICT (key) DO UPDATE SET value_text = 'done', updated_at = NOW()",
            )
            .execute(pool)
            .await;
        }
        Err(err) => {
            warn!(%err, "failed to backfill stats_node_buckets from node_metrics");
        }
    }
}

// ---------------------------------------------------------------------------
// Analytics Query Engine (Flexible Presets `5m..90d`, `<N>m|h|d`, & ISO `from`/`to`)
// ---------------------------------------------------------------------------

pub const MIN_STATS_WINDOW_SECS: i64 = 60;
pub const MAX_STATS_WINDOW_SECS: i64 = 90 * 86_400;
pub const RECENT_1M_CUTOFF_SECS: i64 = 48 * 3600;

pub fn choose_bucket_secs(span_secs: i64, granularity: &str) -> i64 {
    let span = span_secs.max(MIN_STATS_WINDOW_SECS);
    let candidates: &[i64] = if granularity == "1m" {
        &[60, 120, 180, 300, 600, 900, 1200, 1800, 3600]
    } else {
        &[3600, 7200, 10800, 14400, 21600, 28800, 43200, 64800, 86400]
    };
    for &step in candidates {
        let points = (span + step - 1) / step;
        if points <= 105 {
            return step;
        }
    }
    *candidates.last().unwrap_or(&86_400)
}

pub fn parse_duration_range(raw: Option<&str>) -> Result<(i64, String), String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((3600, "1h".to_owned()));
    };
    let low = trimmed.to_ascii_lowercase();
    let (num_str, unit_secs, unit_ch) = if let Some(n) = low.strip_suffix('m') {
        (n, 60_u64, 'm')
    } else if let Some(n) = low.strip_suffix('h') {
        (n, 3600_u64, 'h')
    } else if let Some(n) = low.strip_suffix('d') {
        (n, 86_400_u64, 'd')
    } else {
        return Err(format!(
            "invalid range {trimmed:?}; expected preset (5m..90d) or <N>m / <N>h / <N>d duration"
        ));
    };
    if num_str.is_empty() || !num_str.chars().all(|c| c.is_ascii_digit()) {
        return Err(format!(
            "invalid range {trimmed:?}; expected non-negative integer duration with m, h, or d suffix"
        ));
    }
    let count: u64 = num_str
        .parse()
        .map_err(|_| format!("invalid range duration {trimmed:?}"))?;
    let raw_secs = count.saturating_mul(unit_secs);
    let clamped_secs =
        raw_secs.clamp(MIN_STATS_WINDOW_SECS as u64, MAX_STATS_WINDOW_SECS as u64) as i64;
    let label = if raw_secs < MIN_STATS_WINDOW_SECS as u64 {
        "1m".to_owned()
    } else if raw_secs > MAX_STATS_WINDOW_SECS as u64 {
        "90d".to_owned()
    } else {
        format!("{count}{unit_ch}")
    };
    Ok((clamped_secs, label))
}

pub fn parse_iso_utc(raw: &str, field: &str) -> Result<DateTime<Utc>, String> {
    let s = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Ok(dt.with_timezone(&Utc));
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
    ] {
        if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(s, fmt) {
            return Ok(ndt.and_utc());
        }
    }
    Err(format!(
        "invalid '{field}' timestamp {raw:?}; expected ISO-8601 / RFC3339 UTC timestamp"
    ))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatsRange {
    window_secs: i64,
    label: String,
}

impl StatsRange {
    pub fn parse(raw: Option<&str>) -> Result<Self, String> {
        let (window_secs, label) = parse_duration_range(raw)?;
        Ok(Self { window_secs, label })
    }

    pub fn as_str(&self) -> &str {
        &self.label
    }

    pub fn table_granularity(&self) -> &'static str {
        if self.window_secs <= RECENT_1M_CUTOFF_SECS {
            "1m"
        } else {
            "1h"
        }
    }

    pub fn step_secs(&self) -> i64 {
        choose_bucket_secs(self.window_secs, self.table_granularity())
    }

    pub fn bucket_count(&self) -> usize {
        let step = self.step_secs();
        ((self.window_secs + step - 1) / step).max(1) as usize
    }

    pub fn total_window_secs(&self) -> i64 {
        self.window_secs
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedStatsWindow {
    pub range_label: String,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub span_secs: i64,
    pub granularity: &'static str,
    pub bucket_secs: i64,
    pub aligned_start: i64,
    pub bucket_count: usize,
    pub query_since: DateTime<Utc>,
    pub query_until_exclusive: DateTime<Utc>,
}

impl ResolvedStatsWindow {
    pub fn resolve(query: &StatsQuery, now: DateTime<Utc>) -> Result<Self, String> {
        let from_opt = match query
            .from
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(s) => Some(parse_iso_utc(s, "from")?),
            None => None,
        };
        let to_opt = match query.to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_iso_utc(s, "to")?),
            None => None,
        };

        let (from, to, range_label, explicit_bounds) = match (from_opt, to_opt) {
            (Some(f), Some(t)) => {
                if f >= t {
                    return Err("'from' timestamp must be strictly earlier than 'to'".into());
                }
                let span = (t - f).num_seconds();
                if span > MAX_STATS_WINDOW_SECS {
                    return Err(format!(
                        "requested time span ({span}s) exceeds maximum allowed 90 days"
                    ));
                }
                (f, t, "custom".to_owned(), true)
            }
            (Some(f), None) => {
                if f >= now {
                    return Err(
                        "'from' timestamp must be strictly earlier than current time".into(),
                    );
                }
                let span = (now - f).num_seconds();
                if span > MAX_STATS_WINDOW_SECS {
                    return Err(format!(
                        "requested time span ({span}s) exceeds maximum allowed 90 days"
                    ));
                }
                (f, now, "custom".to_owned(), true)
            }
            (None, Some(t)) => {
                let (dur_secs, lbl) = parse_duration_range(query.range.as_deref())?;
                let f = t - Duration::seconds(dur_secs);
                (f, t, lbl, true)
            }
            (None, None) => {
                let (dur_secs, lbl) = parse_duration_range(query.range.as_deref())?;
                let f = now - Duration::seconds(dur_secs);
                (f, now, lbl, false)
            }
        };

        let span_secs = (to - from).num_seconds().max(1);
        let recent_cutoff = now - Duration::seconds(RECENT_1M_CUTOFF_SECS);
        let granularity = if span_secs <= RECENT_1M_CUTOFF_SECS && from >= recent_cutoff {
            "1m"
        } else {
            "1h"
        };
        let bucket_secs = choose_bucket_secs(span_secs, granularity);

        let (aligned_start, bucket_count, query_since, query_until_exclusive) = if explicit_bounds {
            let start_grid = from.timestamp().div_euclid(bucket_secs) * bucket_secs;
            let exact_boundary =
                to.timestamp() % bucket_secs == 0 && to.timestamp_subsec_nanos() == 0;
            let end_for_grid = if exact_boundary && to.timestamp() > start_grid {
                to.timestamp() - 1
            } else {
                to.timestamp().max(start_grid)
            };
            let last_grid = end_for_grid.div_euclid(bucket_secs) * bucket_secs;
            let count = (((last_grid - start_grid) / bucket_secs) + 1).max(1) as usize;

            let q_since = if granularity == "1m" {
                trunc_to_minute(from)
            } else {
                trunc_to_hour(from)
            };
            let unit_exact = if granularity == "1m" {
                to.second() == 0 && to.timestamp_subsec_nanos() == 0
            } else {
                to.minute() == 0 && to.second() == 0 && to.timestamp_subsec_nanos() == 0
            };
            let q_until = if unit_exact && to > q_since {
                to
            } else {
                to + Duration::milliseconds(1)
            };
            (start_grid, count, q_since, q_until)
        } else {
            let count = ((span_secs + bucket_secs - 1) / bucket_secs).max(1) as usize;
            let aligned_end = now.timestamp().div_euclid(bucket_secs) * bucket_secs;
            let start_grid = aligned_end - ((count as i64 - 1) * bucket_secs);
            let q_since = Utc.timestamp_opt(start_grid, 0).single().unwrap_or(from);
            (start_grid, count, q_since, to + Duration::seconds(1))
        };

        Ok(Self {
            range_label,
            from,
            to,
            span_secs,
            granularity,
            bucket_secs,
            aligned_start,
            bucket_count,
            query_since,
            query_until_exclusive,
        })
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct StatsQuery {
    pub range: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub group_id: Option<Uuid>,
    pub node_id: Option<Uuid>,
    pub site: Option<String>,
}

#[derive(Debug, FromRow)]
struct NodeBucketDbRow {
    bucket_ts: DateTime<Utc>,
    node_id: Uuid,
    req_2xx: i64,
    req_3xx: i64,
    req_4xx: i64,
    req_5xx: i64,
    http_bytes_in: i64,
    http_bytes_out: i64,
    stream_conns: i64,
    stream_bytes_in: i64,
    stream_bytes_out: i64,
    rate_limited: i64,
    waf_blocked: i64,
    waf_detected: i64,
    per_ip_rejected: i64,
    upstream_errors: i64,
    udp_sessions_dropped: i64,
    active_conns_sum: i64,
    active_conns_max: i64,
    cpu_sum: f64,
    cpu_max: f64,
    mem_used_sum: i64,
    mem_total_max: i64,
    net_rx_bytes: i64,
    net_tx_bytes: i64,
    samples: i64,
}

#[derive(Debug, FromRow)]
struct SiteBucketDbRow {
    bucket_ts: DateTime<Utc>,
    node_id: Uuid,
    site: String,
    req_2xx: i64,
    req_3xx: i64,
    req_4xx: i64,
    req_5xx: i64,
    bytes_in: i64,
    bytes_out: i64,
    upstream_errors: i64,
    rate_limited: i64,
    waf_blocked: i64,
    duration_micros_sum: i64,
    duration_count: i64,
    lat_le_1: i64,
    lat_le_5: i64,
    lat_le_25: i64,
    lat_le_100: i64,
    lat_le_500: i64,
    lat_le_2000: i64,
    lat_gt_2000: i64,
}

#[derive(Debug, FromRow)]
struct StreamAggDbRow {
    site: String,
    conns: i64,
    bytes_in: i64,
    bytes_out: i64,
    upstream_errors: i64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct StatsSeriesPoint {
    pub ts: DateTime<Utc>,
    pub rps_total: f64,
    pub rps_2xx: f64,
    pub rps_3xx: f64,
    pub rps_4xx: f64,
    pub rps_5xx: f64,
    pub req_total: u64,
    pub req_2xx: u64,
    pub req_3xx: u64,
    pub req_4xx: u64,
    pub req_5xx: u64,
    pub http_bps_in: u64,
    pub http_bps_out: u64,
    pub stream_bps_in: u64,
    pub stream_bps_out: u64,
    pub total_bps_in: u64,
    pub total_bps_out: u64,
    pub cpu_avg: f64,
    pub cpu_max: f64,
    pub mem_pct: f64,
    pub active_conns: u64,
    pub avg_ms: f64,
    pub p95_ms: f64,
    pub rate_limited: u64,
    pub waf_blocked: u64,
    pub upstream_errors: u64,
}

#[derive(Debug, Clone, Default)]
struct SeriesAccum {
    req_2xx: u64,
    req_3xx: u64,
    req_4xx: u64,
    req_5xx: u64,
    http_bytes_in: u64,
    http_bytes_out: u64,
    stream_bytes_in: u64,
    stream_bytes_out: u64,
    cpu_sum: f64,
    cpu_max: f64,
    mem_used_sum: u64,
    mem_total_sum: u64,
    active_conns_sum: u64,
    active_conns_max: u64,
    samples: u64,
    dur_micros_sum: u64,
    dur_count: u64,
    lat_buckets: [u64; 7],
    rate_limited: u64,
    waf_blocked: u64,
    upstream_errors: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SiteNodeSplit {
    pub node_id: Uuid,
    pub node_name: String,
    pub region: String,
    pub status: String,
    pub group_id: Option<Uuid>,
    pub group_name: Option<String>,
    pub group_color: Option<String>,
    pub requests: u64,
    pub live_rps: f64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub avg_ms: f64,
    pub p95_ms: f64,
    pub error_5xx: u64,
    pub share_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SiteStatsRow {
    pub site: String,
    pub tls: bool,
    pub cert_expiry_secs: Option<i64>,
    pub telemetry_source: &'static str, // "native" | "node_inferred" | "configured"
    pub nodes_serving: usize,
    pub node_splits: Vec<SiteNodeSplit>,
    pub active_requests: i64,
    pub total_requests: u64,
    pub req_2xx: u64,
    pub req_3xx: u64,
    pub req_4xx: u64,
    pub req_5xx: u64,
    pub error_5xx_pct: f64,
    pub live_rps: f64,
    pub live_rx_bps: u64,
    pub live_tx_bps: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub total_bytes: u64,
    pub traffic_share_pct: f64,
    pub avg_ms: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub rate_limited: u64,
    pub waf_blocked: u64,
    pub upstream_errors: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeStatsRow {
    pub node_id: Uuid,
    pub name: String,
    pub host: String,
    pub region: String,
    pub status: String,
    pub raddy_healthy: bool,
    pub raddy_version: Option<String>,
    pub agent_version: Option<String>,
    pub group_id: Option<Uuid>,
    pub group_name: Option<String>,
    pub group_color: Option<String>,
    pub cpu_pct: f64,
    pub cpu_avg_range_pct: f64,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub mem_pct: f64,
    pub disk_used_bytes: Option<u64>,
    pub disk_total_bytes: Option<u64>,
    pub load_avg_1m: f64,
    pub host_net_rx_bps: u64,
    pub host_net_tx_bps: u64,
    pub net_rx_bytes: u64,
    pub net_tx_bytes: u64,
    pub total_requests: u64,
    pub req_2xx: u64,
    pub req_3xx: u64,
    pub req_4xx: u64,
    pub req_5xx: u64,
    pub error_5xx_pct: f64,
    pub live_rps: f64,
    pub http_bytes_in: u64,
    pub http_bytes_out: u64,
    pub live_http_bps_in: u64,
    pub live_http_bps_out: u64,
    pub stream_conns: u64,
    pub stream_bytes_in: u64,
    pub stream_bytes_out: u64,
    pub live_stream_bps_in: u64,
    pub live_stream_bps_out: u64,
    pub total_bytes_in: u64,
    pub total_bytes_out: u64,
    pub live_bps_in: u64,
    pub live_bps_out: u64,
    pub upstream_errors: u64,
    pub rate_limited: u64,
    pub waf_blocked: u64,
    pub active_conns: u64,
    pub uptime_secs: u64,
    pub since_reload_secs: u64,
    pub has_site_telemetry: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct GroupStatsRow {
    pub group_id: Option<Uuid>,
    pub name: String,
    pub color: String,
    pub node_count: usize,
    pub online_count: usize,
    pub cpu_avg_pct: f64,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub mem_pct: f64,
    pub total_requests: u64,
    pub live_rps: f64,
    pub error_5xx_pct: f64,
    pub http_bytes_in: u64,
    pub http_bytes_out: u64,
    pub stream_bytes_in: u64,
    pub stream_bytes_out: u64,
    pub total_bytes_in: u64,
    pub total_bytes_out: u64,
    pub live_bps_in: u64,
    pub live_bps_out: u64,
    pub active_conns: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct StreamStatsRow {
    pub listener: String,
    pub sni: String,
    pub mode: String,
    pub nodes_serving: usize,
    pub active_conns: u64,
    pub total_conns: u64,
    pub range_conns: u64,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub total_bytes: u64,
    pub live_bps_in: u64,
    pub live_bps_out: u64,
    pub dial_errors: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct L4BackendStatsRow {
    pub node_id: Uuid,
    pub node_name: String,
    pub region: String,
    pub listener: String,
    pub upstream: String,
    pub healthy: bool,
    pub active_conns: u64,
    pub total_conns: u64,
    pub dial_errors: u64,
    pub latency_ms: f64,
}

/// Extracts concrete (non-placeholder) configured HTTP/HTTPS site labels from a Caddyfile or
/// JSON config body so `rc.14` nodes without native `"sites"` metrics still list their sites.
fn discover_configured_sites_from_body(format: &str, body: &str) -> Vec<(String, bool)> {
    let mut found = Vec::new();
    let mut seen = BTreeSet::new();
    if format == "json" {
        if let Ok(val) = serde_json::from_str::<Value>(body)
            && let Some(sites) = val.get("sites").and_then(Value::as_array)
        {
            for s in sites {
                let tls = s.get("tls").and_then(Value::as_bool).unwrap_or(true)
                    || s.get("tls_internal")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                if let Some(hosts) = s.get("hosts").and_then(Value::as_array) {
                    for h in hosts {
                        if let Some(hs) = h.as_str() {
                            let clean = hs.trim();
                            if !clean.is_empty()
                                && !clean.contains("{{")
                                && seen.insert(clean.to_owned())
                            {
                                found.push((clean.to_owned(), tls));
                            }
                        }
                    }
                }
            }
        }
        return found;
    }

    // Caddyfile top-level site block scanner (depth 0 lines ending with `{`)
    let mut depth = 0i32;
    for raw_line in body.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if depth == 0 && line.ends_with('{') && line != "{" {
            let head = line.trim_end_matches('{').trim();
            if !head.starts_with("tcp://")
                && !head.starts_with("tls://")
                && !head.starts_with("udp://")
                && !head.starts_with("quic://")
            {
                for part in head.split(',') {
                    let token = part.trim();
                    if token.is_empty() || token.contains("{{") || token.starts_with('(') {
                        continue;
                    }
                    let (label, tls) = if let Some(rest) = token.strip_prefix("https://") {
                        (rest.trim(), true)
                    } else if let Some(rest) = token.strip_prefix("http://") {
                        (rest.trim(), false)
                    } else if token.starts_with(':') {
                        (token, token == ":443")
                    } else {
                        (token, !token.ends_with(":80"))
                    };
                    if !label.is_empty() && seen.insert(label.to_owned()) {
                        found.push((label.to_owned(), tls));
                    }
                }
            }
        }
        for ch in line.chars() {
            if ch == '{' {
                depth += 1;
            } else if ch == '}' {
                depth = (depth - 1).max(0);
            }
        }
    }
    found
}

pub async fn compute_analytics(state: &AppState, query: &StatsQuery) -> Result<Value, String> {
    let now = Utc::now();
    let win = ResolvedStatsWindow::resolve(query, now)?;
    let step_secs = win.bucket_secs;
    let bucket_count = win.bucket_count;
    let aligned_start = win.aligned_start;
    let gran = win.granularity;

    type AnalyticsQueryRows = (
        Vec<NodeRow>,
        Vec<NodeGroupRow>,
        Vec<TemplateRow>,
        Vec<NodeBucketDbRow>,
        Vec<SiteBucketDbRow>,
        Vec<StreamAggDbRow>,
    );
    let (all_nodes, groups, templates, node_buckets, http_site_buckets, stream_agg_rows): AnalyticsQueryRows =
        tokio::try_join!(
            sqlx::query_as("SELECT * FROM nodes ORDER BY name ASC").fetch_all(&state.db),
            sqlx::query_as("SELECT * FROM node_groups ORDER BY sort_order ASC, name ASC")
                .fetch_all(&state.db),
            sqlx::query_as("SELECT * FROM templates").fetch_all(&state.db),
            sqlx::query_as(
                "SELECT bucket_ts, node_id, req_2xx, req_3xx, req_4xx, req_5xx,
                    http_bytes_in, http_bytes_out, stream_conns, stream_bytes_in, stream_bytes_out,
                    rate_limited, waf_blocked, waf_detected, per_ip_rejected, upstream_errors, udp_sessions_dropped,
                    active_conns_sum, active_conns_max, cpu_sum, cpu_max,
                    mem_used_sum, mem_total_max, net_rx_bytes, net_tx_bytes, samples
             FROM stats_node_buckets
             WHERE granularity = $1 AND bucket_ts >= $2 AND bucket_ts < $3
               AND ($4::uuid IS NULL OR node_id = $4)",
            )
            .bind(gran)
            .bind(win.query_since)
            .bind(win.query_until_exclusive)
            .bind(query.node_id)
            .fetch_all(&state.db),
            sqlx::query_as(
                "SELECT bucket_ts, node_id, site, req_2xx, req_3xx, req_4xx, req_5xx,
                    bytes_in, bytes_out, upstream_errors, rate_limited, waf_blocked,
                    duration_micros_sum, duration_count,
                    lat_le_1, lat_le_5, lat_le_25, lat_le_100, lat_le_500, lat_le_2000, lat_gt_2000
             FROM stats_site_buckets
             WHERE kind = 'http' AND granularity = $1 AND bucket_ts >= $2 AND bucket_ts < $3
               AND ($4::uuid IS NULL OR node_id = $4)",
            )
            .bind(gran)
            .bind(win.query_since)
            .bind(win.query_until_exclusive)
            .bind(query.node_id)
            .fetch_all(&state.db),
            sqlx::query_as(
                "SELECT site,
                    COALESCE(SUM(conns), 0)::bigint AS conns,
                    COALESCE(SUM(bytes_in), 0)::bigint AS bytes_in,
                    COALESCE(SUM(bytes_out), 0)::bigint AS bytes_out,
                    COALESCE(SUM(upstream_errors), 0)::bigint AS upstream_errors
             FROM stats_site_buckets s
             INNER JOIN nodes n ON n.id = s.node_id
             WHERE s.kind = 'stream' AND s.granularity = $1 AND s.bucket_ts >= $2 AND s.bucket_ts < $3
               AND ($4::uuid IS NULL OR s.node_id = $4)
               AND ($5::uuid IS NULL OR n.group_id = $5)
             GROUP BY s.site",
            )
            .bind(gran)
            .bind(win.query_since)
            .bind(win.query_until_exclusive)
            .bind(query.node_id)
            .bind(query.group_id)
            .fetch_all(&state.db),
        )
        .map_err(|e| format!("database query error: {e}"))?;

    let group_map: HashMap<Uuid, &NodeGroupRow> = groups.iter().map(|g| (g.id, g)).collect();
    let tpl_map: HashMap<Uuid, &TemplateRow> = templates.iter().map(|t| (t.id, t)).collect();

    // Filter matching nodes by group_id and node_id
    let matching_nodes: Vec<&NodeRow> = all_nodes
        .iter()
        .filter(|n| {
            if let Some(gid) = query.group_id
                && n.group_id != Some(gid)
            {
                return false;
            }
            if let Some(nid) = query.node_id
                && n.id != nid
            {
                return false;
            }
            true
        })
        .collect();
    let matching_ids: BTreeSet<Uuid> = matching_nodes.iter().map(|n| n.id).collect();
    let node_by_id: HashMap<Uuid, &NodeRow> = matching_nodes.iter().map(|n| (n.id, *n)).collect();

    let selected_site_filter = query
        .site
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    // Aggregate per-node range totals
    #[derive(Default)]
    struct NodeRangeAgg {
        req_2xx: u64,
        req_3xx: u64,
        req_4xx: u64,
        req_5xx: u64,
        http_bytes_in: u64,
        http_bytes_out: u64,
        stream_conns: u64,
        stream_bytes_in: u64,
        stream_bytes_out: u64,
        rate_limited: u64,
        waf_blocked: u64,
        waf_detected: u64,
        per_ip_rejected: u64,
        upstream_errors: u64,
        udp_sessions_dropped: u64,
        net_rx_bytes: u64,
        net_tx_bytes: u64,
        cpu_sum: f64,
        samples: u64,
    }
    let mut node_range_map: HashMap<Uuid, NodeRangeAgg> = HashMap::new();
    let mut series_acc = vec![SeriesAccum::default(); bucket_count];

    let slot_for_ts = |ts: DateTime<Utc>| -> Option<usize> {
        let ep = ts.timestamp();
        if ep < aligned_start {
            return None;
        }
        let idx = ((ep - aligned_start) / step_secs) as usize;
        if idx < bucket_count {
            Some(idx)
        } else {
            Some(bucket_count - 1)
        }
    };

    for nb in &node_buckets {
        if !matching_ids.contains(&nb.node_id) {
            continue;
        }
        let agg = node_range_map.entry(nb.node_id).or_default();
        agg.req_2xx += nb.req_2xx.max(0) as u64;
        agg.req_3xx += nb.req_3xx.max(0) as u64;
        agg.req_4xx += nb.req_4xx.max(0) as u64;
        agg.req_5xx += nb.req_5xx.max(0) as u64;
        agg.http_bytes_in += nb.http_bytes_in.max(0) as u64;
        agg.http_bytes_out += nb.http_bytes_out.max(0) as u64;
        agg.stream_conns += nb.stream_conns.max(0) as u64;
        agg.stream_bytes_in += nb.stream_bytes_in.max(0) as u64;
        agg.stream_bytes_out += nb.stream_bytes_out.max(0) as u64;
        agg.rate_limited += nb.rate_limited.max(0) as u64;
        agg.waf_blocked += nb.waf_blocked.max(0) as u64;
        agg.waf_detected += nb.waf_detected.max(0) as u64;
        agg.per_ip_rejected += nb.per_ip_rejected.max(0) as u64;
        agg.upstream_errors += nb.upstream_errors.max(0) as u64;
        agg.udp_sessions_dropped += nb.udp_sessions_dropped.max(0) as u64;
        agg.net_rx_bytes += nb.net_rx_bytes.max(0) as u64;
        agg.net_tx_bytes += nb.net_tx_bytes.max(0) as u64;
        agg.cpu_sum += nb.cpu_sum.max(0.0);
        agg.samples += nb.samples.max(0) as u64;

        if selected_site_filter.is_none()
            && let Some(slot) = slot_for_ts(nb.bucket_ts)
        {
            let sa = &mut series_acc[slot];
            sa.req_2xx += nb.req_2xx.max(0) as u64;
            sa.req_3xx += nb.req_3xx.max(0) as u64;
            sa.req_4xx += nb.req_4xx.max(0) as u64;
            sa.req_5xx += nb.req_5xx.max(0) as u64;
            sa.http_bytes_in += nb.http_bytes_in.max(0) as u64;
            sa.http_bytes_out += nb.http_bytes_out.max(0) as u64;
            sa.stream_bytes_in += nb.stream_bytes_in.max(0) as u64;
            sa.stream_bytes_out += nb.stream_bytes_out.max(0) as u64;
            sa.cpu_sum += nb.cpu_sum.max(0.0);
            sa.cpu_max = sa.cpu_max.max(nb.cpu_max);
            sa.mem_used_sum += nb.mem_used_sum.max(0) as u64;
            sa.mem_total_sum += (nb.mem_total_max.max(0) as u64) * (nb.samples.max(0) as u64);
            sa.active_conns_sum += nb.active_conns_sum.max(0) as u64;
            sa.active_conns_max = sa.active_conns_max.max(nb.active_conns_max.max(0) as u64);
            sa.samples += nb.samples.max(0) as u64;
            sa.rate_limited += nb.rate_limited.max(0) as u64;
            sa.waf_blocked += nb.waf_blocked.max(0) as u64;
            sa.upstream_errors += nb.upstream_errors.max(0) as u64;
        }
    }

    // Aggregate per-site HTTP & per-stream L4 range buckets
    #[derive(Default)]
    struct SiteNodeAgg {
        req_2xx: u64,
        req_3xx: u64,
        req_4xx: u64,
        req_5xx: u64,
        conns: u64,
        bytes_in: u64,
        bytes_out: u64,
        upstream_errors: u64,
        rate_limited: u64,
        waf_blocked: u64,
        dur_micros_sum: u64,
        dur_count: u64,
        lat_buckets: [u64; 7],
    }

    let mut http_site_node_agg: HashMap<(String, Uuid), SiteNodeAgg> = HashMap::new();
    let mut nodes_with_http_site_rows: BTreeSet<Uuid> = BTreeSet::new();
    let mut stream_route_agg: HashMap<String, SiteNodeAgg> = HashMap::new();
    let mut fleet_dur_micros_sum = 0u64;
    let mut fleet_dur_count = 0u64;
    let mut fleet_lat_buckets = [0u64; 7];

    for sb in &http_site_buckets {
        if !matching_ids.contains(&sb.node_id) {
            continue;
        }
        let b_arr = [
            sb.lat_le_1.max(0) as u64,
            sb.lat_le_5.max(0) as u64,
            sb.lat_le_25.max(0) as u64,
            sb.lat_le_100.max(0) as u64,
            sb.lat_le_500.max(0) as u64,
            sb.lat_le_2000.max(0) as u64,
            sb.lat_gt_2000.max(0) as u64,
        ];
        nodes_with_http_site_rows.insert(sb.node_id);
        let entry = http_site_node_agg
            .entry((sb.site.clone(), sb.node_id))
            .or_default();
        entry.req_2xx += sb.req_2xx.max(0) as u64;
        entry.req_3xx += sb.req_3xx.max(0) as u64;
        entry.req_4xx += sb.req_4xx.max(0) as u64;
        entry.req_5xx += sb.req_5xx.max(0) as u64;
        entry.bytes_in += sb.bytes_in.max(0) as u64;
        entry.bytes_out += sb.bytes_out.max(0) as u64;
        entry.upstream_errors += sb.upstream_errors.max(0) as u64;
        entry.rate_limited += sb.rate_limited.max(0) as u64;
        entry.waf_blocked += sb.waf_blocked.max(0) as u64;
        entry.dur_micros_sum += sb.duration_micros_sum.max(0) as u64;
        entry.dur_count += sb.duration_count.max(0) as u64;
        for (dst, &src) in entry.lat_buckets.iter_mut().zip(&b_arr) {
            *dst += src;
        }

        let matches_site_filter = selected_site_filter.is_none_or(|sf| sf == sb.site);
        if matches_site_filter {
            fleet_dur_micros_sum += sb.duration_micros_sum.max(0) as u64;
            fleet_dur_count += sb.duration_count.max(0) as u64;
            for (dst, &src) in fleet_lat_buckets.iter_mut().zip(&b_arr) {
                *dst += src;
            }
            if let Some(slot) = slot_for_ts(sb.bucket_ts) {
                let sa = &mut series_acc[slot];
                sa.dur_micros_sum += sb.duration_micros_sum.max(0) as u64;
                sa.dur_count += sb.duration_count.max(0) as u64;
                for (dst, &src) in sa.lat_buckets.iter_mut().zip(&b_arr) {
                    *dst += src;
                }
                if selected_site_filter.is_some() {
                    sa.req_2xx += sb.req_2xx.max(0) as u64;
                    sa.req_3xx += sb.req_3xx.max(0) as u64;
                    sa.req_4xx += sb.req_4xx.max(0) as u64;
                    sa.req_5xx += sb.req_5xx.max(0) as u64;
                    sa.http_bytes_in += sb.bytes_in.max(0) as u64;
                    sa.http_bytes_out += sb.bytes_out.max(0) as u64;
                    sa.rate_limited += sb.rate_limited.max(0) as u64;
                    sa.waf_blocked += sb.waf_blocked.max(0) as u64;
                    sa.upstream_errors += sb.upstream_errors.max(0) as u64;
                }
            }
        }
    }
    for sr in &stream_agg_rows {
        let entry = stream_route_agg.entry(sr.site.clone()).or_default();
        entry.conns += sr.conns.max(0) as u64;
        entry.bytes_in += sr.bytes_in.max(0) as u64;
        entry.bytes_out += sr.bytes_out.max(0) as u64;
        entry.upstream_errors += sr.upstream_errors.max(0) as u64;
    }

    // Walk live `last_metrics` on matching nodes to build:
    // - Node leaderboard
    // - Live fleet gauges (active_connections, pool, static_cache, live rates)
    // - Live site metadata (`tls`, `cert_expiry_seconds`, `active_requests`, live `rps`/`bps`)
    // - Fallback site discovery for pre-Phase-8 `rc.14` nodes without `"sites"`
    // - Live L4 streams & `l4_backends`
    let mut node_rows: Vec<NodeStatsRow> = Vec::with_capacity(matching_nodes.len());

    let mut live_fleet_rps = 0.0_f64;
    let mut live_fleet_http_in = 0u64;
    let mut live_fleet_http_out = 0u64;
    let mut live_fleet_stream_in = 0u64;
    let mut live_fleet_stream_out = 0u64;

    let mut ac_http = 0u64;
    let mut ac_https = 0u64;
    let mut ac_stream = 0u64;
    let mut ac_ws = 0u64;

    let mut pool_hits = 0u64;
    let mut pool_dials = 0u64;
    let mut pool_active_conns = 0u64;
    let mut pool_active_streams = 0u64;
    let mut pool_waiters = 0u64;
    let mut pool_acq_err = 0u64;
    let mut pool_acq_to = 0u64;

    let mut cache_hits = 0u64;
    let mut cache_misses = 0u64;

    #[derive(Default)]
    struct LiveSiteNodeMeta {
        tls: bool,
        active_requests: i64,
        live_rps: f64,
        live_rx_bps: u64,
        live_tx_bps: u64,
        cert_expiry_secs: Option<i64>,
        source: &'static str,
        cum_avg_ms: f64,
        cum_p95_ms: f64,
    }
    let mut live_site_meta: HashMap<(String, Uuid), LiveSiteNodeMeta> = HashMap::new();
    let mut global_cert_expiry: HashMap<String, i64> = HashMap::new();

    #[derive(Default)]
    struct LiveStreamMeta {
        listener: String,
        sni: String,
        mode: String,
        nodes: BTreeSet<Uuid>,
        active_conns: u64,
        total_conns: u64,
        cum_bytes_in: u64,
        cum_bytes_out: u64,
        live_bps_in: u64,
        live_bps_out: u64,
        cum_dial_errors: u64,
    }
    let mut live_streams_map: BTreeMap<String, LiveStreamMeta> = BTreeMap::new();
    let mut l4_backends_rows: Vec<L4BackendStatsRow> = Vec::new();

    for n in &matching_nodes {
        let is_up = matches!(n.status.as_str(), "online" | "degraded");
        let lm = n.last_metrics.as_ref();
        let host_v = lm.and_then(|m| m.get("host"));
        let raddy_v = lm.and_then(|m| m.get("raddy"));
        let rates_v = lm.and_then(|m| m.get("rates"));

        let cpu_pct = if is_up {
            round1(read_f64(host_v, "cpu_usage_percent"))
        } else {
            0.0
        };
        let mem_used = read_u64(host_v, "memory_used_bytes");
        let mem_total = read_u64(host_v, "memory_total_bytes");
        let mem_pct = if mem_total > 0 {
            round1((mem_used as f64 / mem_total as f64) * 100.0)
        } else {
            0.0
        };
        let disk_used = host_v
            .and_then(|h| h.get("disk_used_bytes"))
            .and_then(Value::as_u64);
        let disk_total = host_v
            .and_then(|h| h.get("disk_total_bytes"))
            .and_then(Value::as_u64);
        let load_1m = round2(read_f64(host_v, "load_avg_1m"));

        let host_rx_bps = if is_up {
            read_u64(rates_v, "host_net_rx_bps")
        } else {
            0
        };
        let host_tx_bps = if is_up {
            read_u64(rates_v, "host_net_tx_bps")
        } else {
            0
        };

        let n_live_rps = if is_up {
            read_f64(rates_v, "http_rps")
        } else {
            0.0
        };
        let n_live_http_in = if is_up {
            read_u64(rates_v, "http_rx_bps")
        } else {
            0
        };
        let n_live_http_out = if is_up {
            read_u64(rates_v, "http_tx_bps")
        } else {
            0
        };
        let stream_v = raddy_v.and_then(|r| r.get("stream"));
        let n_live_stream_in = if is_up {
            let r = read_u64(rates_v, "stream_rx_bps");
            if r > 0 {
                r
            } else {
                read_u64(stream_v, "bytes_in_per_sec")
            }
        } else {
            0
        };
        let n_live_stream_out = if is_up {
            let r = read_u64(rates_v, "stream_tx_bps");
            if r > 0 {
                r
            } else {
                read_u64(stream_v, "bytes_out_per_sec")
            }
        } else {
            0
        };

        live_fleet_rps += n_live_rps;
        live_fleet_http_in += n_live_http_in;
        live_fleet_http_out += n_live_http_out;
        live_fleet_stream_in += n_live_stream_in;
        live_fleet_stream_out += n_live_stream_out;

        let ac_v = raddy_v.and_then(|r| r.get("active_connections"));
        let n_ac_http = if is_up { read_u64(ac_v, "http") } else { 0 };
        let n_ac_https = if is_up { read_u64(ac_v, "https") } else { 0 };
        let n_ac_stream = if is_up { read_u64(ac_v, "stream") } else { 0 };
        let n_ac_ws = if is_up {
            read_u64(ac_v, "websocket")
        } else {
            0
        };
        let n_ac_total = n_ac_http + n_ac_https + n_ac_stream + n_ac_ws;

        ac_http += n_ac_http;
        ac_https += n_ac_https;
        ac_stream += n_ac_stream;
        ac_ws += n_ac_ws;

        if is_up {
            let pv = raddy_v.and_then(|r| r.get("pool"));
            pool_hits += read_u64(pv, "hits");
            pool_dials += read_u64(pv, "dials");
            pool_active_conns += read_u64(pv, "active_conns");
            pool_active_streams += read_u64(pv, "active_streams");
            pool_waiters += read_u64(pv, "waiters");
            pool_acq_err += read_u64(pv, "acquire_errors");
            pool_acq_to += read_u64(pv, "acquire_timeouts");

            let cv = raddy_v.and_then(|r| r.get("static_cache"));
            cache_hits += read_u64(cv, "hits");
            cache_misses += read_u64(cv, "misses");
        }

        // Certificate expiry map per domain on this node
        let mut node_cert_exp: HashMap<String, i64> = HashMap::new();
        if let Some(ce_obj) = raddy_v
            .and_then(|r| r.get("cert_expiry_seconds"))
            .and_then(Value::as_object)
        {
            for (dom, val) in ce_obj {
                if let Some(secs) = val.as_i64() {
                    node_cert_exp.insert(dom.clone(), secs);
                    global_cert_expiry
                        .entry(dom.clone())
                        .and_modify(|cur| *cur = (*cur).min(secs))
                        .or_insert(secs);
                }
            }
        }

        let native_sites_arr = raddy_v
            .and_then(|r| r.get("sites"))
            .and_then(Value::as_array);
        let has_native_sites = native_sites_arr.is_some_and(|a| !a.is_empty());

        if let Some(arr) = native_sites_arr {
            for item in arr {
                let Some(site_name) = item.get("site").and_then(Value::as_str) else {
                    continue;
                };
                let site = site_name.trim();
                if site.is_empty() {
                    continue;
                }
                let tls = item.get("tls").and_then(Value::as_bool).unwrap_or(false);
                let act_req = if is_up {
                    item.get("active_requests")
                        .and_then(Value::as_i64)
                        .unwrap_or(0)
                } else {
                    0
                };
                let s_rps = if is_up {
                    read_f64(Some(item), "rps")
                } else {
                    0.0
                };
                let s_rx = if is_up {
                    read_u64(Some(item), "rx_bps")
                } else {
                    0
                };
                let s_tx = if is_up {
                    read_u64(Some(item), "tx_bps")
                } else {
                    0
                };
                let s_avg = read_f64(Some(item), "avg_ms");
                let s_p95 = read_f64(Some(item), "p95_ms");
                let exp = node_cert_exp.get(site).copied().or_else(|| {
                    site.split(',')
                        .filter_map(|p| node_cert_exp.get(p.trim()).copied())
                        .min()
                });

                let entry = live_site_meta
                    .entry((site.to_owned(), n.id))
                    .or_insert_with(|| LiveSiteNodeMeta {
                        source: "native",
                        ..Default::default()
                    });
                entry.tls |= tls;
                entry.active_requests += act_req;
                entry.live_rps = round2(entry.live_rps + s_rps);
                entry.live_rx_bps += s_rx;
                entry.live_tx_bps += s_tx;
                entry.source = "native";
                if s_avg > 0.0 {
                    entry.cum_avg_ms = s_avg;
                }
                if s_p95 > 0.0 {
                    entry.cum_p95_ms = s_p95;
                }
                if let Some(e) = exp {
                    entry.cert_expiry_secs = Some(entry.cert_expiry_secs.map_or(e, |c| c.min(e)));
                }
            }
        } else {
            // Backward-compatibility fallback for pre-Phase-8 (`rc.14`) nodes without `"sites"`
            let mut discovered: BTreeMap<String, (bool, Option<i64>)> = BTreeMap::new();
            for (dom, &secs) in &node_cert_exp {
                discovered.insert(dom.clone(), (true, Some(secs)));
            }
            let cfg_body_fmt =
                if let Some(ov) = n.override_body.as_deref().filter(|s| !s.trim().is_empty()) {
                    Some((n.format.as_str(), ov))
                } else {
                    n.template_id
                        .and_then(|tid| tpl_map.get(&tid))
                        .map(|t| (t.format.as_str(), t.body.as_str()))
                };
            if let Some((fmt, body)) = cfg_body_fmt {
                for (host_lbl, tls) in discover_configured_sites_from_body(fmt, body) {
                    let exp = node_cert_exp.get(&host_lbl).copied();
                    discovered
                        .entry(host_lbl)
                        .and_modify(|e| {
                            e.0 |= tls;
                            if e.1.is_none() {
                                e.1 = exp;
                            }
                        })
                        .or_insert((tls, exp));
                }
            }
            let single_site = discovered.len() == 1 && !nodes_with_http_site_rows.contains(&n.id);
            for (site_lbl, (tls, exp)) in discovered {
                live_site_meta.insert(
                    (site_lbl.clone(), n.id),
                    LiveSiteNodeMeta {
                        tls,
                        active_requests: 0,
                        live_rps: if single_site { n_live_rps } else { 0.0 },
                        live_rx_bps: if single_site { n_live_http_in } else { 0 },
                        live_tx_bps: if single_site { n_live_http_out } else { 0 },
                        cert_expiry_secs: exp,
                        source: if single_site {
                            "node_inferred"
                        } else {
                            "configured"
                        },
                        cum_avg_ms: 0.0,
                        cum_p95_ms: 0.0,
                    },
                );
                if single_site && let Some(nr) = node_range_map.get(&n.id) {
                    let agg = http_site_node_agg.entry((site_lbl, n.id)).or_default();
                    agg.req_2xx += nr.req_2xx;
                    agg.req_3xx += nr.req_3xx;
                    agg.req_4xx += nr.req_4xx;
                    agg.req_5xx += nr.req_5xx;
                    agg.bytes_in += nr.http_bytes_in;
                    agg.bytes_out += nr.http_bytes_out;
                    agg.rate_limited += nr.rate_limited;
                    agg.waf_blocked += nr.waf_blocked;
                    agg.upstream_errors += nr.upstream_errors;
                }
            }
        }

        // Live L4 streams & backends
        if let Some(st_arr) = raddy_v
            .and_then(|r| r.get("streams"))
            .and_then(Value::as_array)
        {
            for item in st_arr {
                let listener = item
                    .get("listener")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if listener.is_empty() {
                    continue;
                }
                let sni = item
                    .get("sni")
                    .and_then(Value::as_str)
                    .unwrap_or("*")
                    .trim();
                let mode = item
                    .get("mode")
                    .and_then(Value::as_str)
                    .unwrap_or("tcp")
                    .trim();
                let sni_norm = if sni.is_empty() { "*" } else { sni };
                let mode_norm = if mode.is_empty() { "tcp" } else { mode };
                let key = format!("{listener}|{sni_norm}|{mode_norm}");
                let entry = live_streams_map
                    .entry(key)
                    .or_insert_with(|| LiveStreamMeta {
                        listener: listener.to_owned(),
                        sni: sni_norm.to_owned(),
                        mode: mode_norm.to_owned(),
                        ..Default::default()
                    });
                entry.nodes.insert(n.id);
                if is_up {
                    entry.active_conns += read_u64(Some(item), "active_conns");
                    entry.live_bps_in += read_u64(Some(item), "rx_bps");
                    entry.live_bps_out += read_u64(Some(item), "tx_bps");
                }
                entry.total_conns += read_u64(Some(item), "total_conns");
                entry.cum_bytes_in += read_u64(Some(item), "bytes_in");
                entry.cum_bytes_out += read_u64(Some(item), "bytes_out");
                entry.cum_dial_errors += read_u64(Some(item), "dial_errors");
            }
        } else if let Some(sv) = stream_v {
            // Fallback node-level stream counter for `rc.14` nodes with L4 traffic
            let c_in = read_u64(Some(sv), "bytes_in");
            let c_out = read_u64(Some(sv), "bytes_out");
            let c_conns = read_u64(Some(sv), "connections");
            if c_in > 0 || c_out > 0 || c_conns > 0 || n_ac_stream > 0 {
                let key = "tcp/*|*|tcp".to_owned();
                let entry = live_streams_map
                    .entry(key)
                    .or_insert_with(|| LiveStreamMeta {
                        listener: "tcp/*".into(),
                        sni: "*".into(),
                        mode: "tcp".into(),
                        ..Default::default()
                    });
                entry.nodes.insert(n.id);
                entry.active_conns += n_ac_stream;
                entry.total_conns += c_conns;
                entry.cum_bytes_in += c_in;
                entry.cum_bytes_out += c_out;
                entry.live_bps_in += n_live_stream_in;
                entry.live_bps_out += n_live_stream_out;
            }
        }

        if let Some(lb_arr) = raddy_v
            .and_then(|r| r.get("l4_backends"))
            .and_then(Value::as_array)
        {
            for item in lb_arr {
                let listener = item
                    .get("listener")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let upstream = item
                    .get("upstream")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if upstream.is_empty() {
                    continue;
                }
                l4_backends_rows.push(L4BackendStatsRow {
                    node_id: n.id,
                    node_name: n.name.clone(),
                    region: n.region.clone(),
                    listener: listener.to_owned(),
                    upstream: upstream.to_owned(),
                    healthy: is_up && item.get("healthy").and_then(Value::as_bool).unwrap_or(true),
                    active_conns: if is_up {
                        read_u64(Some(item), "active_conns")
                    } else {
                        0
                    },
                    total_conns: read_u64(Some(item), "total_conns"),
                    dial_errors: read_u64(Some(item), "dial_errors"),
                    latency_ms: round2(read_f64(Some(item), "latency_ms")),
                });
            }
        }

        let nr = node_range_map.get(&n.id);
        let n_r2 = nr.map_or(0, |x| x.req_2xx);
        let n_r3 = nr.map_or(0, |x| x.req_3xx);
        let n_r4 = nr.map_or(0, |x| x.req_4xx);
        let n_r5 = nr.map_or(0, |x| x.req_5xx);
        let n_tot_req = n_r2 + n_r3 + n_r4 + n_r5;
        let n_err_pct = if n_tot_req > 0 {
            round2((n_r5 as f64 / n_tot_req as f64) * 100.0)
        } else {
            0.0
        };
        let n_http_in = nr.map_or(0, |x| x.http_bytes_in);
        let n_http_out = nr.map_or(0, |x| x.http_bytes_out);
        let n_st_conns = nr.map_or(0, |x| x.stream_conns);
        let n_st_in = nr.map_or(0, |x| x.stream_bytes_in);
        let n_st_out = nr.map_or(0, |x| x.stream_bytes_out);
        let n_cpu_avg = nr
            .filter(|x| x.samples > 0)
            .map_or(cpu_pct, |x| round1(x.cpu_sum / (x.samples as f64)));

        let grp = n.group_id.and_then(|gid| group_map.get(&gid).copied());
        let uptime_secs = read_u64(raddy_v, "uptime_seconds");
        let since_reload = raddy_v
            .and_then(|r| r.get("since_reload_seconds"))
            .and_then(Value::as_u64)
            .unwrap_or(uptime_secs);

        node_rows.push(NodeStatsRow {
            node_id: n.id,
            name: n.name.clone(),
            host: n.host.clone(),
            region: n.region.clone(),
            status: n.status.clone(),
            raddy_healthy: n.raddy_healthy,
            raddy_version: n.raddy_version.clone(),
            agent_version: n.agent_version.clone(),
            group_id: n.group_id,
            group_name: grp.map(|g| g.name.clone()),
            group_color: grp.map(|g| g.color.clone()),
            cpu_pct,
            cpu_avg_range_pct: n_cpu_avg,
            mem_used_bytes: mem_used,
            mem_total_bytes: mem_total,
            mem_pct,
            disk_used_bytes: disk_used,
            disk_total_bytes: disk_total,
            load_avg_1m: load_1m,
            host_net_rx_bps: host_rx_bps,
            host_net_tx_bps: host_tx_bps,
            net_rx_bytes: nr.map_or(0, |x| x.net_rx_bytes),
            net_tx_bytes: nr.map_or(0, |x| x.net_tx_bytes),
            total_requests: n_tot_req,
            req_2xx: n_r2,
            req_3xx: n_r3,
            req_4xx: n_r4,
            req_5xx: n_r5,
            error_5xx_pct: n_err_pct,
            live_rps: round2(n_live_rps),
            http_bytes_in: n_http_in,
            http_bytes_out: n_http_out,
            live_http_bps_in: n_live_http_in,
            live_http_bps_out: n_live_http_out,
            stream_conns: n_st_conns,
            stream_bytes_in: n_st_in,
            stream_bytes_out: n_st_out,
            live_stream_bps_in: n_live_stream_in,
            live_stream_bps_out: n_live_stream_out,
            total_bytes_in: n_http_in + n_st_in,
            total_bytes_out: n_http_out + n_st_out,
            live_bps_in: n_live_http_in + n_live_stream_in,
            live_bps_out: n_live_http_out + n_live_stream_out,
            upstream_errors: nr.map_or(0, |x| x.upstream_errors),
            rate_limited: nr.map_or(0, |x| x.rate_limited),
            waf_blocked: nr.map_or(0, |x| x.waf_blocked),
            active_conns: n_ac_total,
            uptime_secs,
            since_reload_secs: since_reload,
            has_site_telemetry: has_native_sites || nodes_with_http_site_rows.contains(&n.id),
        });
    }

    // Sort node leaderboard by total traffic + requests descending, then name
    node_rows.sort_by(|a, b| {
        let score_a = (a.total_bytes_in + a.total_bytes_out)
            .saturating_add(a.total_requests.saturating_mul(1024));
        let score_b = (b.total_bytes_in + b.total_bytes_out)
            .saturating_add(b.total_requests.saturating_mul(1024));
        score_b.cmp(&score_a).then_with(|| a.name.cmp(&b.name))
    });

    // Build Per-Group rollups
    let mut group_rows: Vec<GroupStatsRow> = Vec::new();
    for g in &groups {
        if query.group_id.is_some_and(|fg| fg != g.id) {
            continue;
        }
        let members: Vec<&NodeStatsRow> = node_rows
            .iter()
            .filter(|nr| nr.group_id == Some(g.id))
            .collect();
        if query.node_id.is_some() && members.is_empty() {
            continue;
        }
        group_rows.push(build_group_rollup(
            Some(g.id),
            g.name.clone(),
            g.color.clone(),
            &members,
        ));
    }
    let ungrouped_members: Vec<&NodeStatsRow> = node_rows
        .iter()
        .filter(|nr| nr.group_id.is_none())
        .collect();
    if !ungrouped_members.is_empty() && query.group_id.is_none() {
        group_rows.push(build_group_rollup(
            None,
            "Ungrouped".into(),
            "slate".into(),
            &ungrouped_members,
        ));
    }

    // Build Per-Site leaderboard + per-node splits
    let mut all_site_keys: BTreeSet<(String, Uuid)> = BTreeSet::new();
    for k in http_site_node_agg.keys() {
        all_site_keys.insert(k.clone());
    }
    for k in live_site_meta.keys() {
        all_site_keys.insert(k.clone());
    }

    let mut by_site: BTreeMap<String, Vec<Uuid>> = BTreeMap::new();
    for (site_name, nid) in all_site_keys {
        by_site.entry(site_name).or_default().push(nid);
    }

    let mut site_rows: Vec<SiteStatsRow> = Vec::with_capacity(by_site.len());
    for (site_name, node_ids) in by_site {
        let mut tls = false;
        let mut cert_exp: Option<i64> = global_cert_expiry.get(&site_name).copied();
        let mut source: &'static str = "configured";
        let mut active_requests = 0i64;
        let mut req_2xx = 0u64;
        let mut req_3xx = 0u64;
        let mut req_4xx = 0u64;
        let mut req_5xx = 0u64;
        let mut live_rps = 0.0_f64;
        let mut live_rx_bps = 0u64;
        let mut live_tx_bps = 0u64;
        let mut bytes_in = 0u64;
        let mut bytes_out = 0u64;
        let mut dur_micros_sum = 0u64;
        let mut dur_count = 0u64;
        let mut lat_buckets = [0u64; 7];
        let mut rate_limited = 0u64;
        let mut waf_blocked = 0u64;
        let mut upstream_errors = 0u64;
        let mut fallback_avg_ms = 0.0_f64;
        let mut fallback_p95_ms = 0.0_f64;

        let mut splits: Vec<SiteNodeSplit> = Vec::with_capacity(node_ids.len());

        for nid in node_ids {
            let Some(n) = node_by_id.get(&nid) else {
                continue;
            };
            let grp = n.group_id.and_then(|gid| group_map.get(&gid).copied());
            let agg = http_site_node_agg.get(&(site_name.clone(), nid));
            let meta = live_site_meta.get(&(site_name.clone(), nid));

            if let Some(m) = meta {
                tls |= m.tls;
                active_requests += m.active_requests;
                live_rps += m.live_rps;
                live_rx_bps += m.live_rx_bps;
                live_tx_bps += m.live_tx_bps;
                if m.source == "native" {
                    source = "native";
                } else if m.source == "node_inferred" && source != "native" {
                    source = "node_inferred";
                }
                if m.cum_avg_ms > 0.0 {
                    fallback_avg_ms = m.cum_avg_ms;
                }
                if m.cum_p95_ms > 0.0 {
                    fallback_p95_ms = m.cum_p95_ms;
                }
                if let Some(e) = m.cert_expiry_secs {
                    cert_exp = Some(cert_exp.map_or(e, |c| c.min(e)));
                }
            } else {
                source = "native";
            }

            let s_r2 = agg.map_or(0, |a| a.req_2xx);
            let s_r3 = agg.map_or(0, |a| a.req_3xx);
            let s_r4 = agg.map_or(0, |a| a.req_4xx);
            let s_r5 = agg.map_or(0, |a| a.req_5xx);
            let s_reqs = s_r2 + s_r3 + s_r4 + s_r5;
            let s_bi = agg.map_or(0, |a| a.bytes_in);
            let s_bo = agg.map_or(0, |a| a.bytes_out);
            let s_dcnt = agg.map_or(0, |a| a.dur_count);
            let s_dsum = agg.map_or(0, |a| a.dur_micros_sum);
            let s_lb = agg.map_or([0; 7], |a| a.lat_buckets);

            req_2xx += s_r2;
            req_3xx += s_r3;
            req_4xx += s_r4;
            req_5xx += s_r5;
            bytes_in += s_bi;
            bytes_out += s_bo;
            dur_micros_sum += s_dsum;
            dur_count += s_dcnt;
            for (dst, &src) in lat_buckets.iter_mut().zip(&s_lb) {
                *dst += src;
            }
            rate_limited += agg.map_or(0, |a| a.rate_limited);
            waf_blocked += agg.map_or(0, |a| a.waf_blocked);
            upstream_errors += agg.map_or(0, |a| a.upstream_errors);

            let (n_avg_ms, n_p95_ms) = if s_dcnt > 0 {
                (
                    round2((s_dsum as f64 / 1000.0) / (s_dcnt as f64)),
                    estimate_histogram_quantile_ms(s_lb, 0.95),
                )
            } else {
                (
                    meta.map_or(0.0, |m| m.cum_avg_ms),
                    meta.map_or(0.0, |m| m.cum_p95_ms),
                )
            };

            splits.push(SiteNodeSplit {
                node_id: n.id,
                node_name: n.name.clone(),
                region: n.region.clone(),
                status: n.status.clone(),
                group_id: n.group_id,
                group_name: grp.map(|g| g.name.clone()),
                group_color: grp.map(|g| g.color.clone()),
                requests: s_reqs,
                live_rps: meta.map_or(0.0, |m| round2(m.live_rps)),
                bytes_in: s_bi,
                bytes_out: s_bo,
                avg_ms: n_avg_ms,
                p95_ms: n_p95_ms,
                error_5xx: s_r5,
                share_pct: 0.0,
            });
        }

        let total_requests = req_2xx + req_3xx + req_4xx + req_5xx;
        let total_bytes = bytes_in + bytes_out;
        let splits_len = splits.len();
        for sp in &mut splits {
            let sp_bytes = sp.bytes_in + sp.bytes_out;
            sp.share_pct = if total_bytes > 0 {
                round1((sp_bytes as f64 / total_bytes as f64) * 100.0)
            } else if total_requests > 0 {
                round1((sp.requests as f64 / total_requests as f64) * 100.0)
            } else if splits_len > 0 {
                round1(100.0 / (splits_len as f64))
            } else {
                0.0
            };
        }
        splits.sort_by(|a, b| {
            (b.bytes_in + b.bytes_out)
                .cmp(&(a.bytes_in + a.bytes_out))
                .then_with(|| b.requests.cmp(&a.requests))
                .then_with(|| a.node_name.cmp(&b.node_name))
        });

        let (avg_ms, p50_ms, p95_ms, p99_ms) = if dur_count > 0 {
            (
                round2((dur_micros_sum as f64 / 1000.0) / (dur_count as f64)),
                estimate_histogram_quantile_ms(lat_buckets, 0.50),
                estimate_histogram_quantile_ms(lat_buckets, 0.95),
                estimate_histogram_quantile_ms(lat_buckets, 0.99),
            )
        } else {
            (fallback_avg_ms, 0.0, fallback_p95_ms, 0.0)
        };

        let error_5xx_pct = if total_requests > 0 {
            round2((req_5xx as f64 / total_requests as f64) * 100.0)
        } else {
            0.0
        };

        site_rows.push(SiteStatsRow {
            site: site_name,
            tls,
            cert_expiry_secs: cert_exp,
            telemetry_source: source,
            nodes_serving: splits.len(),
            node_splits: splits,
            active_requests,
            total_requests,
            req_2xx,
            req_3xx,
            req_4xx,
            req_5xx,
            error_5xx_pct,
            live_rps: round2(live_rps),
            live_rx_bps,
            live_tx_bps,
            bytes_in,
            bytes_out,
            total_bytes,
            traffic_share_pct: 0.0,
            avg_ms,
            p50_ms,
            p95_ms,
            p99_ms,
            rate_limited,
            waf_blocked,
            upstream_errors,
        });
    }

    let grand_site_bytes: u64 = site_rows.iter().map(|s| s.total_bytes).sum();
    let grand_site_reqs: u64 = site_rows.iter().map(|s| s.total_requests).sum();
    for sr in &mut site_rows {
        sr.traffic_share_pct = if grand_site_bytes > 0 {
            round1((sr.total_bytes as f64 / grand_site_bytes as f64) * 100.0)
        } else if grand_site_reqs > 0 {
            round1((sr.total_requests as f64 / grand_site_reqs as f64) * 100.0)
        } else {
            0.0
        };
    }
    site_rows.sort_by(|a, b| {
        b.total_bytes
            .cmp(&a.total_bytes)
            .then_with(|| b.total_requests.cmp(&a.total_requests))
            .then_with(|| a.site.cmp(&b.site))
    });

    // Build L4 Stream Routes table
    let mut all_stream_keys: BTreeSet<String> = BTreeSet::new();
    for k in stream_route_agg.keys() {
        all_stream_keys.insert(k.clone());
    }
    for k in live_streams_map.keys() {
        all_stream_keys.insert(k.clone());
    }
    let has_rollup_window_samples = node_range_map.values().any(|nr| nr.samples > 0);
    let mut stream_rows: Vec<StreamStatsRow> = Vec::with_capacity(all_stream_keys.len());
    for key in all_stream_keys {
        let mut parts = key.splitn(3, '|');
        let p_listener = parts.next().unwrap_or("tcp/*").to_owned();
        let p_sni = parts.next().unwrap_or("*").to_owned();
        let p_mode = parts.next().unwrap_or("tcp").to_owned();

        let agg = stream_route_agg.get(&key);
        let live = live_streams_map.get(&key);

        let (b_in, b_out, d_err) = if let Some(a) = agg {
            (a.bytes_in, a.bytes_out, a.upstream_errors)
        } else if has_rollup_window_samples {
            (0, 0, 0)
        } else {
            (
                live.map_or(0, |l| l.cum_bytes_in),
                live.map_or(0, |l| l.cum_bytes_out),
                live.map_or(0, |l| l.cum_dial_errors),
            )
        };

        stream_rows.push(StreamStatsRow {
            listener: live.map_or(p_listener, |l| l.listener.clone()),
            sni: live.map_or(p_sni, |l| l.sni.clone()),
            mode: live.map_or(p_mode, |l| l.mode.clone()),
            nodes_serving: live.map_or(1, |l| l.nodes.len().max(1)),
            active_conns: live.map_or(0, |l| l.active_conns),
            total_conns: live.map_or(0, |l| l.total_conns),
            range_conns: agg.map_or(0, |a| a.conns),
            bytes_in: b_in,
            bytes_out: b_out,
            total_bytes: b_in + b_out,
            live_bps_in: live.map_or(0, |l| l.live_bps_in),
            live_bps_out: live.map_or(0, |l| l.live_bps_out),
            dial_errors: d_err,
        });
    }
    stream_rows.sort_by(|a, b| {
        b.total_bytes
            .cmp(&a.total_bytes)
            .then_with(|| a.listener.cmp(&b.listener))
    });

    // Build aligned time-series points
    let step_f = step_secs as f64;
    let now_sec_f = now.timestamp_millis() as f64 / 1000.0;
    let mut series: Vec<StatsSeriesPoint> = Vec::with_capacity(bucket_count);
    for (i, sa) in series_acc.iter().enumerate() {
        let ep = aligned_start + (i as i64) * step_secs;
        let ts = Utc.timestamp_opt(ep, 0).single().unwrap_or(now);
        // For the currently in-progress live bucket, divide accumulated bytes/requests by the
        // actual elapsed seconds in that bucket (clamped to `>= 2s`) instead of the full future
        // bucket width (`60s` / `3600s`), preventing sawtooth under-reporting at minute rollovers.
        let ep_f = ep as f64;
        let eff_step_f = if ep_f <= now_sec_f && now_sec_f < ep_f + step_f {
            (now_sec_f - ep_f).clamp(2.0, step_f)
        } else {
            step_f
        };
        let req_tot = sa.req_2xx + sa.req_3xx + sa.req_4xx + sa.req_5xx;
        let http_in = (sa.http_bytes_in as f64 / eff_step_f).round() as u64;
        let http_out = (sa.http_bytes_out as f64 / eff_step_f).round() as u64;
        let st_in = (sa.stream_bytes_in as f64 / eff_step_f).round() as u64;
        let st_out = (sa.stream_bytes_out as f64 / eff_step_f).round() as u64;

        let cpu_avg = if sa.samples > 0 {
            round1(sa.cpu_sum / (sa.samples as f64))
        } else {
            0.0
        };
        let mem_pct = if sa.mem_total_sum > 0 {
            round1((sa.mem_used_sum as f64 / sa.mem_total_sum as f64) * 100.0)
        } else {
            0.0
        };
        let active_conns = if sa.samples > 0 {
            sa.active_conns_max
        } else {
            0
        };
        let (avg_ms, p95_ms) = if sa.dur_count > 0 {
            (
                round2((sa.dur_micros_sum as f64 / 1000.0) / (sa.dur_count as f64)),
                estimate_histogram_quantile_ms(sa.lat_buckets, 0.95),
            )
        } else {
            (0.0, 0.0)
        };

        series.push(StatsSeriesPoint {
            ts,
            rps_total: round2(req_tot as f64 / eff_step_f),
            rps_2xx: round2(sa.req_2xx as f64 / eff_step_f),
            rps_3xx: round2(sa.req_3xx as f64 / eff_step_f),
            rps_4xx: round2(sa.req_4xx as f64 / eff_step_f),
            rps_5xx: round2(sa.req_5xx as f64 / eff_step_f),
            req_total: req_tot,
            req_2xx: sa.req_2xx,
            req_3xx: sa.req_3xx,
            req_4xx: sa.req_4xx,
            req_5xx: sa.req_5xx,
            http_bps_in: http_in,
            http_bps_out: http_out,
            stream_bps_in: st_in,
            stream_bps_out: st_out,
            total_bps_in: http_in + st_in,
            total_bps_out: http_out + st_out,
            cpu_avg,
            cpu_max: round1(sa.cpu_max),
            mem_pct,
            active_conns,
            avg_ms,
            p95_ms,
            rate_limited: sa.rate_limited,
            waf_blocked: sa.waf_blocked,
            upstream_errors: sa.upstream_errors,
        });
    }

    // Build fleet / filtered summary KPIs
    let online_nodes = matching_nodes
        .iter()
        .filter(|n| n.status == "online")
        .count();
    let degraded_nodes = matching_nodes
        .iter()
        .filter(|n| n.status == "degraded")
        .count();
    let offline_nodes = matching_nodes
        .len()
        .saturating_sub(online_nodes + degraded_nodes);

    let (
        sum_r2,
        sum_r3,
        sum_r4,
        sum_r5,
        sum_h_in,
        sum_h_out,
        sum_s_conns,
        sum_s_in,
        sum_s_out,
        sum_rl,
        sum_wb,
        sum_wd,
        sum_pir,
        sum_ue,
    ) = if let Some(sf) = selected_site_filter {
        if let Some(sr) = site_rows.iter().find(|s| s.site == sf) {
            (
                sr.req_2xx,
                sr.req_3xx,
                sr.req_4xx,
                sr.req_5xx,
                sr.bytes_in,
                sr.bytes_out,
                0,
                0,
                0,
                sr.rate_limited,
                sr.waf_blocked,
                0,
                0,
                sr.upstream_errors,
            )
        } else {
            (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
        }
    } else {
        let mut r2 = 0;
        let mut r3 = 0;
        let mut r4 = 0;
        let mut r5 = 0;
        let mut hi = 0;
        let mut ho = 0;
        let mut sc = 0;
        let mut si = 0;
        let mut so = 0;
        let mut rl = 0;
        let mut wb = 0;
        let mut wd = 0;
        let mut pir = 0;
        let mut ue = 0;
        for nr in node_range_map.values() {
            r2 += nr.req_2xx;
            r3 += nr.req_3xx;
            r4 += nr.req_4xx;
            r5 += nr.req_5xx;
            hi += nr.http_bytes_in;
            ho += nr.http_bytes_out;
            sc += nr.stream_conns;
            si += nr.stream_bytes_in;
            so += nr.stream_bytes_out;
            rl += nr.rate_limited;
            wb += nr.waf_blocked;
            wd += nr.waf_detected;
            pir += nr.per_ip_rejected;
            ue += nr.upstream_errors;
        }
        (r2, r3, r4, r5, hi, ho, sc, si, so, rl, wb, wd, pir, ue)
    };

    let total_requests = sum_r2 + sum_r3 + sum_r4 + sum_r5;
    let error_5xx_pct = if total_requests > 0 {
        round2((sum_r5 as f64 / total_requests as f64) * 100.0)
    } else {
        0.0
    };
    let client_4xx_pct = if total_requests > 0 {
        round2((sum_r4 as f64 / total_requests as f64) * 100.0)
    } else {
        0.0
    };
    let avg_rps = round2(total_requests as f64 / (win.span_secs.max(1) as f64));

    let (avg_lat_ms, p50_lat_ms, p95_lat_ms, p99_lat_ms) = if fleet_dur_count > 0 {
        (
            round2((fleet_dur_micros_sum as f64 / 1000.0) / (fleet_dur_count as f64)),
            estimate_histogram_quantile_ms(fleet_lat_buckets, 0.50),
            estimate_histogram_quantile_ms(fleet_lat_buckets, 0.95),
            estimate_histogram_quantile_ms(fleet_lat_buckets, 0.99),
        )
    } else if let Some(first_with_lat) = site_rows.iter().find(|s| s.avg_ms > 0.0) {
        (
            first_with_lat.avg_ms,
            first_with_lat.p50_ms,
            first_with_lat.p95_ms,
            first_with_lat.p99_ms,
        )
    } else {
        (0.0, 0.0, 0.0, 0.0)
    };

    let pool_total = pool_hits + pool_dials;
    let pool_hit_rate_pct = if pool_total > 0 {
        round1((pool_hits as f64 / pool_total as f64) * 100.0)
    } else {
        0.0
    };
    let cache_total = cache_hits + cache_misses;
    let cache_hit_rate_pct = if cache_total > 0 {
        round1((cache_hits as f64 / cache_total as f64) * 100.0)
    } else {
        0.0
    };

    let selected_site_detail =
        selected_site_filter.and_then(|sf| site_rows.iter().find(|s| s.site == sf).cloned());

    let active_connections_json = json!({
        "total": ac_http + ac_https + ac_stream + ac_ws,
        "http": ac_http,
        "https": ac_https,
        "stream": ac_stream,
        "websocket": ac_ws,
    });
    let pool_json = json!({
        "hits": pool_hits,
        "dials": pool_dials,
        "hit_rate_pct": pool_hit_rate_pct,
        "active_conns": pool_active_conns,
        "active_streams": pool_active_streams,
        "waiters": pool_waiters,
        "acquire_errors": pool_acq_err,
        "acquire_timeouts": pool_acq_to,
    });
    let static_cache_json = json!({
        "hits": cache_hits,
        "misses": cache_misses,
        "hit_rate_pct": cache_hit_rate_pct,
    });
    let sum_udp_dropped: u64 = if selected_site_filter.is_some() {
        0
    } else {
        node_range_map
            .values()
            .map(|nr| nr.udp_sessions_dropped)
            .sum()
    };
    let security_json = json!({
        "rate_limited": sum_rl,
        "waf_blocked": sum_wb,
        "waf_detected": sum_wd,
        "per_ip_rejected": sum_pir,
        "upstream_errors": sum_ue,
        "udp_sessions_dropped": sum_udp_dropped,
    });

    let mut summary_map = Map::new();
    summary_map.insert("total_nodes".into(), json!(matching_nodes.len()));
    summary_map.insert("online_nodes".into(), json!(online_nodes));
    summary_map.insert("degraded_nodes".into(), json!(degraded_nodes));
    summary_map.insert("offline_nodes".into(), json!(offline_nodes));
    summary_map.insert("total_requests".into(), json!(total_requests));
    summary_map.insert("req_2xx".into(), json!(sum_r2));
    summary_map.insert("req_3xx".into(), json!(sum_r3));
    summary_map.insert("req_4xx".into(), json!(sum_r4));
    summary_map.insert("req_5xx".into(), json!(sum_r5));
    summary_map.insert("error_5xx_pct".into(), json!(error_5xx_pct));
    summary_map.insert("client_4xx_pct".into(), json!(client_4xx_pct));
    summary_map.insert("live_rps".into(), json!(round2(live_fleet_rps)));
    summary_map.insert("avg_rps".into(), json!(avg_rps));
    summary_map.insert("http_bytes_in".into(), json!(sum_h_in));
    summary_map.insert("http_bytes_out".into(), json!(sum_h_out));
    summary_map.insert("live_http_bps_in".into(), json!(live_fleet_http_in));
    summary_map.insert("live_http_bps_out".into(), json!(live_fleet_http_out));
    summary_map.insert("stream_conns".into(), json!(sum_s_conns));
    summary_map.insert("stream_bytes_in".into(), json!(sum_s_in));
    summary_map.insert("stream_bytes_out".into(), json!(sum_s_out));
    summary_map.insert("live_stream_bps_in".into(), json!(live_fleet_stream_in));
    summary_map.insert("live_stream_bps_out".into(), json!(live_fleet_stream_out));
    summary_map.insert("total_bytes_in".into(), json!(sum_h_in + sum_s_in));
    summary_map.insert("total_bytes_out".into(), json!(sum_h_out + sum_s_out));
    summary_map.insert(
        "live_bps_in".into(),
        json!(live_fleet_http_in + live_fleet_stream_in),
    );
    summary_map.insert(
        "live_bps_out".into(),
        json!(live_fleet_http_out + live_fleet_stream_out),
    );
    summary_map.insert("avg_latency_ms".into(), json!(avg_lat_ms));
    summary_map.insert("p50_latency_ms".into(), json!(p50_lat_ms));
    summary_map.insert("p95_latency_ms".into(), json!(p95_lat_ms));
    summary_map.insert("p99_latency_ms".into(), json!(p99_lat_ms));
    summary_map.insert("active_connections".into(), active_connections_json);
    summary_map.insert("pool".into(), pool_json);
    summary_map.insert("static_cache".into(), static_cache_json);
    summary_map.insert("security".into(), security_json);

    Ok(json!({
        "range": win.range_label,
        "from": win.from,
        "to": win.to,
        "granularity": gran,
        "bucket_secs": step_secs,
        "step_secs": step_secs,
        "generated_at": now,
        "filters": {
            "group_id": query.group_id,
            "node_id": query.node_id,
            "site": selected_site_filter,
        },
        "summary": Value::Object(summary_map),
        "series": series,
        "groups": group_rows,
        "nodes": node_rows,
        "sites": site_rows,
        "selected_site": selected_site_detail,
        "streams": stream_rows,
        "l4_backends": l4_backends_rows,
    }))
}

fn build_group_rollup(
    group_id: Option<Uuid>,
    name: String,
    color: String,
    members: &[&NodeStatsRow],
) -> GroupStatsRow {
    let node_count = members.len();
    let online_count = members.iter().filter(|m| m.status == "online").count();
    let active_members: Vec<&&NodeStatsRow> = members
        .iter()
        .filter(|m| matches!(m.status.as_str(), "online" | "degraded"))
        .collect();
    let cpu_avg_pct = if !active_members.is_empty() {
        round1(
            active_members.iter().map(|m| m.cpu_pct).sum::<f64>() / (active_members.len() as f64),
        )
    } else {
        0.0
    };
    let mem_used: u64 = members.iter().map(|m| m.mem_used_bytes).sum();
    let mem_tot: u64 = members.iter().map(|m| m.mem_total_bytes).sum();
    let mem_pct = if mem_tot > 0 {
        round1((mem_used as f64 / mem_tot as f64) * 100.0)
    } else {
        0.0
    };
    let tot_req: u64 = members.iter().map(|m| m.total_requests).sum();
    let r5: u64 = members.iter().map(|m| m.req_5xx).sum();
    let err_pct = if tot_req > 0 {
        round2((r5 as f64 / tot_req as f64) * 100.0)
    } else {
        0.0
    };
    let live_rps = round2(members.iter().map(|m| m.live_rps).sum::<f64>());
    let h_in: u64 = members.iter().map(|m| m.http_bytes_in).sum();
    let h_out: u64 = members.iter().map(|m| m.http_bytes_out).sum();
    let s_in: u64 = members.iter().map(|m| m.stream_bytes_in).sum();
    let s_out: u64 = members.iter().map(|m| m.stream_bytes_out).sum();
    let l_in: u64 = members.iter().map(|m| m.live_bps_in).sum();
    let l_out: u64 = members.iter().map(|m| m.live_bps_out).sum();
    let ac: u64 = members.iter().map(|m| m.active_conns).sum();

    GroupStatsRow {
        group_id,
        name,
        color,
        node_count,
        online_count,
        cpu_avg_pct,
        mem_used_bytes: mem_used,
        mem_total_bytes: mem_tot,
        mem_pct,
        total_requests: tot_req,
        live_rps,
        error_5xx_pct: err_pct,
        http_bytes_in: h_in,
        http_bytes_out: h_out,
        stream_bytes_in: s_in,
        stream_bytes_out: s_out,
        total_bytes_in: h_in + s_in,
        total_bytes_out: h_out + s_out,
        live_bps_in: l_in,
        live_bps_out: l_out,
        active_conns: ac,
    }
}

/// Extracts a focused sub-response from `compute_analytics` for `/api/v1/stats/{nodes,sites,streams}`.
pub fn project_stats_section(full: Value, section: &str) -> Value {
    let Some(mut obj) = full.as_object().cloned() else {
        return Value::Null;
    };
    let mut keep = Map::new();
    for k in [
        "range",
        "from",
        "to",
        "granularity",
        "bucket_secs",
        "step_secs",
        "generated_at",
        "filters",
    ] {
        if let Some(v) = obj.remove(k) {
            keep.insert(k.to_owned(), v);
        }
    }
    match section {
        "nodes" => {
            for k in ["summary", "groups", "nodes", "series"] {
                if let Some(v) = obj.remove(k) {
                    keep.insert(k.to_owned(), v);
                }
            }
        }
        "sites" => {
            for k in ["summary", "sites", "selected_site", "series"] {
                if let Some(v) = obj.remove(k) {
                    keep.insert(k.to_owned(), v);
                }
            }
        }
        "streams" => {
            if let Some(sum) = obj.get("summary").and_then(Value::as_object) {
                for sk in ["pool", "static_cache", "security", "active_connections"] {
                    if let Some(sv) = sum.get(sk) {
                        keep.insert(sk.to_owned(), sv.clone());
                    }
                }
            }
            for k in ["summary", "streams", "l4_backends", "series"] {
                if let Some(v) = obj.remove(k) {
                    keep.insert(k.to_owned(), v);
                }
            }
        }
        _ => return Value::Object(obj),
    }
    Value::Object(keep)
}

#[cfg(test)]
mod tests {
    use super::{SiteDeltaRecord, discover_configured_sites_from_body};

    #[test]
    fn site_delta_record_filters_zero_activity_buckets() {
        let idle = SiteDeltaRecord {
            kind: "stream",
            site: ":20000->127.0.0.1:30000".to_owned(),
            req_2xx: 0,
            req_3xx: 0,
            req_4xx: 0,
            req_5xx: 0,
            conns: 0,
            bytes_in: 0,
            bytes_out: 0,
            upstream_errors: 0,
            rate_limited: 0,
            waf_blocked: 0,
            duration_micros_sum: 0,
            duration_count: 0,
            lat_buckets: [0; 7],
        };
        assert!(!idle.has_activity());

        let mut active = idle;
        active.bytes_in = 1400;
        assert!(active.has_activity());
    }

    #[test]
    fn discover_configured_sites_excludes_udp_and_quic_streams() {
        let body = r#"
https://edge.example.com {
    reverse_proxy 127.0.0.1:8080
}
udp://:20000-20010 {
    proxy 127.0.0.1:30000-30010
}
quic://hysteria.example.com:443 {
    proxy 127.0.0.1:18443
}
"#;
        let sites = discover_configured_sites_from_body("caddyfile", body);
        assert_eq!(sites, vec![("edge.example.com".to_owned(), true)]);
    }

    #[test]
    fn process_polled_metrics_computes_exact_tls_stream_up_down_bps() {
        use chrono::{Duration, Utc};
        use serde_json::json;

        let t0 = Utc::now();
        let mut p0 = json!({
            "host": { "host_uptime_secs": 1000 },
            "raddy": {
                "uptime_seconds": 500,
                "stream": { "connections": 1, "bytes_in": 1_000_000, "bytes_out": 5_000_000 },
                "streams": [{
                    "listener": "0.0.0.0:443",
                    "sni": "reality.example.com",
                    "mode": "tls_passthrough",
                    "active_conns": 1,
                    "total_conns": 1,
                    "bytes_in": 1_000_000,
                    "bytes_out": 5_000_000,
                    "dial_errors": 0
                }]
            }
        });
        let _ = super::process_polled_metrics(&mut p0, None, t0);

        // 2 seconds later: +4 MB client->server (up/in = 2 MB/s), +20 MB server->client (down/out = 10 MB/s)
        let t1 = t0 + Duration::seconds(2);
        let mut p1 = json!({
            "host": { "host_uptime_secs": 1002 },
            "raddy": {
                "uptime_seconds": 502,
                "stream": { "connections": 1, "bytes_in": 5_000_000, "bytes_out": 25_000_000 },
                "streams": [{
                    "listener": "0.0.0.0:443",
                    "sni": "reality.example.com",
                    "mode": "tls_passthrough",
                    "active_conns": 1,
                    "total_conns": 1,
                    "bytes_in": 5_000_000,
                    "bytes_out": 25_000_000,
                    "dial_errors": 0
                }]
            }
        });
        let batch = super::process_polled_metrics(&mut p1, Some((Some(t0), Some(p0))), t1);
        assert_eq!(batch.node.stream_bytes_in, 4_000_000);
        assert_eq!(batch.node.stream_bytes_out, 20_000_000);
        assert_eq!(p1["rates"]["stream_rx_bps"], 2_000_000);
        assert_eq!(p1["rates"]["stream_tx_bps"], 10_000_000);
        assert_eq!(p1["raddy"]["stream"]["bytes_in_per_sec"], 2_000_000);
        assert_eq!(p1["raddy"]["stream"]["bytes_out_per_sec"], 10_000_000);
        assert_eq!(p1["raddy"]["streams"][0]["rx_bps"], 2_000_000);
        assert_eq!(p1["raddy"]["streams"][0]["tx_bps"], 10_000_000);
    }
}
