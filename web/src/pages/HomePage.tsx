import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Plus } from 'lucide-react';
import {
  api,
  formatSpeed,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import type { NavRoute } from '../components/TopNav';
import {
  AnimatedNumber,
  AreaChart,
  MetricTile,
  PageHeader,
  StatusDot,
  btnPrimaryCls,
  regionFlag,
} from '../components/ui';
import { useI18n } from '../i18n';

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
  const { t } = useI18n();
  const { fleet } = data;
  const [seriesPrimary, setSeriesPrimary] = useState<number[]>([]);
  const [seriesSecondary, setSeriesSecondary] = useState<number[]>([]);
  const hydratedSigRef = useRef('');
  const lastLiveStampRef = useRef('');

  const nodeIdsSig = nodes
    .slice(0, 6)
    .map((n) => n.id)
    .join(',');

  useEffect(() => {
    let cancelled = false;
    const sampleNodes = nodes.slice(0, 6);
    if (sampleNodes.length === 0) {
      setSeriesPrimary([]);
      setSeriesSecondary([]);
      hydratedSigRef.current = '';
      return;
    }
    if (hydratedSigRef.current === nodeIdsSig) return;
    hydratedSigRef.current = nodeIdsSig;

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
          const idx = Math.min(
            pts.length - 1,
            Math.floor((b / (bucketCount - 1)) * (pts.length - 1)),
          );
          const p = pts[idx]?.payload;
          cpuBuckets[b] += p?.host?.cpu_usage_percent ?? 0;
          streamBuckets[b] +=
            (p?.raddy?.pool?.active_streams ?? 0) +
            (p?.raddy?.active_connections?.http ?? 0) +
            (p?.raddy?.active_connections?.https ?? 0) +
            (p?.raddy?.active_connections?.stream ?? 0);
          counts[b] += 1;
        }
      }

      const avgCpu = cpuBuckets.map((v, i) =>
        counts[i] > 0 ? Math.round((v / counts[i]) * 10) / 10 : 0,
      );
      setSeriesPrimary(streamBuckets.some((v) => v > 0) ? streamBuckets : avgCpu);
      setSeriesSecondary(avgCpu);
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeIdsSig]);

  // Append live 2-second readings to the cluster chart smoothly
  const liveStamp = nodes.map((n) => n.last_seen_at ?? '').join('|');
  useEffect(() => {
    if (!liveStamp || liveStamp === lastLiveStampRef.current || nodes.length === 0) return;
    lastLiveStampRef.current = liveStamp;
    const onlineNodes = nodes.filter((n) => n.status === 'online');
    if (onlineNodes.length === 0) return;

    const avgCpu =
      Math.round(
        (onlineNodes.reduce((sum, n) => sum + (n.last_metrics?.host?.cpu_usage_percent ?? 0), 0) /
          onlineNodes.length) *
          10,
      ) / 10;
    const totalStreams = fleet.pool_active_streams || fleet.active_connections;

    setSeriesSecondary((prev) => (prev.length >= 2 ? [...prev.slice(-15), avgCpu] : [avgCpu, avgCpu]));
    setSeriesPrimary((prev) => {
      const pt = totalStreams > 0 ? totalStreams : avgCpu;
      return prev.length >= 2 ? [...prev.slice(-15), pt] : [pt, pt];
    });
  }, [liveStamp, nodes, fleet.pool_active_streams, fleet.active_connections]);

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title={t('home.title')}
        actions={
          <button type="button" onClick={onAddNode} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            {t('home.addNode')}
          </button>
        }
      />

      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <MetricTile
          label={t('home.nodesOnline')}
          value={`${fleet.online} / ${fleet.total}`}
          hint={
            fleet.offline > 0
              ? t('home.offlineCount', { count: fleet.offline })
              : fleet.total > 0
                ? t('home.allOnline')
                : t('home.noNodes')
          }
          tone={fleet.offline > 0 ? 'warn' : 'default'}
          onClick={() => onNavigate('nodes')}
        />
        <MetricTile
          label={t('home.streams')}
          value={<AnimatedNumber value={fleet.pool_active_streams || fleet.active_connections} />}
          hint={t('home.connectionsCount', { count: fleet.active_connections })}
          onClick={() => onNavigate('nodes')}
        />
        <MetricTile
          label={t('home.traffic')}
          value={
            <AnimatedNumber
              value={(fleet.stream_bps_in ?? 0) + (fleet.stream_bps_out ?? 0)}
              format={formatSpeed}
            />
          }
          hint={
            <>
              ↓ <AnimatedNumber value={fleet.stream_bps_in ?? 0} format={formatSpeed} /> · ↑{' '}
              <AnimatedNumber value={fleet.stream_bps_out ?? 0} format={formatSpeed} />
            </>
          }
          onClick={() => onNavigate('nodes')}
        />
        <MetricTile
          label={t('home.config')}
          value={t('home.profilesShort', { count: templates.length })}
          hint={t('home.filesCount', { count: files.length })}
          onClick={() => onNavigate('profiles')}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 lg:col-span-2">
          <div className="mb-3">
            <h2 className="text-sm font-medium text-white">{t('home.clusterLoad')}</h2>
            <p className="mt-0.5 text-[11px] text-[#7e8599]">{t('home.clusterLoadSub')}</p>
          </div>
          <AreaChart
            primary={seriesPrimary.length >= 2 ? seriesPrimary : [0, 0]}
            secondary={seriesSecondary.length >= 2 ? seriesSecondary : undefined}
            height={160}
          />
        </div>

        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
          <div className="flex items-center justify-between border-b border-white/[0.05] px-5 py-3.5">
            <h2 className="text-sm font-medium text-white">{t('home.nodesTitle')}</h2>
            <button
              type="button"
              onClick={() => onNavigate('nodes')}
              className="inline-flex items-center gap-1 text-xs text-[#838a9c] transition-colors hover:text-white"
            >
              {t('common.all')}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="divide-y divide-white/[0.05]">
            {nodes.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-[#6f7688]">
                {t('home.noNodesEmpty')}
              </div>
            ) : (
              nodes.slice(0, 6).map((n) => {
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
                    <div className="flex shrink-0 items-center gap-3 text-[#8b93a7] tabular-nums">
                      <span>
                        {h?.cpu_usage_percent != null ? (
                          <AnimatedNumber
                            value={Math.round(h.cpu_usage_percent)}
                            format={(v) => `${Math.round(v)}%`}
                          />
                        ) : (
                          '—'
                        )}
                      </span>
                      <span className="text-[#5c6378]">·</span>
                      <span>
                        {memPct != null ? (
                          <AnimatedNumber value={memPct} format={(v) => `${Math.round(v)}%`} />
                        ) : (
                          '—'
                        )}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
