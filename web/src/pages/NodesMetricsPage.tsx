import { formatBytes, type NodeRow } from '../api';
import {
  EmptyState,
  PageHeader,
  ProgressBar,
  StatusBadge,
  formatRelativeTime,
  formatUptime,
} from '../components/ui';

export function NodesMetricsPage({
  nodes,
  onOpenNode,
}: {
  nodes: NodeRow[];
  onOpenNode: (nodeId: string) => void;
}) {
  return (
    <div className="animate-page-enter space-y-4">
      <PageHeader title="Metrics" description="Host resources and Raddy runtime telemetry" />

      {nodes.length === 0 ? (
        <EmptyState
          title="No metrics available"
          description="Add a node in the Nodes tab to collect telemetry."
        />
      ) : (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          {nodes.map((node) => {
            const h = node.last_metrics?.host;
            const r = node.last_metrics?.raddy;
            const cpu = h?.cpu_usage_percent ?? 0;
            const memUsed = h?.memory_used_bytes ?? 0;
            const memTotal = h?.memory_total_bytes ?? 0;
            const memPct = memTotal > 0 ? Math.round((memUsed / memTotal) * 100) : 0;

            return (
              <div
                key={node.id}
                onClick={() => onOpenNode(node.id)}
                className="cursor-pointer space-y-3.5 rounded-lg border border-[#222630] bg-[#15181f] p-4 transition-colors duration-150 hover:border-[#323846] hover:bg-[#191d26]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-medium text-zinc-100">{node.name}</h3>
                      <StatusBadge status={node.status} />
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-zinc-500">
                      {node.host}:{node.agent_port} · {node.raddy_version ?? '—'} ·{' '}
                      {formatRelativeTime(node.last_seen_at)}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-500">
                    up {formatUptime(h?.host_uptime_secs)}
                  </span>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-xs tabular-nums">
                      <span className="text-zinc-500">CPU</span>
                      <span className="text-zinc-200">
                        {h?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'}
                        {h?.load_avg_1m != null && ` (${h.load_avg_1m.toFixed(2)})`}
                      </span>
                    </div>
                    <ProgressBar value={cpu} />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-xs tabular-nums">
                      <span className="text-zinc-500">RAM</span>
                      <span className="text-zinc-200">
                        {memTotal > 0
                          ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)} (${memPct}%)`
                          : '—'}
                      </span>
                    </div>
                    <ProgressBar value={memPct} />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 border-t border-[#222630] pt-3 font-mono text-xs tabular-nums sm:grid-cols-4">
                  <div>
                    <div className="text-[10px] text-zinc-500">HTTP / HTTPS</div>
                    <div className="mt-0.5 text-zinc-200">
                      {r?.active_connections?.http ?? 0} / {r?.active_connections?.https ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">Pool streams</div>
                    <div className="mt-0.5 text-zinc-200">
                      {r?.pool?.active_streams ?? 0} ({r?.pool?.active_conns ?? 0})
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">Waiters / Err</div>
                    <div className="mt-0.5 text-zinc-200">
                      {r?.pool?.waiters ?? 0} / {r?.pool?.acquire_errors ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">FDs / Reloads</div>
                    <div className="mt-0.5 text-zinc-200">
                      {r?.open_fds ?? '—'} · {r?.reloads?.ok ?? 0}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
