import { useEffect, useState } from 'react';
import { ArrowRight, Plus, ShieldAlert } from 'lucide-react';
import {
  api,
  formatBytes,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import type { NavRoute } from '../components/TopNav';
import {
  AreaChart,
  MetricTile,
  PageHeader,
  StatusDot,
  btnPrimaryCls,
  formatRelativeTime,
  regionFlag,
} from '../components/ui';

export function HomePage({
  data,
  nodes,
  templates,
  files,
  onNavigate,
  onOpenNode,
  onAddNode,
}: {
  data: DashboardData;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onNavigate: (route: NavRoute) => void;
  onOpenNode: (nodeId: string) => void;
  onAddNode: () => void;
}) {
  const { fleet } = data;
  const [seriesPrimary, setSeriesPrimary] = useState<number[]>([]);
  const [seriesSecondary, setSeriesSecondary] = useState<number[]>([]);

  useEffect(() => {
    let cancelled = false;
    const sampleNodes = nodes.slice(0, 6);
    if (sampleNodes.length === 0) {
      setSeriesPrimary([]);
      setSeriesSecondary([]);
      return;
    }

    void Promise.allSettled(sampleNodes.map((n) => api.nodeMetrics(n.id, 60))).then((results) => {
      if (cancelled) return;
      const bucketCount = 16;
      const cpuBuckets = new Array<number>(bucketCount).fill(0);
      const streamBuckets = new Array<number>(bucketCount).fill(0);
      const counts = new Array<number>(bucketCount).fill(0);

      for (const r of results) {
        if (r.status !== 'fulfilled' || r.value.length === 0) continue;
        const pts = r.value;
        for (let b = 0; b < bucketCount; b++) {
          const idx = Math.min(pts.length - 1, Math.floor((b / (bucketCount - 1)) * (pts.length - 1)));
          const p = pts[idx]?.payload;
          cpuBuckets[b] += p?.host?.cpu_usage_percent ?? 0;
          streamBuckets[b] +=
            (p?.raddy?.pool?.active_streams ?? 0) +
            (p?.raddy?.active_connections?.https ?? 0) +
            (p?.raddy?.active_connections?.stream ?? 0);
          counts[b] += 1;
        }
      }

      const avgCpu = cpuBuckets.map((v, i) => (counts[i] > 0 ? Math.round((v / counts[i]) * 10) / 10 : 0));
      setSeriesPrimary(streamBuckets.some((v) => v > 0) ? streamBuckets : avgCpu);
      setSeriesSecondary(avgCpu);
    });

    return () => {
      cancelled = true;
    };
  }, [nodes]);

  const totalPoolConns = nodes.reduce(
    (acc, n) => acc + (n.last_metrics?.raddy?.pool?.active_conns ?? 0),
    0,
  );
  const totalUpstreamErrors = nodes.reduce(
    (acc, n) => acc + (n.last_metrics?.raddy?.upstream_errors_total ?? 0),
    0,
  );
  const totalWafRate = nodes.reduce(
    (acc, n) =>
      acc +
      (n.last_metrics?.raddy?.waf_blocked_total ?? 0) +
      (n.last_metrics?.raddy?.rate_limited_total ?? 0),
    0,
  );
  const hasWarn = fleet.offline > 0 || fleet.degraded > 0 || totalUpstreamErrors > 0;

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title="Обзор"
        description="Сводка состояния кластера Raddy"
        actions={
          <button type="button" onClick={onAddNode} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            Добавить ноду
          </button>
        }
      />

      {data.expiring_certs.length > 0 && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/[0.08] px-4 py-3 text-xs text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            Скоро истекают TLS-сертификаты:{' '}
            {data.expiring_certs
              .map((c) => `${c.node_name} (${c.host}: ${(c.remaining_secs / 86400).toFixed(1)}д)`)
              .join(', ')}
          </div>
        </div>
      )}

      {/* O1 Cockpit: 4 Soft Mist Tiles */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <MetricTile
          label="Ноды онлайн"
          value={`${fleet.online} / ${fleet.total}`}
          hint={
            fleet.offline > 0
              ? `${fleet.offline} офлайн`
              : fleet.total > 0
                ? 'Все на связи'
                : 'Нет нод'
          }
          tone={fleet.offline > 0 ? 'warn' : 'default'}
          onClick={() => onNavigate('nodes')}
        />
        <MetricTile
          label="Потоки и соединения"
          value={`${fleet.pool_active_streams.toLocaleString()}`}
          hint={`${fleet.active_connections} соед. · ${totalPoolConns} h2c conns`}
          onClick={() => onNavigate('nodes-metrics')}
        />
        <MetricTile
          label="Трафик L4"
          value={formatBytes(fleet.stream_bytes_in + fleet.stream_bytes_out)}
          hint={`↓ ${formatBytes(fleet.stream_bytes_in)} · ↑ ${formatBytes(fleet.stream_bytes_out)}`}
          onClick={() => onNavigate('nodes-metrics')}
        />
        <MetricTile
          label="Конфигурация и щит"
          value={`${templates.length} проф. · ${files.length} файл.`}
          hint={
            totalUpstreamErrors > 0 || totalWafRate > 0
              ? `Ошибки: ${totalUpstreamErrors} · Защита: ${totalWafRate}`
              : 'Ошибок нет'
          }
          tone={hasWarn ? 'warn' : 'default'}
          onClick={() => onNavigate('nodes-metrics')}
        />
      </div>

      {/* 2-Column Cockpit: Cluster Chart + Recent Events */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-white">Нагрузка кластера</h2>
                <p className="mt-0.5 text-[11px] text-[#7e8599]">
                  Потоки (индиго) и средняя загрузка CPU (зелёный) за последний час
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('nodes-metrics')}
                className="inline-flex items-center gap-1 text-xs text-indigo-300 transition-colors hover:text-indigo-200"
              >
                Телеметрия
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <AreaChart
              primary={seriesPrimary.length >= 2 ? seriesPrimary : [0, 0]}
              secondary={seriesSecondary.length >= 2 ? seriesSecondary : undefined}
              height={148}
            />
          </div>

          {/* Quick Nodes Pulse */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
            <div className="flex items-center justify-between border-b border-white/[0.05] px-5 py-3.5">
              <h2 className="text-sm font-medium text-white">Ноды</h2>
              <button
                type="button"
                onClick={() => onNavigate('nodes')}
                className="inline-flex items-center gap-1 text-xs text-[#838a9c] transition-colors hover:text-white"
              >
                Все ноды
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="divide-y divide-white/[0.05]">
              {nodes.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-[#6f7688]">
                  Нод пока нет — добавьте первый сервер.
                </div>
              ) : (
                nodes.slice(0, 5).map((n) => {
                  const h = n.last_metrics?.host;
                  const memPct =
                    h?.memory_total_bytes && h.memory_total_bytes > 0
                      ? Math.round(((h.memory_used_bytes ?? 0) / h.memory_total_bytes) * 100)
                      : null;
                  const flag = regionFlag(n.region);
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => onOpenNode(n.id)}
                      className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left text-xs transition-colors hover:bg-white/[0.025]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <StatusDot status={n.status} glow={n.status === 'online'} />
                        <span className="truncate font-medium text-[#f3f4f6]">
                          {flag ? `${flag} ` : ''}
                          {n.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-4 text-[#8b93a7] tabular-nums">
                        <span>
                          CPU {h?.cpu_usage_percent != null ? `${Math.round(h.cpu_usage_percent)}%` : '—'}
                        </span>
                        <span>RAM {memPct != null ? `${memPct}%` : '—'}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Right: Recent Activity */}
        <div className="flex flex-col rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-medium text-white">Последние события</h2>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="text-xs text-[#838a9c] transition-colors hover:text-white"
            >
              Все →
            </button>
          </div>

          {data.recent_audit.length === 0 ? (
            <div className="flex flex-1 items-center justify-center py-10 text-center text-xs text-[#6f7688]">
              Событий пока нет.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.05] text-xs">
              {data.recent_audit.slice(0, 7).map((a) => (
                <div key={a.id} className="flex items-start justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-[#eceef2]">{a.action}</div>
                    <div className="mt-0.5 truncate text-[11px] text-[#697084]">
                      {a.actor} · {a.target_type}
                    </div>
                  </div>
                  <span className="shrink-0 text-[11px] text-[#697084] tabular-nums">
                    {formatRelativeTime(a.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
