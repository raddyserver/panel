import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FileCode2,
  FolderKey,
  Network,
  RefreshCw,
  Server,
  ShieldAlert,
  Waves,
} from 'lucide-react';
import {
  formatBytes,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import { MetricCard, formatRelativeTime } from '../components/ui';

export function HomePage({
  data,
  nodes,
  templates,
  files,
}: {
  data: DashboardData;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
}) {
  const { fleet } = data;

  const totalReloadsOk = nodes.reduce(
    (acc, n) => acc + (n.last_metrics?.raddy?.reloads?.ok ?? 0),
    0,
  );
  const totalOpenFds = nodes.reduce((acc, n) => acc + (n.last_metrics?.raddy?.open_fds ?? 0), 0);
  const totalPoolConns = nodes.reduce(
    (acc, n) => acc + (n.last_metrics?.raddy?.pool?.active_conns ?? 0),
    0,
  );
  const totalUpstreamErrors = nodes.reduce(
    (acc, n) => acc + (n.last_metrics?.raddy?.upstream_errors_total ?? 0),
    0,
  );

  return (
    <div className="space-y-6">
      {data.expiring_certs.length > 0 && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.08] px-4 py-3 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">TLS certificates expiring within 14 days</div>
            <div className="mt-0.5 text-amber-200/80">
              {data.expiring_certs
                .map((c) => `${c.node_name} (${c.host}: ${(c.remaining_secs / 86400).toFixed(1)}d)`)
                .join(' · ')}
            </div>
          </div>
        </div>
      )}

      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Overview</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            icon={<Server className="h-4 w-4" />}
            label="Nodes online"
            value={`${fleet.online} / ${fleet.total}`}
            hint={fleet.offline > 0 ? `${fleet.offline} offline` : 'All nodes reachable'}
            tone={fleet.offline > 0 ? 'rose' : 'teal'}
          />
          <MetricCard
            icon={<CheckCircle2 className="h-4 w-4" />}
            label="Config sync"
            value={fleet.drifted === 0 ? 'Synced' : `${fleet.drifted} drifted`}
            hint={`${templates.length} profile(s) · ${files.length} file(s)`}
            tone={fleet.drifted > 0 ? 'amber' : 'teal'}
          />
          <MetricCard
            icon={<FileCode2 className="h-4 w-4" />}
            label="Config profiles"
            value={String(templates.length)}
            hint="Raddyfile & JSON templates"
            tone="sky"
          />
          <MetricCard
            icon={<FolderKey className="h-4 w-4" />}
            label="Managed files"
            value={String(files.length)}
            hint="CIDR · WAF · TLS · Snippets"
            tone="violet"
          />
        </div>
      </section>

      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
          Bandwidth & Proxy
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            icon={<ArrowDown className="h-4 w-4" />}
            label="Stream ingress"
            value={formatBytes(fleet.stream_bytes_in)}
            hint="Total L4 bytes received"
            tone="teal"
          />
          <MetricCard
            icon={<ArrowUp className="h-4 w-4" />}
            label="Stream egress"
            value={formatBytes(fleet.stream_bytes_out)}
            hint="Total L4 bytes sent"
            tone="blue"
          />
          <MetricCard
            icon={<Network className="h-4 w-4" />}
            label="Active connections"
            value={String(fleet.active_connections)}
            hint="HTTP · HTTPS · WS · L4"
            tone="sky"
          />
          <MetricCard
            icon={<Waves className="h-4 w-4" />}
            label="Upstream pool"
            value={`${fleet.pool_active_streams} streams`}
            hint={`${totalPoolConns} conns · ${fleet.pool_waiters} queued`}
            tone={fleet.pool_waiters > 0 ? 'amber' : 'violet'}
          />
        </div>
      </section>

      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Runtime</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <MetricCard
            icon={<Activity className="h-4 w-4" />}
            label="Open file descriptors"
            value={String(totalOpenFds)}
            hint="Across all Raddy instances"
            tone="sky"
          />
          <MetricCard
            icon={<RefreshCw className="h-4 w-4" />}
            label="SIGUSR1 reloads"
            value={String(totalReloadsOk)}
            hint="Zero-downtime reloads"
            tone="teal"
          />
          <MetricCard
            icon={<ShieldAlert className="h-4 w-4" />}
            label="Upstream errors"
            value={String(totalUpstreamErrors)}
            hint="Dial & proxy errors"
            tone={totalUpstreamErrors > 0 ? 'amber' : 'teal'}
          />
        </div>
      </section>

      {data.recent_audit.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Recent activity
          </h2>
          <div className="divide-y divide-white/[0.05] rounded-xl border border-white/[0.07] bg-[#181c23]">
            {data.recent_audit.slice(0, 6).map((a) => (
              <div
                key={a.id}
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="rounded border border-teal-500/25 bg-teal-500/10 px-2 py-0.5 font-mono text-[11px] text-teal-300">
                    {a.action}
                  </span>
                  <span className="truncate font-mono text-zinc-400">
                    {a.target_type}:{a.target_id.slice(0, 8)}
                  </span>
                  <span className="text-zinc-500">by {a.actor}</span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                  {formatRelativeTime(a.created_at)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
