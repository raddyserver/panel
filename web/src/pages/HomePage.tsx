import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, BarChart3, Plus, RefreshCw } from 'lucide-react';
import {
  api,
  formatSpeed,
  runWithConcurrency,
  type CertificateRow,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import type { NavRoute } from '../components/TopNav';
import {
  AnimatedNumber,
  CpuRamBars,
  PageHeader,
  StatusDot,
  btnGhostCls,
  btnPrimaryCls,
  regionFlag,
  useLiquidPill,
  useOscilloscopeSeries,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n, type TranslationKey } from '../i18n';

type OverviewMetric = 'throughput' | 'streams';

interface SeriesBucket {
  ts: number;
  bpsIn: number;
  bpsOut: number;
  streams: number;
}

function formatAxisTime(
  ts: number,
  isLast: boolean,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  if (isLast) return t('home.axisNow');
  const minsAgo = Math.round((Date.now() - ts) / 60000);
  if (minsAgo >= 1) return t('home.axisMinAgo', { n: minsAgo });
  const secsAgo = Math.max(1, Math.round((Date.now() - ts) / 1000));
  return t('home.axisSecAgo', { n: secsAgo });
}

export function HomePage({
  data,
  nodes,
  templates,
  files,
  certificates,
  liveTick = 0,
  onNavigate,
  onOpenNode,
  onAddNode,
  onRefresh,
  onConfirm,
  notify,
}: {
  data: DashboardData;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  certificates: CertificateRow[];
  liveTick?: number;
  onNavigate: (route: NavRoute) => void;
  onOpenNode: (nodeId: string) => void;
  onAddNode: () => void;
  onRefresh?: () => Promise<void>;
  onConfirm?: (opts: ConfirmOptions) => void;
  notify?: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t } = useI18n();
  const { fleet } = data;
  const [metric, setMetric] = useState<OverviewMetric>('throughput');
  const [buckets, setBuckets] = useState<SeriesBucket[]>([]);
  const [syncingDrifted, setSyncingDrifted] = useState(false);
  const hydratedSigRef = useRef('');
  const lastLiveStampRef = useRef('');

  const bpsIn = (fleet.stream_bps_in ?? 0) + (fleet.http_bps_in ?? 0);
  const bpsOut = (fleet.stream_bps_out ?? 0) + (fleet.http_bps_out ?? 0);
  const totalBps = bpsIn + bpsOut;
  const activeStreams = fleet.pool_active_streams || fleet.active_connections;

  const nodeIdsSig = nodes.map((n) => n.id).join(',');

  // Hydrate initial 1-hour history once per node set with bounded concurrency & AbortController
  useEffect(() => {
    if (nodes.length === 0) {
      setBuckets([]);
      hydratedSigRef.current = '';
      return;
    }
    if (hydratedSigRef.current === nodeIdsSig) return;

    const controller = new AbortController();
    const targetNodes = nodes.filter((n) => n.enabled && Boolean(n.last_seen_at));
    if (targetNodes.length === 0) {
      hydratedSigRef.current = nodeIdsSig;
      return;
    }

    void runWithConcurrency(
      targetNodes,
      4,
      (n) => api.nodeMetrics(n.id, 60, controller.signal),
      controller.signal,
    ).then((results) => {
      if (controller.signal.aborted) return;
      hydratedSigRef.current = nodeIdsSig;
      const bucketCount = 20;
      const acc: SeriesBucket[] = Array.from({ length: bucketCount }, (_, i) => ({
        ts: Date.now() - (bucketCount - 1 - i) * 60_000,
        bpsIn: 0,
        bpsOut: 0,
        streams: 0,
      }));
      const tsCounts = new Array<number>(bucketCount).fill(0);
      const tsSums = new Array<number>(bucketCount).fill(0);

      for (const r of results) {
        if (r.status !== 'fulfilled' || r.value.length === 0) continue;
        const pts = r.value;
        for (let b = 0; b < bucketCount; b++) {
          const idx = Math.min(
            pts.length - 1,
            Math.floor((b / (bucketCount - 1)) * (pts.length - 1)),
          );
          const pt = pts[idx];
          const p = pt?.payload;
          const st = p?.raddy?.stream;
          const rt = (p as { rates?: { http_rx_bps?: number; http_tx_bps?: number } } | undefined)
            ?.rates;

          let ptIn = (st?.bytes_in_per_sec ?? 0) + (rt?.http_rx_bps ?? 0);
          let ptOut = (st?.bytes_out_per_sec ?? 0) + (rt?.http_tx_bps ?? 0);
          // Fallback delta calculation for older history rows without stored bytes_*_per_sec
          if (ptIn === 0 && ptOut === 0 && idx > 0 && st) {
            const prevPt = pts[idx - 1];
            const prevSt = prevPt?.payload?.raddy?.stream;
            const dt = (new Date(pt.recorded_at).getTime() - new Date(prevPt.recorded_at).getTime()) / 1000;
            if (prevSt && dt >= 0.5 && dt <= 600) {
              if (st.bytes_in >= prevSt.bytes_in) ptIn = Math.round((st.bytes_in - prevSt.bytes_in) / dt);
              if (st.bytes_out >= prevSt.bytes_out) ptOut = Math.round((st.bytes_out - prevSt.bytes_out) / dt);
            }
          }

          acc[b].bpsIn += ptIn;
          acc[b].bpsOut += ptOut;
          acc[b].streams +=
            (p?.raddy?.pool?.active_streams ?? 0) ||
            (p?.raddy?.active_connections?.http ?? 0) +
              (p?.raddy?.active_connections?.https ?? 0) +
              (p?.raddy?.active_connections?.stream ?? 0) +
              (p?.raddy?.active_connections?.websocket ?? 0);

          const tms = pt?.recorded_at ? new Date(pt.recorded_at).getTime() : NaN;
          if (Number.isFinite(tms)) {
            tsSums[b] += tms;
            tsCounts[b] += 1;
          }
        }
      }

      for (let b = 0; b < bucketCount; b++) {
        if (tsCounts[b] > 0) acc[b].ts = Math.round(tsSums[b] / tsCounts[b]);
      }
      setBuckets(acc);
    });

    return () => {
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeIdsSig]);

  // Append fresh live cluster readings smoothly with fixed-length ring buffer
  const liveStamp = nodes.map((n) => n.last_seen_at ?? '').join('|');
  useEffect(() => {
    if (!liveStamp || liveStamp === lastLiveStampRef.current || nodes.length === 0) return;
    lastLiveStampRef.current = liveStamp;
    const now = Date.now();
    const nextPt: SeriesBucket = {
      ts: now,
      bpsIn,
      bpsOut,
      streams: activeStreams,
    };
    setBuckets((prev) => {
      if (prev.length >= 20) return [...prev.slice(-19), nextPt];
      const seed = prev[0] ?? nextPt;
      const missing = 19 - prev.length;
      const pad = Array.from({ length: Math.max(0, missing) }, (_, i) => ({
        ...seed,
        ts: now - (missing - i + prev.length) * 5000,
      }));
      return [...pad, ...prev, nextPt];
    });
  }, [liveStamp, nodes.length, bpsIn, bpsOut, activeStreams]);

  const peakStreams = useMemo(() => {
    let peak = activeStreams;
    for (const b of buckets) {
      if (b.streams > peak) peak = b.streams;
    }
    return peak;
  }, [buckets, activeStreams]);

  const handleSyncDrifted = () => {
    if (fleet.drifted <= 0) return;
    const runSync = async () => {
      setSyncingDrifted(true);
      try {
        const res = await api.syncDriftedNodes();
        notify?.(
          res.ok ? 'ok' : 'err',
          t('nodes.syncDriftedDone', { synced: res.synced, total: res.total }),
        );
        await onRefresh?.();
      } catch (e) {
        notify?.('err', (e as Error).message);
      } finally {
        setSyncingDrifted(false);
      }
    };
    if (onConfirm) {
      onConfirm({
        title: t('nodes.syncDriftedConfirmTitle', { count: fleet.drifted }),
        description: t('nodes.syncDriftedConfirmDesc'),
        confirmLabel: t('nodes.syncDrifted', { count: fleet.drifted }),
        onConfirm: runSync,
      });
    } else {
      void runSync();
    }
  };

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title={t('home.title')}
        actions={
          <>
            {fleet.drifted > 0 && (
              <button
                type="button"
                disabled={syncingDrifted}
                onClick={handleSyncDrifted}
                className={`${btnGhostCls} border-amber-400/25 bg-amber-500/10 text-amber-200 hover:bg-amber-500/18`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncingDrifted ? 'animate-spin' : ''}`} />
                {t('nodes.syncDrifted', { count: fleet.drifted })}
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('stats')}
              className={btnGhostCls}
            >
              <BarChart3 className="h-3.5 w-3.5 text-indigo-300" />
              {t('home.viewFullStats')}
            </button>
            <button type="button" onClick={onAddNode} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              {t('home.addNode')}
            </button>
          </>
        }
      />

      {/* Unified 3-Column Mist Glass Telemetry Strip */}
      <div className="grid grid-cols-1 divide-y divide-white/[0.06] overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21] tabular-nums sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <button
          type="button"
          onClick={() => onNavigate('nodes')}
          className="px-5 py-4.5 text-left transition-colors hover:bg-white/[0.02]"
        >
          <div className="text-[11.5px] font-medium text-[#7e8599]">{t('home.nodesOnline')}</div>
          <div className="mt-2 flex items-center gap-2.5 text-2xl font-medium tracking-tight text-[#f4f5f8]">
            <StatusDot
              status={
                fleet.online > 0
                  ? 'online'
                  : fleet.degraded > 0
                    ? 'degraded'
                    : fleet.offline > 0
                      ? 'offline'
                      : 'unknown'
              }
              glow={fleet.online > 0 || fleet.degraded > 0}
              pulseKey={liveTick}
            />
            <span>
              {fleet.online}{' '}
              <span className="text-lg font-normal text-[#5c6378]">/ {fleet.total}</span>
            </span>
          </div>
          <div
            className={`mt-1.5 text-[11.5px] ${
              fleet.offline > 0 || fleet.degraded > 0 ? 'text-amber-300/85' : 'text-[#7e8599]'
            }`}
          >
            {fleet.offline > 0 && fleet.degraded > 0
              ? t('home.offlineAndDegraded', {
                  offline: fleet.offline,
                  degraded: fleet.degraded,
                })
              : fleet.offline > 0
                ? t('home.offlineCount', { count: fleet.offline })
                : fleet.degraded > 0
                  ? t('home.degradedCount', { count: fleet.degraded })
                  : fleet.total > 0
                    ? t('home.allOnline')
                    : t('home.noNodes')}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('stats')}
          className="px-5 py-4.5 text-left transition-colors hover:bg-white/[0.02]"
        >
          <div className="text-[11.5px] font-medium text-[#7e8599]">{t('home.throughput')}</div>
          <div className="mt-2 text-2xl font-medium tracking-tight text-[#f4f5f8]">
            <AnimatedNumber value={totalBps} format={formatSpeed} />
          </div>
          <div className="mt-1.5 flex items-center gap-3 text-[11.5px] text-[#8b93a7]">
            <span>
              <span className="text-emerald-400">↓</span>{' '}
              <AnimatedNumber value={bpsIn} format={formatSpeed} />
            </span>
            <span>
              <span className="text-indigo-400">↑</span>{' '}
              <AnimatedNumber value={bpsOut} format={formatSpeed} />
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('nodes')}
          className="px-5 py-4.5 text-left transition-colors hover:bg-white/[0.02]"
        >
          <div className="text-[11.5px] font-medium text-[#7e8599]">{t('home.activeStreams')}</div>
          <div className="mt-2 text-2xl font-medium tracking-tight text-[#f4f5f8]">
            <AnimatedNumber value={activeStreams} />
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-[11.5px] text-[#7e8599]">
            <span>{t('home.peak', { count: peakStreams.toLocaleString() })}</span>
            {fleet.pool_waiters > 0 && (
              <>
                <span className="text-[#4b5263]">·</span>
                <span className="text-amber-300">
                  {t('home.waiting', { count: fleet.pool_waiters })}
                </span>
              </>
            )}
          </div>
        </button>
      </div>

      {/* Main 2/3 Chart + 1/3 Nodes Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.95fr_1fr]">
        {/* Full-Bleed Interactive Chart Card */}
        <div className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 pb-4">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium text-white">
                {metric === 'throughput' ? t('home.throughput') : t('home.activeStreams')}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[#7e8599] tabular-nums">
                {metric === 'throughput' ? (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" />
                      <span>{t('home.in')}</span>
                      <span className="text-[#4b5263]">·</span>
                      <AnimatedNumber
                        value={bpsIn}
                        format={formatSpeed}
                        className="font-medium text-[#e5e7eb]"
                      />
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-indigo-400" />
                      <span>{t('home.out')}</span>
                      <span className="text-[#4b5263]">·</span>
                      <AnimatedNumber
                        value={bpsOut}
                        format={formatSpeed}
                        className="font-medium text-[#e5e7eb]"
                      />
                    </span>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-indigo-400" />
                    <span>{t('home.live')}</span>
                    <span className="text-[#4b5263]">·</span>
                    <AnimatedNumber
                      value={activeStreams}
                      className="font-medium text-[#e5e7eb]"
                    />
                  </span>
                )}
              </div>
            </div>

            <ChartMetricSwitcher value={metric} onChange={setMetric} />
          </div>

          <OverviewChart buckets={buckets} metric={metric} />
        </div>

        {/* Enriched Nodes Card */}
        <div className="flex flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
          <div className="flex items-center justify-between border-b border-white/[0.05] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-medium text-white">{t('home.nodesTitle')}</h2>
              <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10.5px] text-[#7e8599] tabular-nums">
                {nodes.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('nodes')}
              className="inline-flex items-center gap-1 text-xs text-[#838a9c] transition-colors hover:text-white"
            >
              {t('common.all')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex-1 divide-y divide-white/[0.05]">
            {nodes.length === 0 ? (
              <div className="px-5 py-12 text-center text-xs text-[#6f7688]">
                {t('home.noNodesEmpty')}
              </div>
            ) : (
              nodes.slice(0, 6).map((n) => {
                const h = n.last_metrics?.host;
                const r = n.last_metrics?.raddy;
                const cpu = h?.cpu_usage_percent != null ? Math.round(h.cpu_usage_percent) : null;
                const memPct =
                  h?.memory_total_bytes && h.memory_total_bytes > 0
                    ? Math.round(((h.memory_used_bytes ?? 0) / h.memory_total_bytes) * 100)
                    : null;
                const conns =
                  (r?.active_connections?.http ?? 0) +
                  (r?.active_connections?.https ?? 0) +
                  (r?.active_connections?.stream ?? 0) +
                  (r?.active_connections?.websocket ?? 0);
                const nodeStreams = (r?.pool?.active_streams ?? 0) || conns;
                const rt = n.last_metrics?.rates;
                const nodeBpsIn =
                  n.status === 'online'
                    ? (r?.stream?.bytes_in_per_sec ?? 0) + (rt?.http_rx_bps ?? 0)
                    : 0;
                const nodeBpsOut =
                  n.status === 'online'
                    ? (r?.stream?.bytes_out_per_sec ?? 0) + (rt?.http_tx_bps ?? 0)
                    : 0;
                const flag = regionFlag(n.region);

                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onOpenNode(n.id)}
                    className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-white/[0.025]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[13px] font-medium text-[#f3f4f6]">
                        <StatusDot status={n.status} glow={n.status === 'online'} />
                        <span className="truncate">
                          {flag ? `${flag} ` : ''}
                          {n.name}
                        </span>
                        {n.drifted && (
                          <span className="shrink-0 rounded-md border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            {t('nodes.driftedBadge')}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[11px] text-[#7e8599] tabular-nums">
                        <span>
                          <AnimatedNumber value={nodeStreams} /> {t('nodes.summaryStreams')}
                        </span>
                        <span className="text-[#4b5263]">·</span>
                        <span className="whitespace-nowrap">
                          <span className="text-emerald-400/90">↓</span>
                          <AnimatedNumber value={nodeBpsIn} format={formatSpeed} />{' '}
                          <span className="text-indigo-400/90">↑</span>
                          <AnimatedNumber value={nodeBpsOut} format={formatSpeed} />
                        </span>
                      </div>
                    </div>

                    <CpuRamBars cpu={cpu} memPct={memPct} className="w-[96px]" />
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between border-t border-white/[0.05] px-5 py-3 text-[11px] text-[#697084] tabular-nums">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <button
                type="button"
                onClick={() => onNavigate('profiles')}
                className="transition-colors hover:text-[#c8cdd8]"
              >
                {t('home.profilesCount', { count: templates.length })}
              </button>
              <span className="text-[#3e4454]">·</span>
              <button
                type="button"
                onClick={() => onNavigate('files')}
                className="transition-colors hover:text-[#c8cdd8]"
              >
                {t('home.filesCount', { count: files.length })}
              </button>
              <span className="text-[#3e4454]">·</span>
              <button
                type="button"
                onClick={() => onNavigate('certs')}
                className={`transition-colors ${
                  certificates.some((c) => c.status === 'expired' || c.status === 'error')
                    ? 'text-rose-300/90 hover:text-rose-200'
                    : certificates.some((c) => c.status === 'expiring')
                      ? 'text-amber-300/90 hover:text-amber-200'
                      : 'hover:text-[#c8cdd8]'
                }`}
              >
                {t('home.certsCount', { count: certificates.length })}
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('profiles')}
              className="inline-flex items-center gap-1 text-indigo-300 transition-colors hover:text-indigo-200"
            >
              {t('home.manage')}
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ChartMetricSwitcher({
  value,
  onChange,
}: {
  value: OverviewMetric;
  onChange: (next: OverviewMetric) => void;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<OverviewMetric>(value);

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center gap-0.5 rounded-xl border border-white/[0.06] bg-[#10131a] p-0.5"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-lg bg-white/[0.1] opacity-0 will-change-transform"
      />
      {(
        [
          ['throughput', t('home.throughput')],
          ['streams', t('home.streams')],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          ref={registerItem(id)}
          type="button"
          onClick={() => onChange(id)}
          className={`relative z-10 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors duration-200 ${
            value === id ? 'text-white' : 'text-[#7e8599] hover:text-[#d8dce6]'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function computeOverviewScale(
  prev: { metric: OverviewMetric; max: number },
  metric: OverviewMetric,
  rawMax: number,
): { metric: OverviewMetric; max: number } {
  if (prev.metric !== metric) {
    return { metric, max: Math.max(rawMax * 1.18, 1) };
  }
  if (rawMax > prev.max * 0.96) {
    return { metric, max: Math.max(rawMax * 1.2, 1) };
  }
  if (rawMax < prev.max * 0.35) {
    return { metric, max: Math.max(rawMax * 1.28, 1) };
  }
  return prev;
}

function OverviewChart({
  buckets,
  metric,
}: {
  buckets: SeriesBucket[];
  metric: OverviewMetric;
}) {
  const { t } = useI18n();
  const idPrimary = useId();
  const idSecondary = useId();
  const clipId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hoverPrimaryDotRef = useRef<SVGCircleElement | null>(null);
  const hoverSecondaryDotRef = useRef<SVGCircleElement | null>(null);
  const hoverXRef = useRef<number | null>(null);
  const primarySamplerRef = useRef<((x: number) => number | null) | null>(null);
  const secondarySamplerRef = useRef<((x: number) => number | null) | null>(null);
  const [width, setWidth] = useState(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 120) setWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = 204;
  const padL = 2;
  const padR = 54;
  const padT = 12;
  const padB = 22;
  const plotW = Math.max(120, width - padL - padR);
  const plotH = height - padT - padB;
  const baseY = padT + plotH;

  const series: SeriesBucket[] =
    buckets.length >= 2
      ? buckets
      : [
          { ts: Date.now() - 60_000, bpsIn: 0, bpsOut: 0, streams: 0 },
          { ts: Date.now(), bpsIn: 0, bpsOut: 0, streams: 0 },
        ];

  const primaryVals =
    metric === 'throughput' ? series.map((b) => b.bpsOut) : series.map((b) => b.streams);
  const secondaryVals = metric === 'throughput' ? series.map((b) => b.bpsIn) : null;

  const rawMax = Math.max(...primaryVals, ...(secondaryVals ?? []), 1);

  // Hysteresis ceiling computed purely from state and committed in useLayoutEffect
  const [scale, setScale] = useState<{ metric: OverviewMetric; max: number }>(() => ({
    metric,
    max: Math.max(rawMax * 1.18, 1),
  }));
  const effectiveScale = computeOverviewScale(scale, metric, rawMax);
  useLayoutEffect(() => {
    if (effectiveScale.metric !== scale.metric || effectiveScale.max !== scale.max) {
      setScale(effectiveScale);
    }
  }, [effectiveScale.metric, effectiveScale.max, scale.metric, scale.max]);
  const maxVal = effectiveScale.max;

  const lastTs = series[series.length - 1]?.ts ?? 0;

  // Visible window corresponds to indices [1 .. series.length - 1] when scrolling (>= 3 pts)
  const visibleSeries = series.length >= 3 ? series.slice(1) : series;
  const visiblePrimaryVals =
    metric === 'throughput'
      ? visibleSeries.map((b) => b.bpsOut)
      : visibleSeries.map((b) => b.streams);
  const visibleSecondaryVals =
    metric === 'throughput' ? visibleSeries.map((b) => b.bpsIn) : null;

  const hovered = hoverIdx !== null && visibleSeries[hoverIdx] ? visibleSeries[hoverIdx] : null;
  const hoverX =
    hoverIdx !== null && visibleSeries.length > 1
      ? padL + (hoverIdx / (visibleSeries.length - 1)) * plotW
      : 0;
  const hoverPrimaryY =
    hoverIdx !== null && visiblePrimaryVals[hoverIdx] !== undefined
      ? padT + (1 - Math.min(1, visiblePrimaryVals[hoverIdx] / maxVal)) * plotH
      : baseY;
  const hoverSecondaryY =
    hoverIdx !== null && visibleSecondaryVals && visibleSecondaryVals[hoverIdx] !== undefined
      ? padT + (1 - Math.min(1, visibleSecondaryVals[hoverIdx] / maxVal)) * plotH
      : baseY;

  const syncPrimaryHoverDot = useCallback(() => {
    const hx = hoverXRef.current;
    if (hx === null || !hoverPrimaryDotRef.current) return;
    const y = primarySamplerRef.current?.(hx);
    if (y !== null && y !== undefined) {
      hoverPrimaryDotRef.current.setAttribute('cy', y.toFixed(1));
    }
  }, []);

  const syncSecondaryHoverDot = useCallback(() => {
    const hx = hoverXRef.current;
    if (hx === null || !hoverSecondaryDotRef.current) return;
    const y = secondarySamplerRef.current?.(hx);
    if (y !== null && y !== undefined) {
      hoverSecondaryDotRef.current.setAttribute('cy', y.toFixed(1));
    }
  }, []);

  const oscPrimary = useOscilloscopeSeries({
    values: primaryVals,
    padL,
    plotW,
    padT,
    plotH,
    baseY,
    maxVal,
    resetKey: metric,
    tickKey: lastTs,
    onFrame: syncPrimaryHoverDot,
  });

  const oscSecondary = useOscilloscopeSeries({
    values: secondaryVals ?? primaryVals.map(() => 0),
    padL,
    plotW,
    padT,
    plotH,
    baseY,
    maxVal,
    resetKey: metric,
    tickKey: lastTs,
    onFrame: syncSecondaryHoverDot,
  });

  useLayoutEffect(() => {
    primarySamplerRef.current = oscPrimary.sampleYAtX;
    secondarySamplerRef.current = oscSecondary.sampleYAtX;
    hoverXRef.current = hoverIdx !== null && hovered ? hoverX : null;
    syncPrimaryHoverDot();
    syncSecondaryHoverDot();
  }, [
    oscPrimary.sampleYAtX,
    oscSecondary.sampleYAtX,
    hoverIdx,
    hovered,
    hoverX,
    syncPrimaryHoverDot,
    syncSecondaryHoverDot,
  ]);

  const fmtTick = (v: number) =>
    metric === 'throughput' ? formatSpeed(v) : Math.round(v).toLocaleString();

  const xTickIndices = useMemo(() => {
    const last = visibleSeries.length - 1;
    if (last <= 1) return [0, last];
    return [0, Math.round(last / 3), Math.round((last * 2) / 3), last];
  }, [visibleSeries.length]);

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      {hovered && hoverIdx !== null && (
        <div
          style={{
            left: hoverX > width * 0.62 ? undefined : Math.max(8, hoverX + 14),
            right: hoverX > width * 0.62 ? Math.max(padR + 10, width - hoverX + 14) : undefined,
          }}
          className="pointer-events-none absolute top-2 z-10 min-w-[138px] rounded-xl border border-white/[0.1] bg-[#161a24]/95 px-3 py-2 text-[11px] shadow-2xl shadow-black/75 backdrop-blur-xl tabular-nums"
        >
          <div className="mb-1 text-[10.5px] text-[#7e8599]">
            {formatAxisTime(hovered.ts, hoverIdx === visibleSeries.length - 1, t)}
          </div>
          {metric === 'throughput' ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-[#cbd5e1]">
                  <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
                  {t('home.out')} ↑
                </span>
                <span className="font-medium text-white">{formatSpeed(hovered.bpsOut)}</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-[#cbd5e1]">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {t('home.in')} ↓
                </span>
                <span className="font-medium text-white">{formatSpeed(hovered.bpsIn)}</span>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-1.5 text-[#cbd5e1]">
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />
                {t('home.streams')}
              </span>
              <span className="font-medium text-white">{hovered.streams.toLocaleString()}</span>
            </div>
          )}
        </div>
      )}

      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block overflow-visible"
      >
        <defs>
          <linearGradient id={idPrimary} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#818CF8" stopOpacity="0.24" />
            <stop offset="100%" stopColor="#818CF8" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={idSecondary} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34D399" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#34D399" stopOpacity="0" />
          </linearGradient>
          <clipPath id={clipId}>
            <rect x={padL} y={0} width={plotW} height={baseY + 2} />
          </clipPath>
        </defs>

        {/* Grid lines + right Y-axis labels */}
        {[0, 0.5, 1].map((r) => {
          const y = padT + (1 - r) * plotH;
          return (
            <g key={r}>
              <line
                x1={padL}
                y1={y.toFixed(1)}
                x2={padL + plotW}
                y2={y.toFixed(1)}
                stroke="rgba(255,255,255,0.05)"
                strokeDasharray={r === 0 ? undefined : '3 4'}
              />
              <text
                x={width - 2}
                y={(y + 3.5).toFixed(1)}
                textAnchor="end"
                fill="#5c6378"
                fontSize="10"
                className="tabular-nums"
              >
                {fmtTick(maxVal * r)}
              </text>
            </g>
          );
        })}

        {/* Bottom time axis ticks */}
        {xTickIndices.map((idx, pos) => {
          const x = padL + (idx / Math.max(1, visibleSeries.length - 1)) * plotW;
          const anchor =
            pos === 0 ? 'start' : pos === xTickIndices.length - 1 ? 'end' : 'middle';
          return (
            <text
              key={`${idx}-${pos}`}
              x={x.toFixed(1)}
              y={height - 3}
              textAnchor={anchor}
              fill="#5c6378"
              fontSize="10"
              className="tabular-nums"
            >
              {formatAxisTime(visibleSeries[idx].ts, idx === visibleSeries.length - 1, t)}
            </text>
          );
        })}

        {/* Clipped oscilloscope ribbon */}
        <g clipPath={`url(#${clipId})`}>
          {metric === 'throughput' && (
            <g ref={oscSecondary.groupRef}>
              <path ref={oscSecondary.areaRef} fill={`url(#${idSecondary})`} />
              <path
                ref={oscSecondary.lineRef}
                fill="none"
                stroke="#34D399"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity="0.9"
              />
            </g>
          )}

          <g ref={oscPrimary.groupRef}>
            <path ref={oscPrimary.areaRef} fill={`url(#${idPrimary})`} />
            <path
              ref={oscPrimary.lineRef}
              fill="none"
              stroke="#818CF8"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        </g>

        {/* Oscilloscope right-edge pen dots (unclipped so circle stays crisp) */}
        {metric === 'throughput' && (
          <circle ref={oscSecondary.dotRef} r="2.6" fill="#34D399" />
        )}
        <circle ref={oscPrimary.dotHaloRef} r="5.5" fill="#818CF8" opacity="0.16" />
        <circle ref={oscPrimary.dotRef} r="2.8" fill="#A5B4FC" />

        {/* Interactive crosshair + hovered points */}
        {hoverIdx !== null && hovered && (
          <g className="pointer-events-none">
            <line
              x1={hoverX}
              y1={padT}
              x2={hoverX}
              y2={baseY}
              stroke="rgba(255,255,255,0.16)"
              strokeWidth="1"
            />
            {metric === 'throughput' && (
              <circle
                ref={hoverSecondaryDotRef}
                cx={hoverX}
                cy={hoverSecondaryY}
                r="4"
                fill="#34D399"
                stroke="#171a21"
                strokeWidth="2"
              />
            )}
            <circle
              ref={hoverPrimaryDotRef}
              cx={hoverX}
              cy={hoverPrimaryY}
              r="4"
              fill="#818CF8"
              stroke="#171a21"
              strokeWidth="2"
            />
          </g>
        )}

        {/* Pointer capture overlay */}
        <rect
          x={padL}
          y={padT}
          width={plotW}
          height={plotH}
          fill="transparent"
          className="cursor-crosshair"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
            const idx = Math.round((relX / Math.max(1, rect.width)) * (visibleSeries.length - 1));
            setHoverIdx(idx);
          }}
          onMouseLeave={() => setHoverIdx(null)}
        />
      </svg>
    </div>
  );
}
