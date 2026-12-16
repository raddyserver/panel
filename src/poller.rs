use std::{sync::Arc, time::Duration};

use futures_util::stream::{self, StreamExt};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::AppState;

/// Periodically polls enabled nodes over mTLS (`GET /v1/metrics`), persists snapshots to
/// PostgreSQL `node_metrics`, updates live node status, and prunes expired metric history.
pub fn spawn_poller(state: Arc<AppState>) {
    tokio::spawn(async move {
        let interval_secs = state.config.poll_interval_secs.max(3);
        let mut tick = tokio::time::interval(Duration::from_secs(interval_secs));
        let mut prune_counter: u64 = 0;

        loop {
            tick.tick().await;
            let nodes: Vec<(Uuid, String, i32)> =
                match sqlx::query_as("SELECT id, host, agent_port FROM nodes WHERE enabled = TRUE")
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
                .for_each_concurrent(16, |(id, host, port)| {
                    let state = state.clone();
                    async move {
                        poll_one_node(&state, id, &host, port).await;
                    }
                })
                .await;

            prune_counter = prune_counter.wrapping_add(1);
            if prune_counter.is_multiple_of(60) {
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

pub async fn poll_one_node(state: &AppState, node_id: Uuid, host: &str, port: i32) {
    match state.agent.metrics(host, port).await {
        Ok(metrics) => {
            let status = if metrics.raddy_healthy {
                "online"
            } else {
                "degraded"
            };
            let payload = serde_json::to_value(&metrics).unwrap_or_default();
            let res = sqlx::query(
                "UPDATE nodes
                 SET status = $2,
                     raddy_healthy = $3,
                     raddy_version = $4,
                     agent_version = $5,
                     active_config_sha256 = $6,
                     last_error = NULL,
                     last_seen_at = NOW(),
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
            .execute(&state.db)
            .await;

            if let Err(err) = res {
                warn!(%node_id, %err, "failed to update polled node status");
                return;
            }
            if let Err(err) =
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
