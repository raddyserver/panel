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
    match state.agent.metrics(host, port, cert_sha256).await {
        Ok(metrics) => {
            let status = if metrics.raddy_healthy {
                "online"
            } else {
                "degraded"
            };
            let now = Utc::now();
            let mut payload = serde_json::to_value(&metrics).unwrap_or_default();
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
