import { ArrowRight } from 'lucide-react';
import {
  formatBytes,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import type { NavRoute } from '../components/TopNav';
import { MetricTile, StatusDot, formatRelativeTime } from '../components/ui';

export function HomePage({
  data,
  nodes,
  templates,
  files,
  onNavigate,
  onOpenNode,
}: {
  data: DashboardData;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onNavigate: (route: NavRoute) => void;
  onOpenNode: (nodeId: string) => void;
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
    <div className="animate-page-enter space-y-6">
      {data.expiring_certs.length > 0 && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
          TLS certificates expiring within 14 days:{' '}
          {data.expiring_certs
            .map((c) => `${c.node_name} (${c.host}: ${(c.remaining_secs / 86400).toFixed(1)}d)`)
            .join(', ')}
        </div>
      )}

      <section className="space-y-2.5">
        <h2 className="text-xs font-medium text-zinc-500">Cluster</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile
            label="Nodes online"
            value={`${fleet.online} / ${fleet.total}`}
            hint={fleet.offline > 0 ? `${fleet.offline} offline` : 'All reachable'}
            onClick={() => onNavigate('nodes')}
          />
          <MetricTile
            label="Config sync"
            value={fleet.drifted === 0 ? 'Synced' : `${fleet.drifted} drifted`}
            hint={`${templates.length} profiles · ${files.length} files`}
            onClick={() => onNavigate('profiles')}
          />
          <MetricTile
            label="Active connections"
            value={String(fleet.active_connections)}
            hint="HTTP / HTTPS / WS / L4"
            onClick={() => onNavigate('nodes-metrics')}
          />
          <MetricTile
            label="Upstream pool"
            value={`${fleet.pool_active_streams} streams`}
            hint={`${totalPoolConns} conns · ${fleet.pool_waiters} queued`}
            onClick={() => onNavigate('nodes-metrics')}
          />
        </div>
      </section>

      <section className="space-y-2.5">
        <h2 className="text-xs font-medium text-zinc-500">Traffic & Runtime</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile label="L4 ingress" value={formatBytes(fleet.stream_bytes_in)} />
          <MetricTile label="L4 egress" value={formatBytes(fleet.stream_bytes_out)} />
          <MetricTile
            label="Open FDs"
            value={String(totalOpenFds)}
            hint={`${totalReloadsOk} SIGUSR1 reloads`}
          />
          <MetricTile label="Upstream errors" value={String(totalUpstreamErrors)} />
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Compact Nodes Summary */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium text-zinc-500">Nodes</h2>
            <button
              type="button"
              onClick={() => onNavigate('nodes')}
              className="inline-flex items-center gap-1 text-xs text-zinc-400 transition-colors hover:text-zinc-100"
            >
              Manage
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="divide-y divide-[#1f232c] rounded-lg border border-[#222630] bg-[#15181f]">
            {nodes.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-zinc-500">No nodes yet.</div>
            ) : (
              nodes.slice(0, 6).map((n) => {
                const h = n.last_metrics?.host;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => onOpenNode(n.id)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs transition-colors hover:bg-[#1a1e27]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <StatusDot status={n.status} />
                      <span className="truncate font-medium text-zinc-100">{n.name}</span>
                      <span className="truncate font-mono text-[11px] text-zinc-500">
                        {n.host}:{n.agent_port}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-zinc-400 tabular-nums">
                      {h?.cpu_usage_percent != null ? `${h.cpu_usage_percent.toFixed(0)}% CPU` : '—'}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Recent Activity */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium text-zinc-500">Recent activity</h2>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="inline-flex items-center gap-1 text-xs text-zinc-400 transition-colors hover:text-zinc-100"
            >
              View all
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="divide-y divide-[#1f232c] rounded-lg border border-[#222630] bg-[#15181f]">
            {data.recent_audit.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-zinc-500">No recent events.</div>
            ) : (
              data.recent_audit.slice(0, 6).map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-mono text-zinc-200">{a.action}</span>
                    <span className="truncate font-mono text-zinc-500">
                      {a.target_type}:{a.target_id.slice(0, 8)}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                    {formatRelativeTime(a.created_at)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
