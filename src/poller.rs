use std::{sync::Arc, time::Duration};

use chrono::{DateTime, Utc};
use futures_util::stream::{self, StreamExt};
use serde_json::Value;
use tokio::time::MissedTickBehavior;
use tracing::{debug, warn};
use uuid::Uuid;

use crate::AppState;

type PollNodeRow = (
    Uuid,
    String,
    i32,
    Option<String>,
    Option<DateTime<Utc>>,
    Option<Value>,
);

/// Periodically polls enabled nodes over mTLS (`GET /v1/metrics`), persists snapshots to
/// PostgreSQL `node_metrics`, updates live node status, and prunes expired metric history.
pub fn spawn_poller(state: Arc<AppState>) {
    tokio::spawn(async move {
        let interval_secs = state.config.poll_interval_secs.max(2);
        let history_every = (10 / interval_secs).max(1);
        let mut tick = tokio::time::interval(Duration::from_secs(interval_secs));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut tick_counter: u64 = 0;

        loop {
            tick.tick().await;
            let record_history = tick_counter.is_multiple_of(history_every);
            let nodes: Vec<PollNodeRow> = match sqlx::query_as(
                "SELECT id, host, agent_port, cert_sha256, last_seen_at, last_metrics
                 FROM nodes
                 WHERE enabled = TRUE",
            )
            .fetch_all(&state.db)
            .await
            {
                Ok(rows) => rows,
                Err(err) => {
                    warn!(%err, "poller failed to query enabled nodes");
                    continue;
                }
            };

            stream::iter(nodes)
                .for_each_concurrent(
                    12,
                    |(id, host, port, cert_sha256, last_seen_at, last_metrics)| {
                        let state = state.clone();
                        async move {
                            poll_one_node_inner(
                                &state,
                                id,
                                &host,
                                port,
                                cert_sha256.as_deref(),
                                Some((last_seen_at, last_metrics)),
                                record_history,
                            )
                            .await;
                        }
                    },
                )
                .await;

            tick_counter = tick_counter.wrapping_add(1);
            if tick_counter.is_multiple_of(300) {
                let retention_days = state.config.metrics_retention_days.max(1);
                if let Err(err) = sqlx::query(
                    "DELETE FROM node_metrics WHERE recorded_at < NOW() - ($1::bigint * INTERVAL '1 day')",
                )
                .bind(retention_days)
                .execute(&state.db)
                .await
                {
                    warn!(%err, "failed to prune old node_metrics rows");
                }
            }
        }
    });
}

pub async fn poll_one_node(
    state: &AppState,
    node_id: Uuid,
    host: &str,
    port: i32,
    cert_sha256: Option<&str>,
    prev: Option<(Option<DateTime<Utc>>, Option<Value>)>,
) {
    poll_one_node_inner(state, node_id, host, port, cert_sha256, prev, true).await;
}

async fn poll_one_node_inner(
    state: &AppState,
    node_id: Uuid,
    host: &str,
    port: i32,
    cert_sha256: Option<&str>,
    prev: Option<(Option<DateTime<Utc>>, Option<Value>)>,
    record_history: bool,
) {
    match state.agent_client().metrics(host, port, cert_sha256).await {
        Ok(metrics) => {
            let status = if metrics.raddy_healthy {
                "online"
            } else {
                "degraded"
            };
            let now = Utc::now();
            let mut payload = serde_json::to_value(&metrics).unwrap_or_default();
            inject_reload_uptime(&mut payload, prev.as_ref());
            inject_stream_rates(&mut payload, prev, now);

            let res = sqlx::query(
                "UPDATE nodes
                 SET status = $2,
                     raddy_healthy = $3,
                     raddy_version = $4,
                     agent_version = $5,
                     active_config_sha256 = $6,
                     last_error = NULL,
                     last_seen_at = $8,
                     last_metrics = $7,
                     updated_at = NOW()
                 WHERE id = $1",
            )
            .bind(node_id)
            .bind(status)
            .bind(metrics.raddy_healthy)
            .bind(&metrics.raddy_version)
            .bind(&metrics.agent_version)
            .bind(&metrics.active_config_sha256)
            .bind(&payload)
            .bind(now)
            .execute(&state.db)
            .await;

            if let Err(err) = res {
                warn!(%node_id, %err, "failed to update polled node status");
                return;
            }
            if record_history
                && let Err(err) =
                    sqlx::query("INSERT INTO node_metrics (node_id, payload) VALUES ($1, $2)")
                        .bind(node_id)
                        .bind(&payload)
                        .execute(&state.db)
                        .await
            {
                debug!(%node_id, %err, "failed to insert node_metrics row");
            }
        }
        Err(err) => {
            let msg = format!("{err:#}");
            debug!(%node_id, %host, port, error = %msg, "node mTLS poll failed");
            let _ = sqlx::query(
                "UPDATE nodes
                 SET status = 'offline',
                     raddy_healthy = FALSE,
                     last_error = $2,
                     updated_at = NOW()
                 WHERE id = $1",
            )
            .bind(node_id)
            .bind(&msg)
            .execute(&state.db)
            .await;
        }
    }
}

/// Computes live ingress/egress bytes/sec from consecutive cumulative Raddy stream counters.
fn inject_stream_rates(
    payload: &mut Value,
    prev: Option<(Option<DateTime<Utc>>, Option<Value>)>,
    now: DateTime<Utc>,
) {
    let Some(cur_stream) = payload
        .get_mut("raddy")
        .and_then(Value::as_object_mut)
        .and_then(|r| r.get_mut("stream"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };

    let cur_in = cur_stream
        .get("bytes_in")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cur_out = cur_stream
        .get("bytes_out")
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let mut bps_in = 0u64;
    let mut bps_out = 0u64;

    if let Some((Some(prev_ts), Some(prev_metrics))) = prev
        && let Some(prev_stream) = prev_metrics.get("raddy").and_then(|r| r.get("stream"))
    {
        let elapsed_secs = (now - prev_ts).num_milliseconds() as f64 / 1000.0;
        if (0.5..=300.0).contains(&elapsed_secs) {
            let prev_in = prev_stream
                .get("bytes_in")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let prev_out = prev_stream
                .get("bytes_out")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            if cur_in >= prev_in {
                bps_in = ((cur_in - prev_in) as f64 / elapsed_secs).round() as u64;
            }
            if cur_out >= prev_out {
                bps_out = ((cur_out - prev_out) as f64 / elapsed_secs).round() as u64;
            }
        } else if elapsed_secs < 0.5 {
            // Preserve previous rate on rapid manual refresh clicks
            bps_in = prev_stream
                .get("bytes_in_per_sec")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            bps_out = prev_stream
                .get("bytes_out_per_sec")
                .and_then(Value::as_u64)
                .unwrap_or(0);
        }
    }

    cur_stream.insert("bytes_in_per_sec".into(), Value::from(bps_in));
    cur_stream.insert("bytes_out_per_sec".into(), Value::from(bps_out));
}

/// Derives `raddy.since_reload_seconds` (time since last Raddy restart or successful `SIGUSR1`
/// reload) when the node runs a Raddy build that does not yet report it natively.
pub(crate) fn inject_reload_uptime(
    payload: &mut Value,
    prev: Option<&(Option<DateTime<Utc>>, Option<Value>)>,
) {
    let Some(cur_raddy) = payload.get_mut("raddy").and_then(Value::as_object_mut) else {
        return;
    };
    if cur_raddy
        .get("since_reload_seconds")
        .and_then(Value::as_u64)
        .is_some()
    {
        return;
    }
    let Some(cur_uptime) = cur_raddy.get("uptime_seconds").and_then(Value::as_u64) else {
        return;
    };
    let cur_reloads_ok = cur_raddy
        .get("reloads")
        .and_then(|r| r.get("ok"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let prev_raddy = prev
        .and_then(|(_, prev_metrics)| prev_metrics.as_ref())
        .and_then(|m| m.get("raddy"));

    let offset = if let Some(prev_r) = prev_raddy {
        let prev_uptime = prev_r
            .get("uptime_seconds")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let prev_reloads_ok = prev_r
            .get("reloads")
            .and_then(|r| r.get("ok"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let prev_offset = prev_r
            .get("_reload_uptime_offset_secs")
            .and_then(Value::as_u64)
            .unwrap_or(0);

        if cur_uptime >= prev_uptime && cur_reloads_ok >= prev_reloads_ok {
            if cur_reloads_ok > prev_reloads_ok {
                cur_uptime
            } else {
                prev_offset.min(cur_uptime)
            }
        } else {
            // Raddy process restarted (or upgraded via SIGUSR2) — uptime_seconds already reset.
            0
        }
    } else {
        0
    };

    cur_raddy.insert("_reload_uptime_offset_secs".into(), Value::from(offset));
    cur_raddy.insert(
        "since_reload_seconds".into(),
        Value::from(cur_uptime.saturating_sub(offset)),
    );
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::inject_reload_uptime;

    #[test]
    fn preserves_native_since_reload_seconds() {
        let mut payload = json!({
            "raddy": {
                "uptime_seconds": 500,
                "since_reload_seconds": 42,
                "reloads": { "ok": 3, "error": 0 }
            }
        });
        inject_reload_uptime(&mut payload, None);
        assert_eq!(payload["raddy"]["since_reload_seconds"], 42);
        assert!(payload["raddy"].get("_reload_uptime_offset_secs").is_none());
    }

    #[test]
    fn tracks_reload_and_restart_for_legacy_raddy_metrics() {
        // Initial poll: no reloads yet -> equals uptime_seconds
        let mut p1 = json!({
            "raddy": { "uptime_seconds": 3600, "reloads": { "ok": 0, "error": 0 } }
        });
        inject_reload_uptime(&mut p1, None);
        assert_eq!(p1["raddy"]["since_reload_seconds"], 3600);

        // External or panel SIGUSR1 reload succeeds -> reloads.ok increments -> resets to 0
        let mut p2 = json!({
            "raddy": { "uptime_seconds": 3610, "reloads": { "ok": 1, "error": 0 } }
        });
        inject_reload_uptime(&mut p2, Some(&(None, Some(p1.clone()))));
        assert_eq!(p2["raddy"]["since_reload_seconds"], 0);

        // Normal ticks after reload -> counts seconds since reload
        let mut p3 = json!({
            "raddy": { "uptime_seconds": 3675, "reloads": { "ok": 1, "error": 0 } }
        });
        inject_reload_uptime(&mut p3, Some(&(None, Some(p2.clone()))));
        assert_eq!(p3["raddy"]["since_reload_seconds"], 65);

        // Rejected reload (reloads.error increments, reloads.ok unchanged) -> keeps counting
        let mut p4 = json!({
            "raddy": { "uptime_seconds": 3690, "reloads": { "ok": 1, "error": 1 } }
        });
        inject_reload_uptime(&mut p4, Some(&(None, Some(p3.clone()))));
        assert_eq!(p4["raddy"]["since_reload_seconds"], 80);

        // Raddy restarts on its own -> uptime_seconds drops -> resets to new process uptime
        let mut p5 = json!({
            "raddy": { "uptime_seconds": 12, "reloads": { "ok": 0, "error": 0 } }
        });
        inject_reload_uptime(&mut p5, Some(&(None, Some(p4.clone()))));
        assert_eq!(p5["raddy"]["since_reload_seconds"], 12);
    }
}
