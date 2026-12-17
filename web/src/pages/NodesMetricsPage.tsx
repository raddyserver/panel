import { useEffect, useMemo, useState } from 'react';
import { Shield } from 'lucide-react';
import { api, formatBytes, type NodeRow } from '../api';
import {
  AreaChart,
  EmptyState,
  PageHeader,
  ProgressBar,
  StatusDot,
  formatUptime,
  regionFlag,
} from '../components/ui';

type TelemetryTab = 'perf' | 'shield' | 'l4';

export function NodesMetricsPage({
  nodes,
  onOpenNode,
}: {
  nodes: NodeRow[];
  onOpenNode: (nodeId: string) => void;
}) {
  const [tab, setTab] = useState<TelemetryTab>('perf');
  const [selectedNodeId, setSelectedNodeId] = useState<string>('all');
  const [rangeMinutes, setRangeMinutes] = useState<number>(60);
  const [chartPrimary, setChartPrimary] = useState<number[]>([]);
  const [chartSecondary, setChartSecondary] = useState<number[]>([]);

  const scopedNodes = useMemo(
    () => (selectedNodeId === 'all' ? nodes : nodes.filter((n) => n.id === selectedNodeId)),
    [nodes, selectedNodeId],
  );

  useEffect(() => {
    let cancelled = false;
    const targets = scopedNodes.slice(0, 6);
    if (targets.length === 0) {
      setChartPrimary([]);
      setChartSecondary([]);
      return;
    }

    void Promise.allSettled(targets.map((n) => api.nodeMetrics(n.id, rangeMinutes))).then(
      (results) => {
        if (cancelled) return;
        const buckets = 18;
        const streams = new Array<number>(buckets).fill(0);
        const cpuSum = new Array<number>(buckets).fill(0);
        const cnt = new Array<number>(buckets).fill(0);

        for (const r of results) {
          if (r.status !== 'fulfilled' || r.value.length === 0) continue;
          const pts = r.value;
          for (let b = 0; b < buckets; b++) {
            const idx = Math.min(pts.length - 1, Math.floor((b / (buckets - 1)) * (pts.length - 1)));
            const p = pts[idx]?.payload;
            streams[b] +=
              (p?.raddy?.pool?.active_streams ?? 0) +
              (p?.raddy?.active_connections?.https ?? 0) +
              (p?.raddy?.active_connections?.stream ?? 0);
            cpuSum[b] += p?.host?.cpu_usage_percent ?? 0;
            cnt[b] += 1;
          }
        }
        const avgCpu = cpuSum.map((v, i) => (cnt[i] > 0 ? Math.round((v / cnt[i]) * 10) / 10 : 0));
        setChartPrimary(streams.some((v) => v > 0) ? streams : avgCpu);
        setChartSecondary(avgCpu);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [scopedNodes, rangeMinutes]);

  const agg = useMemo(() => {
    let activeConns = 0;
    let activeStreams = 0;
    let poolHits = 0;
    let poolDials = 0;
    let poolWaiters = 0;
    let poolErrors = 0;
    let cpuSum = 0;
    let memPctSum = 0;
    let hostCount = 0;
    let req2xx = 0;
    let req4xx = 0;
    let req5xx = 0;
    let wafBlocked = 0;
    let rateLimited = 0;
    let upstreamErrors = 0;
    let l4Conns = 0;
    let bytesIn = 0;
    let bytesOut = 0;
    const certs: Array<{ node: string; host: string; days: number }> = [];

    for (const n of scopedNodes) {
      const h = n.last_metrics?.host;
      const r = n.last_metrics?.raddy;
      if (h) {
        hostCount++;
        cpuSum += h.cpu_usage_percent ?? 0;
        const mPct =
          h.memory_total_bytes && h.memory_total_bytes > 0
            ? ((h.memory_used_bytes ?? 0) / h.memory_total_bytes) * 100
            : 0;
        memPctSum += mPct;
      }
      if (r) {
        activeConns += r.pool?.active_conns ?? 0;
        activeStreams += r.pool?.active_streams ?? 0;
        poolHits += r.pool?.hits ?? 0;
        poolDials += r.pool?.dials ?? 0;
        poolWaiters += r.pool?.waiters ?? 0;
        poolErrors += (r.pool?.acquire_errors ?? 0) + (r.pool?.acquire_timeouts ?? 0);
        req2xx += r.http_requests?.['2xx'] ?? 0;
        req4xx += r.http_requests?.['4xx'] ?? 0;
        req5xx += r.http_requests?.['5xx'] ?? 0;
        wafBlocked += r.waf_blocked_total ?? 0;
        rateLimited += r.rate_limited_total ?? 0;
        upstreamErrors += r.upstream_errors_total ?? 0;
        l4Conns += r.stream?.connections ?? 0;
        bytesIn += r.stream?.bytes_in ?? 0;
        bytesOut += r.stream?.bytes_out ?? 0;
        if (r.cert_expiry_seconds) {
          for (const [host, secs] of Object.entries(r.cert_expiry_seconds)) {
            certs.push({ node: n.name, host, days: secs / 86400 });
          }
        }
      }
    }

    const totalPoolOps = poolHits + poolDials;
    const hitRate = totalPoolOps > 0 ? `${((poolHits / totalPoolOps) * 100).toFixed(1)}%` : '—';

    return {
      activeConns,
      activeStreams,
      hitRate,
      poolWaiters,
      poolErrors,
      avgCpu: hostCount > 0 ? Math.round(cpuSum / hostCount) : 0,
      avgMemPct: hostCount > 0 ? Math.round(memPctSum / hostCount) : 0,
      req2xx,
      req4xx,
      req5xx,
      wafBlocked,
      rateLimited,
      upstreamErrors,
      l4Conns,
      bytesIn,
      bytesOut,
      certs: certs.sort((a, b) => a.days - b.days),
    };
  }, [scopedNodes]);

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title="Телеметрия"
        description="Производительность h2c-пула, безопасность и L4-трафик Raddy"
        actions={
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={selectedNodeId}
              onChange={(e) => setSelectedNodeId(e.target.value)}
              className="rounded-xl border border-white/[0.08] bg-[#171a21] px-3 py-1.5 text-xs text-[#eceef2] focus:border-indigo-400/50 focus:outline-none"
            >
              <option value="all">Весь флот ({nodes.length})</option>
              {nodes.map((n) => {
                const flag = regionFlag(n.region);
                return (
                  <option key={n.id} value={n.id}>
                    {flag ? `${flag} ` : ''}
                    {n.name}
                  </option>
                );
              })}
            </select>

            <div className="flex rounded-xl border border-white/[0.06] bg-[#171a21] p-0.5">
              {(
                [
                  [15, '15м'],
                  [60, '1ч'],
                  [1440, '24ч'],
                ] as const
              ).map(([mins, label]) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setRangeMinutes(mins)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] transition-colors ${
                    rangeMinutes === mins
                      ? 'bg-white/[0.1] font-medium text-white'
                      : 'text-[#7e8599] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        }
      />

      {nodes.length === 0 ? (
        <EmptyState
          title="Нет данных телеметрии"
          description="Добавьте ноду в разделе «Ноды», чтобы начать сбор метрик."
        />
      ) : (
        /* S2: 3 clean internal tabs */
        <div className="space-y-5">
          <div className="flex items-center gap-6 border-b border-white/[0.06] text-xs">
            {(
              [
                ['perf', 'Производительность и пул'],
                ['shield', 'Щит и безопасность'],
                ['l4', 'Сеть и L4'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`border-b-2 pb-2.5 transition-colors ${
                  tab === id
                    ? 'border-indigo-400 font-medium text-white'
                    : 'border-transparent text-[#7e8599] hover:text-[#d1d5db]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'perf' && (
            <div className="animate-page-enter space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 lg:col-span-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-sm font-medium text-white">Потоки и нагрузка CPU</span>
                    <span className="text-[#8b93a7] tabular-nums">
                      {agg.activeStreams.toLocaleString()} потоков · CPU {agg.avgCpu}%
                    </span>
                  </div>
                  <AreaChart primary={chartPrimary} secondary={chartSecondary} height={152} />
                </div>

                <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 text-xs">
                  <div className="text-sm font-medium text-white">h2c-пул и ресурсы</div>
                  <div className="divide-y divide-white/[0.05] tabular-nums">
                    <Row label="Активные h2c-соединения" value={String(agg.activeConns)} />
                    <Row label="Попадания в пул (hits)" value={agg.hitRate} good />
                    <Row
                      label="Очередь (waiters)"
                      value={String(agg.poolWaiters)}
                      warn={agg.poolWaiters > 0}
                    />
                    <Row
                      label="Ошибки / таймауты пула"
                      value={String(agg.poolErrors)}
                      warn={agg.poolErrors > 0}
                    />
                    <Row
                      label="Средние CPU · RAM"
                      value={`${agg.avgCpu}% · ${agg.avgMemPct}%`}
                    />
                  </div>
                </div>
              </div>

              {/* Per-node resource cards */}
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {scopedNodes.map((n) => {
                  const h = n.last_metrics?.host;
                  const r = n.last_metrics?.raddy;
                  const cpu = h?.cpu_usage_percent ?? 0;
                  const memPct =
                    h?.memory_total_bytes && h.memory_total_bytes > 0
                      ? Math.round(((h.memory_used_bytes ?? 0) / h.memory_total_bytes) * 100)
                      : 0;
                  const flag = regionFlag(n.region);
                  return (
                    <div
                      key={n.id}
                      onClick={() => onOpenNode(n.id)}
                      className="cursor-pointer space-y-3 rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 transition-all hover:border-indigo-400/35 hover:bg-[#1a1e27]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <StatusDot status={n.status} glow={n.status === 'online'} />
                          <span className="text-sm font-medium text-white">
                            {flag ? `${flag} ` : ''}
                            {n.name}
                          </span>
                        </div>
                        <span className="text-xs text-[#7e8599] tabular-nums">
                          up {formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
                        <div className="space-y-1.5">
                          <div className="flex justify-between">
                            <span className="text-[#7e8599]">CPU</span>
                            <span className="text-[#eceef2]">{Math.round(cpu)}%</span>
                          </div>
                          <ProgressBar value={cpu} color="indigo" />
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex justify-between">
                            <span className="text-[#7e8599]">RAM</span>
                            <span className="text-[#eceef2]">{memPct}%</span>
                          </div>
                          <ProgressBar value={memPct} color="emerald" />
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-white/[0.05] pt-2.5 text-[11px] text-[#8b93a7] tabular-nums">
                        <span>
                          Пул: {r?.pool?.active_streams ?? 0} потоков / {r?.pool?.active_conns ?? 0}{' '}
                          conns
                        </span>
                        <span>
                          FD: {r?.open_fds ?? '—'} · Reloads: {r?.reloads?.ok ?? 0}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'shield' && (
            <div className="animate-page-enter space-y-4">
              <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                  <div className="text-[11px] text-[#7e8599]">HTTP 2xx / 4xx / 5xx</div>
                  <div className="mt-1.5 text-base font-medium text-white">
                    {agg.req2xx.toLocaleString()} / {agg.req4xx.toLocaleString()} /{' '}
                    <span className={agg.req5xx > 0 ? 'text-amber-300' : 'text-[#98a0b4]'}>
                      {agg.req5xx.toLocaleString()}
                    </span>
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                  <div className="text-[11px] text-[#7e8599]">Заблокировано WAF</div>
                  <div className="mt-1.5 text-xl font-medium text-white">
                    {agg.wafBlocked.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                  <div className="text-[11px] text-[#7e8599]">Rate Limit</div>
                  <div className="mt-1.5 text-xl font-medium text-white">
                    {agg.rateLimited.toLocaleString()}
                  </div>
                </div>
                <div
                  className={`rounded-2xl border bg-[#171a21] p-4 tabular-nums ${
                    agg.upstreamErrors > 0 ? 'border-amber-400/25' : 'border-white/[0.06]'
                  }`}
                >
                  <div className="text-[11px] text-[#7e8599]">Ошибки upstream</div>
                  <div
                    className={`mt-1.5 text-xl font-medium ${
                      agg.upstreamErrors > 0 ? 'text-amber-200' : 'text-emerald-400'
                    }`}
                  >
                    {agg.upstreamErrors.toLocaleString()}
                  </div>
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-indigo-300" />
                    <span className="text-sm font-medium text-white">
                      TLS-сертификаты и защита нод
                    </span>
                  </div>
                  <span className="text-[11px] text-[#7e8599]">
                    {agg.certs.length} сертификатов
                  </span>
                </div>
                {agg.certs.length === 0 ? (
                  <div className="px-5 py-8 text-center text-xs text-[#7e8599]">
                    Активных метрик сроков сертификатов пока нет — они появятся после подключения
                    HTTPS-сайтов на нодах.
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.05] text-xs tabular-nums">
                    {agg.certs.map((c, idx) => (
                      <div
                        key={`${c.node}-${c.host}-${idx}`}
                        className="flex items-center justify-between gap-4 px-5 py-3"
                      >
                        <div>
                          <span className="font-medium text-[#f3f4f6]">{c.host}</span>
                          <span className="ml-2 text-[#7e8599]">· {c.node}</span>
                        </div>
                        <span
                          className={
                            c.days < 14
                              ? 'font-medium text-amber-300'
                              : 'text-emerald-400'
                          }
                        >
                          {c.days.toFixed(1)} дн.
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'l4' && (
            <div className="animate-page-enter space-y-4">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                  <div className="text-[11px] text-[#7e8599]">L4 соединения</div>
                  <div className="mt-1.5 text-xl font-medium text-white">
                    {agg.l4Conns.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                  <div className="text-[11px] text-[#7e8599]">Входящий трафик ↓</div>
                  <div className="mt-1.5 text-xl font-medium text-emerald-300">
                    {formatBytes(agg.bytesIn)}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                  <div className="text-[11px] text-[#7e8599]">Исходящий трафик ↑</div>
                  <div className="mt-1.5 text-xl font-medium text-indigo-300">
                    {formatBytes(agg.bytesOut)}
                  </div>
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                <div className="border-b border-white/[0.06] px-5 py-3.5 text-sm font-medium text-white">
                  L4 трафик по нодам
                </div>
                <div className="divide-y divide-white/[0.05] text-xs tabular-nums">
                  {scopedNodes.map((n) => {
                    const s = n.last_metrics?.raddy?.stream;
                    const flag = regionFlag(n.region);
                    return (
                      <div
                        key={n.id}
                        onClick={() => onOpenNode(n.id)}
                        className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-white/[0.025]"
                      >
                        <div className="flex items-center gap-2.5">
                          <StatusDot status={n.status} />
                          <span className="font-medium text-[#f3f4f6]">
                            {flag ? `${flag} ` : ''}
                            {n.name}
                          </span>
                        </div>
                        <div className="flex items-center gap-6 text-[#c8cdd8]">
                          <span>{s?.connections ?? 0} соед.</span>
                          <span>
                            <span className="text-emerald-400">↓</span> {formatBytes(s?.bytes_in ?? 0)}
                          </span>
                          <span>
                            <span className="text-indigo-400">↑</span> {formatBytes(s?.bytes_out ?? 0)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Row({
  label,
  value,
  good = false,
  warn = false,
}: {
  label: string;
  value: string;
  good?: boolean;
  warn?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <span className="text-[#7e8599]">{label}</span>
      <span
        className={
          warn ? 'font-medium text-amber-300' : good ? 'text-emerald-400' : 'text-[#eceef2]'
        }
      >
        {value}
      </span>
    </div>
  );
}
