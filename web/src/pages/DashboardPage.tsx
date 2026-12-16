import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Cpu,
  HardDrive,
  Network,
  Plus,
  Server,
  Waves,
} from 'lucide-react';
import { formatBytes, type DashboardData, type NodeRow, type TemplateRow } from '../api';
import { EmptyState, ProgressBar, StatusBadge, StatusDot, btnPrimaryCls } from '../components/ui';

export function DashboardPage({
  data,
  nodes,
  templates,
  onSelectNode,
  onOpenAddNode,
}: {
  data: DashboardData;
  nodes: NodeRow[];
  templates: TemplateRow[];
  onSelectNode: (id: string) => void;
  onOpenAddNode: () => void;
}) {
  const { fleet } = data;
  const tplById = new Map(templates.map((t) => [t.id, t.name]));

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={<Server className="h-4 w-4" />}
          label="Nodes Online"
          value={`${fleet.online} / ${fleet.total}`}
          hint={
            fleet.offline > 0
              ? `${fleet.offline} offline`
              : fleet.drifted > 0
                ? `${fleet.drifted} config drifted`
                : 'All nodes healthy'
          }
          tone={fleet.offline > 0 ? 'rose' : 'emerald'}
        />
        <StatCard
          icon={<Network className="h-4 w-4" />}
          label="Active Connections"
          value={String(fleet.active_connections)}
          hint="HTTP · HTTPS · WS · L4"
          tone="sky"
        />
        <StatCard
          icon={<Waves className="h-4 w-4" />}
          label="Upstream Streams"
          value={String(fleet.pool_active_streams)}
          hint={fleet.pool_waiters > 0 ? `${fleet.pool_waiters} queued` : 'No queued streams'}
          tone="sky"
        />
        <StatCard
          icon={<Activity className="h-4 w-4" />}
          label="Stream Traffic"
          value={formatBytes(fleet.stream_bytes_in + fleet.stream_bytes_out)}
          hint={`↓ ${formatBytes(fleet.stream_bytes_in)} · ↑ ${formatBytes(fleet.stream_bytes_out)}`}
          tone="sky"
        />
      </div>

      {/* Expiring certs banner (only if needed) */}
      {data.expiring_certs.length > 0 && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-4 py-3 text-xs text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div className="space-y-0.5">
            <div className="font-medium">TLS certificates expiring within 14 days</div>
            <div className="text-amber-200/80">
              {data.expiring_certs
                .map((c) => `${c.node_name} (${c.host}: ${(c.remaining_secs / 86400).toFixed(1)}d)`)
                .join(' · ')}
            </div>
          </div>
        </div>
      )}

      {/* Nodes Grid */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Nodes</h2>
          <button onClick={onOpenAddNode} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            Add Node
          </button>
        </div>

        {nodes.length === 0 ? (
          <EmptyState
            icon={<Server className="h-5 w-5" />}
            title="No nodes connected"
            description="Add your first Raddy server to issue an mTLS certificate and start managing configs."
            action={
              <button onClick={onOpenAddNode} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                Add Node
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {nodes.map((node) => (
              <NodeCard
                key={node.id}
                node={node}
                profileName={node.template_id ? tplById.get(node.template_id) : undefined}
                onClick={() => onSelectNode(node.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
  tone: 'sky' | 'emerald' | 'rose';
}) {
  const iconTone = {
    sky: 'bg-sky-500/10 text-sky-400',
    emerald: 'bg-emerald-500/10 text-emerald-400',
    rose: 'bg-rose-500/10 text-rose-400',
  }[tone];

  return (
    <div className="rounded-2xl border border-white/[0.06] bg-[#121824] p-4 transition hover:border-white/[0.11]">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-400">{label}</span>
        <div className={`flex h-7 w-7 items-center justify-center rounded-lg ${iconTone}`}>
          {icon}
        </div>
      </div>
      <div className="mt-2.5 text-2xl font-semibold tracking-tight text-slate-100 tabular-nums">
        {value}
      </div>
      <div className="mt-1 text-[11px] text-slate-500">{hint}</div>
    </div>
  );
}

export function NodeCard({
  node,
  profileName,
  onClick,
}: {
  node: NodeRow;
  profileName?: string;
  onClick: () => void;
}) {
  const host = node.last_metrics?.host;
  const raddy = node.last_metrics?.raddy;
  const cpu = host?.cpu_usage_percent ?? 0;
  const memUsed = host?.memory_used_bytes ?? 0;
  const memTotal = host?.memory_total_bytes ?? 0;
  const memPct = memTotal > 0 ? (memUsed / memTotal) * 100 : 0;
  const conns =
    (raddy?.active_connections?.http ?? 0) +
    (raddy?.active_connections?.https ?? 0) +
    (raddy?.active_connections?.stream ?? 0) +
    (raddy?.active_connections?.websocket ?? 0);
  const streams = raddy?.pool?.active_streams ?? 0;
  const drifted =
    Boolean(node.active_config_sha256) &&
    Boolean(node.last_deployed_sha256) &&
    node.active_config_sha256 !== node.last_deployed_sha256;

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col rounded-2xl border border-white/[0.06] bg-[#121824] p-4 text-left transition hover:border-sky-500/35 hover:bg-[#151c2a]"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <StatusDot status={node.status} />
            <span className="truncate text-sm font-semibold text-slate-100 group-hover:text-sky-300">
              {node.name}
            </span>
            {node.region && (
              <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
                {node.region}
              </span>
            )}
          </div>
          <div className="mt-1 font-mono text-[11px] text-slate-500">
            {node.host}:{node.agent_port}
          </div>
        </div>
        <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-600 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-sky-400" />
      </div>

      {/* Resource bars */}
      <div className="mt-4 space-y-2.5">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1 text-slate-400">
              <Cpu className="h-3 w-3 text-slate-500" /> CPU
            </span>
            <span className="font-mono text-slate-300 tabular-nums">
              {host?.cpu_usage_percent != null ? `${cpu.toFixed(0)}%` : '—'}
            </span>
          </div>
          <ProgressBar value={cpu} tone="auto" />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1 text-slate-400">
              <HardDrive className="h-3 w-3 text-slate-500" /> RAM
            </span>
            <span className="font-mono text-slate-300 tabular-nums">
              {memTotal > 0 ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : '—'}
            </span>
          </div>
          <ProgressBar value={memPct} tone="auto" />
        </div>
      </div>

      {/* Footer */}
      <div className="mt-4 flex items-center justify-between border-t border-white/[0.05] pt-3 text-[11px]">
        <div className="flex items-center gap-2 text-slate-400 tabular-nums">
          <span>{conns} conns</span>
          <span className="text-slate-600">·</span>
          <span>{streams} streams</span>
        </div>
        <div className="flex items-center gap-2">
          {profileName && (
            <span className="max-w-[110px] truncate rounded bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-slate-400">
              {profileName}
            </span>
          )}
          {drifted ? (
            <StatusBadge status="drifted" />
          ) : (
            <span className="font-mono text-[10px] text-slate-500">
              {node.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—'}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}
