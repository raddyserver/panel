import { BarChart3, Cpu, HardDrive, Network, Waves } from 'lucide-react';
import { formatBytes, type NodeRow } from '../api';
import {
  EmptyState,
  PageHeader,
  ProgressBar,
  StatusBadge,
  formatRelativeTime,
  formatUptime,
} from '../components/ui';

export function NodesMetricsPage({ nodes }: { nodes: NodeRow[] }) {
  return (
    <div className="space-y-4">
      <PageHeader
        icon={<BarChart3 className="h-4 w-4" />}
        title="Nodes Metrics"
        description="Live host resources and Raddy proxy telemetry across all nodes"
      />

      {nodes.length === 0 ? (
        <EmptyState
          icon={<BarChart3 className="h-5 w-5" />}
          title="No metrics available"
          description="Add a node in Nodes → Management to start collecting real-time telemetry."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {nodes.map((node) => {
            const h = node.last_metrics?.host;
            const r = node.last_metrics?.raddy;
            const cpu = h?.cpu_usage_percent ?? 0;
            const memUsed = h?.memory_used_bytes ?? 0;
            const memTotal = h?.memory_total_bytes ?? 0;
            const memPct = memTotal > 0 ? (memUsed / memTotal) * 100 : 0;

            return (
              <div
                key={node.id}
                className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#121824] p-5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{node.name}</h3>
                      <StatusBadge status={node.status} />
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                      {node.host}:{node.agent_port} · {node.raddy_version ?? '—'} · updated{' '}
                      {formatRelativeTime(node.last_seen_at)}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">
                    up {formatUptime(h?.host_uptime_secs)}
                  </span>
                </div>

                {/* Host CPU / RAM */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 rounded-xl bg-[#0c1018] p-3 ring-1 ring-inset ring-white/[0.05]">
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 text-slate-400">
                        <Cpu className="h-3.5 w-3.5 text-sky-400" /> CPU
                      </span>
                      <span className="font-mono font-semibold text-slate-100 tabular-nums">
                        {h?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'}
                      </span>
                    </div>
                    <ProgressBar value={cpu} tone="auto" />
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Load 1m: {h?.load_avg_1m != null ? h.load_avg_1m.toFixed(2) : '—'}
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded-xl bg-[#0c1018] p-3 ring-1 ring-inset ring-white/[0.05]">
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 text-slate-400">
                        <HardDrive className="h-3.5 w-3.5 text-sky-400" /> RAM
                      </span>
                      <span className="font-mono font-semibold text-slate-100 tabular-nums">
                        {memTotal > 0 ? `${memPct.toFixed(0)}%` : '—'}
                      </span>
                    </div>
                    <ProgressBar value={memPct} tone="auto" />
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      {memTotal > 0 ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : '—'}
                    </div>
                  </div>
                </div>

                {/* Raddy Proxy Stats */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <StatCell
                    icon={<Network className="h-3 w-3 text-sky-400" />}
                    label="HTTP / HTTPS"
                    value={`${r?.active_connections?.http ?? 0} / ${r?.active_connections?.https ?? 0}`}
                  />
                  <StatCell
                    icon={<Waves className="h-3 w-3 text-emerald-400" />}
                    label="Pool Streams"
                    value={`${r?.pool?.active_streams ?? 0} (${r?.pool?.active_conns ?? 0})`}
                  />
                  <StatCell
                    label="Waiters / Err"
                    value={`${r?.pool?.waiters ?? 0} / ${r?.pool?.acquire_errors ?? 0}`}
                  />
                  <StatCell
                    label="FDs / Reloads"
                    value={`${r?.open_fds ?? '—'} · ${r?.reloads?.ok ?? 0}`}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StatCell({
  icon,
  label,
  value,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl bg-[#0c1018] px-3 py-2.5 ring-1 ring-inset ring-white/[0.05]">
      <div className="flex items-center gap-1 text-[10px] text-slate-500">
        {icon}
        {label}
      </div>
      <div className="mt-1 font-mono text-xs font-semibold text-slate-200 tabular-nums">
        {value}
      </div>
    </div>
  );
}
