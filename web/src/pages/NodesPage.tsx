import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Cpu,
  Globe,
  GripVertical,
  HardDrive,
  LayoutGrid,
  Network,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Table2,
  Users,
  X,
} from 'lucide-react';
import {
  api,
  formatBytes,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import { CreateNodeModal } from '../components/modals/CreateNodeModal';
import { EditNodeModal } from '../components/modals/EditNodeModal';
import { NodeRevisionsModal } from '../components/modals/NodeRevisionsModal';
import {
  EmptyState,
  IconSquareBtn,
  MetricCard,
  PageHeader,
  ProgressBar,
  StatusBadge,
  btnPrimaryCls,
  formatShortUptime,
  inputCls,
} from '../components/ui';

export function NodesPage({
  dashboard,
  nodes,
  templates,
  files,
  onOpenProfileEditor,
  onRefresh,
  notify,
}: {
  dashboard: DashboardData | null;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onOpenProfileEditor: (profileId: string) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [view, setView] = useState<'rows' | 'table'>('rows');
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [revisionsNodeId, setRevisionsNodeId] = useState<string | null>(null);
  const [reloadingAll, setReloadingAll] = useState(false);

  const tplById = useMemo(() => new Map(templates.map((t) => [t.id, t.name])), [templates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter(
      (n) =>
        n.name.toLowerCase().includes(q) ||
        n.host.toLowerCase().includes(q) ||
        n.region.toLowerCase().includes(q),
    );
  }, [nodes, query]);

  const editingNode = nodes.find((n) => n.id === editingNodeId) ?? null;
  const revisionsNode = nodes.find((n) => n.id === revisionsNodeId) ?? null;
  const fleet = dashboard?.fleet;

  const reloadAll = async () => {
    const online = nodes.filter((n) => n.status === 'online');
    if (online.length === 0) return;
    if (!confirm(`Send SIGUSR1 reload to ${online.length} online node(s)?`)) return;
    setReloadingAll(true);
    let ok = 0;
    for (const n of online) {
      try {
        const res = await api.reloadNode(n.id);
        if (res.ok) ok++;
      } catch {
        // continue
      }
    }
    setReloadingAll(false);
    notify('ok', `Reloaded ${ok} / ${online.length} node(s)`);
    await onRefresh();
  };

  return (
    <div className="space-y-3.5">
      {/* 4 Top Realtime Metric Cards (matching Screenshot 1) */}
      {fleet && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard
            icon={<ArrowDown className="h-4 w-4" />}
            label="Stream ingress"
            value={formatBytes(fleet.stream_bytes_in)}
            tone="teal"
          />
          <MetricCard
            icon={<ArrowUp className="h-4 w-4" />}
            label="Stream egress"
            value={formatBytes(fleet.stream_bytes_out)}
            tone="blue"
          />
          <MetricCard
            icon={<Users className="h-4 w-4" />}
            label="Active connections"
            value={String(fleet.active_connections)}
            tone="sky"
          />
          <MetricCard
            icon={<Activity className="h-4 w-4" />}
            label="Online nodes"
            value={`${fleet.online}`}
            tone={fleet.offline > 0 ? 'rose' : 'teal'}
          />
        </div>
      )}

      {/* Page Header bar with square icon buttons (exact Screenshot 1 layout) */}
      <PageHeader
        icon={<Server className="h-4 w-4" />}
        tone="sky"
        title="Nodes"
        actions={
          <>
            {searchOpen && (
              <div className="relative w-48 sm:w-56">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search nodes..."
                  autoFocus
                  className={`${inputCls} py-1.5 pr-7 text-xs`}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
            <IconSquareBtn
              tone={searchOpen ? 'sky' : 'gray'}
              title="Search"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setQuery('');
              }}
              icon={<Search className="h-4 w-4" />}
            />
            <IconSquareBtn
              tone="gray"
              title={view === 'rows' ? 'Switch to table view' : 'Switch to row cards'}
              onClick={() => setView((v) => (v === 'rows' ? 'table' : 'rows'))}
              icon={
                view === 'rows' ? (
                  <Table2 className="h-4 w-4" />
                ) : (
                  <LayoutGrid className="h-4 w-4" />
                )
              }
            />
            <IconSquareBtn
              tone="violet"
              title="Reload all online nodes (SIGUSR1)"
              disabled={reloadingAll}
              onClick={() => void reloadAll()}
              icon={<Activity className="h-4 w-4" />}
            />
            <IconSquareBtn
              tone="sky"
              title="Refresh telemetry"
              onClick={() => void onRefresh()}
              icon={<RefreshCw className="h-4 w-4" />}
            />
            <IconSquareBtn
              tone="teal"
              title="Create new node"
              onClick={() => setCreateOpen(true)}
              icon={<Plus className="h-4 w-4" />}
            />
          </>
        }
      />

      {/* Node Rows (exact 2-line Remnawave NodeRow aesthetic from Screenshot 1) */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Server className="h-5 w-5" />}
          title={nodes.length === 0 ? 'No nodes registered' : 'No matching nodes'}
          description={
            nodes.length === 0
              ? 'Add your first Raddy server to issue its mTLS certificate.'
              : 'Try a different search query.'
          }
          action={
            nodes.length === 0 ? (
              <button onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                Create Node
              </button>
            ) : undefined
          }
        />
      ) : view === 'rows' ? (
        <div className="space-y-2.5">
          {filtered.map((node) => {
            const h = node.last_metrics?.host;
            const r = node.last_metrics?.raddy;
            const cpu = h?.cpu_usage_percent;
            const memUsed = h?.memory_used_bytes ?? 0;
            const memTotal = h?.memory_total_bytes ?? 0;
            const memPct = memTotal > 0 ? Math.round((memUsed / memTotal) * 100) : 0;
            const conns =
              (r?.active_connections?.http ?? 0) +
              (r?.active_connections?.https ?? 0) +
              (r?.active_connections?.stream ?? 0) +
              (r?.active_connections?.websocket ?? 0);
            const streams = r?.pool?.active_streams ?? 0;
            const trafficTotal = (r?.stream?.bytes_in ?? 0) + (r?.stream?.bytes_out ?? 0);
            const profileName = node.template_id ? tplById.get(node.template_id) : null;
            const drifted =
              Boolean(node.active_config_sha256) &&
              Boolean(node.last_deployed_sha256) &&
              node.active_config_sha256 !== node.last_deployed_sha256;

            const isOnline = node.status === 'online';
            const isOffline = node.status === 'offline';

            const bgGradient = isOnline
              ? 'linear-gradient(135deg, rgba(20, 184, 166, 0.14) 0%, #181c23 55%)'
              : isOffline
                ? 'linear-gradient(135deg, rgba(244, 63, 94, 0.14) 0%, #181c23 55%)'
                : 'linear-gradient(135deg, rgba(245, 158, 11, 0.13) 0%, #181c23 55%)';

            const borderColor = isOnline
              ? 'border-teal-500/25 hover:border-teal-400/45'
              : isOffline
                ? 'border-rose-500/25 hover:border-rose-400/45'
                : 'border-amber-500/25 hover:border-amber-400/45';

            return (
              <div
                key={node.id}
                onClick={() => setEditingNodeId(node.id)}
                style={{ background: bgGradient }}
                className={`group grid cursor-pointer grid-cols-1 items-center gap-3 rounded-xl border px-4 py-3 transition lg:grid-cols-[minmax(300px,1.4fr)_minmax(180px,0.9fr)_minmax(260px,1.1fr)_auto] ${borderColor}`}
              >
                {/* Col 1: Status + Conns + Name (top) & RAM/CPU/Traffic mini-line (bottom) */}
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                        isOnline
                          ? 'border-teal-500/35 bg-teal-500/15 text-teal-400'
                          : isOffline
                            ? 'border-rose-500/35 bg-rose-500/15 text-rose-400'
                            : 'border-amber-500/35 bg-amber-500/15 text-amber-400'
                      }`}
                    >
                      <Activity className="h-3.5 w-3.5" />
                    </span>

                    <span
                      className={`inline-flex min-w-[60px] items-center justify-center gap-1 rounded-md border px-2 py-1 font-mono text-xs tabular-nums ${
                        conns > 0
                          ? 'border-teal-500/35 bg-teal-500/10 text-teal-300'
                          : 'border-white/[0.1] bg-black/20 text-zinc-400'
                      }`}
                    >
                      <Users className="h-3 w-3" />
                      {conns}
                    </span>

                    {node.region && (
                      <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase text-zinc-200">
                        {node.region}
                      </span>
                    )}

                    <span className="truncate text-[15px] font-semibold tracking-tight text-zinc-100 group-hover:text-teal-300">
                      {node.name}
                    </span>

                    {drifted && <StatusBadge status="drifted" />}
                  </div>

                  {/* Bottom telemetry strip */}
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400 tabular-nums">
                    <div className="flex items-center gap-1.5">
                      <HardDrive className="h-3 w-3 text-zinc-500" />
                      <div className="w-16">
                        <ProgressBar value={memPct} tone="auto" height="h-1" />
                      </div>
                      <span>{memTotal > 0 ? `${memPct}%` : '—'}</span>
                    </div>

                    <span className="inline-flex items-center gap-1">
                      <Cpu className="h-3 w-3 text-zinc-500" />
                      {cpu != null ? `${cpu.toFixed(0)}%` : '—'}
                      {h?.load_avg_1m != null && (
                        <span className="text-zinc-500">({h.load_avg_1m.toFixed(2)})</span>
                      )}
                    </span>

                    <span className="inline-flex items-center gap-1 text-teal-400/90">
                      <Network className="h-3 w-3" />
                      {streams} streams
                    </span>
                  </div>
                </div>

                {/* Col 2: Center Address (click to copy) */}
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard.writeText(`${node.host}:${node.agent_port}`);
                      notify('ok', `Copied ${node.host}:${node.agent_port}`);
                    }}
                    className="inline-flex max-w-full items-center gap-1.5 truncate font-mono text-xs text-zinc-400 transition hover:text-teal-300"
                    title="Click to copy address"
                  >
                    <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate">{node.host}</span>
                  </button>
                </div>

                {/* Col 3: Traffic Bar + Uptime (top) & Profile + Versions (bottom) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between font-mono text-xs text-zinc-200 tabular-nums">
                        <span>{formatBytes(trafficTotal)}</span>
                        <span className="text-zinc-500">∞</span>
                      </div>
                      <ProgressBar value={isOnline ? 100 : 0} tone="teal" height="h-1" />
                    </div>
                    <div className="inline-flex shrink-0 items-center gap-1 font-mono text-xs font-medium text-teal-400 tabular-nums">
                      <Sparkles className="h-3 w-3" />
                      {formatShortUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-3 font-mono text-[11px] text-zinc-500">
                    <span className="truncate text-zinc-400">{profileName ?? 'custom'}</span>
                    <span className="inline-flex items-center gap-1">
                      <Sparkles className="h-2.5 w-2.5" />
                      {node.raddy_version?.replace(/^raddy\s+/i, '') ?? '—'}
                    </span>
                    <span>{node.agent_version ?? '—'}</span>
                  </div>
                </div>

                {/* Col 4: Subtle grip/indicator */}
                <div className="hidden text-zinc-600 lg:block">
                  <GripVertical className="h-4 w-4" />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#181c23]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.07] bg-white/[0.02] text-[11px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-4 py-3 font-medium">Node</th>
                <th className="px-4 py-3 font-medium">Address</th>
                <th className="px-4 py-3 font-medium">Profile</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">CPU / RAM</th>
                <th className="px-4 py-3 font-medium">Raddy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filtered.map((n) => {
                const h = n.last_metrics?.host;
                return (
                  <tr
                    key={n.id}
                    onClick={() => setEditingNodeId(n.id)}
                    className="cursor-pointer transition hover:bg-white/[0.03]"
                  >
                    <td className="px-4 py-3 font-medium text-zinc-100">
                      {n.region && (
                        <span className="mr-2 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                          {n.region}
                        </span>
                      )}
                      {n.name}
                    </td>
                    <td className="px-4 py-3 font-mono text-zinc-400">
                      {n.host}:{n.agent_port}
                    </td>
                    <td className="px-4 py-3 text-zinc-300">
                      {n.template_id ? (tplById.get(n.template_id) ?? '—') : 'Custom'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={n.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-zinc-300 tabular-nums">
                      {h?.cpu_usage_percent != null
                        ? `${h.cpu_usage_percent.toFixed(0)}% · ${formatBytes(h.memory_used_bytes ?? 0)}`
                        : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-zinc-400">
                      {n.raddy_version?.replace(/^raddy\s+/i, '') ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Modals */}
      <CreateNodeModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        templates={templates}
        onCreated={onRefresh}
        notify={notify}
      />

      <EditNodeModal
        node={editingNode}
        templates={templates}
        files={files}
        onClose={() => setEditingNodeId(null)}
        onOpenRevisions={(n) => setRevisionsNodeId(n.id)}
        onOpenProfileEditor={(pid) => {
          setEditingNodeId(null);
          onOpenProfileEditor(pid);
        }}
        onRefresh={onRefresh}
        notify={notify}
      />

      <NodeRevisionsModal
        node={revisionsNode}
        onClose={() => setRevisionsNodeId(null)}
        onRolledBack={onRefresh}
        notify={notify}
      />
    </div>
  );
}
