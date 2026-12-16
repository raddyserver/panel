import { useMemo, useState } from 'react';
import { LayoutGrid, Plus, RefreshCw, Search, Table2, X } from 'lucide-react';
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
  IconBtn,
  MetricTile,
  PageHeader,
  ProgressBar,
  StatusBadge,
  StatusDot,
  btnGhostCls,
  btnPrimaryCls,
  formatUptime,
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
    <div className="space-y-4">
      {fleet && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile
            label="Online"
            value={`${fleet.online} / ${fleet.total}`}
            hint={fleet.offline > 0 ? `${fleet.offline} offline` : 'All reachable'}
          />
          <MetricTile
            label="Connections"
            value={String(fleet.active_connections)}
            hint="HTTP / HTTPS / WS / L4"
          />
          <MetricTile
            label="Pool Streams"
            value={String(fleet.pool_active_streams)}
            hint={fleet.pool_waiters > 0 ? `${fleet.pool_waiters} queued` : '0 queued'}
          />
          <MetricTile
            label="L4 Traffic"
            value={formatBytes(fleet.stream_bytes_in + fleet.stream_bytes_out)}
            hint={`In ${formatBytes(fleet.stream_bytes_in)} · Out ${formatBytes(fleet.stream_bytes_out)}`}
          />
        </div>
      )}

      <PageHeader
        title="Nodes"
        description={`${nodes.length} server(s)`}
        actions={
          <>
            {searchOpen && (
              <div className="relative w-48 sm:w-56">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter..."
                  autoFocus
                  className={`${inputCls} py-1.5 pr-7`}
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
            <IconBtn
              active={searchOpen}
              title="Search"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setQuery('');
              }}
              icon={<Search className="h-3.5 w-3.5" />}
            />
            <IconBtn
              title={view === 'rows' ? 'Table view' : 'Row view'}
              onClick={() => setView((v) => (v === 'rows' ? 'table' : 'rows'))}
              icon={
                view === 'rows' ? (
                  <Table2 className="h-3.5 w-3.5" />
                ) : (
                  <LayoutGrid className="h-3.5 w-3.5" />
                )
              }
            />
            <button
              type="button"
              disabled={reloadingAll}
              onClick={() => void reloadAll()}
              className={btnGhostCls}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reloadingAll ? 'animate-spin' : ''}`} />
              Reload All
            </button>
            <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              Add Node
            </button>
          </>
        }
      />

      {filtered.length === 0 ? (
        <EmptyState
          title={nodes.length === 0 ? 'No nodes registered' : 'No matching nodes'}
          description={
            nodes.length === 0
              ? 'Add your first Raddy server to issue its mTLS certificate.'
              : 'Try a different filter.'
          }
          action={
            nodes.length === 0 ? (
              <button onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                Add Node
              </button>
            ) : undefined
          }
        />
      ) : view === 'rows' ? (
        <div className="space-y-2">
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
            const profileName = node.template_id ? tplById.get(node.template_id) : null;
            const drifted =
              Boolean(node.active_config_sha256) &&
              Boolean(node.last_deployed_sha256) &&
              node.active_config_sha256 !== node.last_deployed_sha256;

            const leftAccent =
              node.status === 'online'
                ? 'border-l-emerald-400/70'
                : node.status === 'offline'
                  ? 'border-l-rose-400/70'
                  : 'border-l-amber-400/70';

            return (
              <div
                key={node.id}
                onClick={() => setEditingNodeId(node.id)}
                className={`group grid cursor-pointer grid-cols-1 items-center gap-3 rounded-lg border border-[#222630] border-l-2 bg-[#15181f] px-4 py-3 transition hover:border-[#323846] hover:bg-[#191d26] lg:grid-cols-[minmax(260px,1.2fr)_minmax(160px,0.8fr)_minmax(240px,1fr)_auto] ${leftAccent}`}
              >
                {/* Col 1: Name, region, status, profile */}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusDot status={node.status} />
                    <span className="truncate text-sm font-medium text-zinc-100 group-hover:text-white">
                      {node.name}
                    </span>
                    {node.region && (
                      <span className="rounded bg-[#20242d] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                        {node.region}
                      </span>
                    )}
                    {drifted && <StatusBadge status="drifted" />}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-500">
                    <span>{profileName ?? 'custom'}</span>
                    <span>·</span>
                    <span>{node.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—'}</span>
                    <span>·</span>
                    <span>up {formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}</span>
                  </div>
                </div>

                {/* Col 2: Address (click to copy) */}
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard.writeText(`${node.host}:${node.agent_port}`);
                      notify('ok', `Copied ${node.host}:${node.agent_port}`);
                    }}
                    className="truncate font-mono text-xs text-zinc-400 hover:text-zinc-100"
                    title="Click to copy address"
                  >
                    {node.host}:{node.agent_port}
                  </button>
                </div>

                {/* Col 3: Real Host Resources */}
                <div className="grid grid-cols-2 gap-4 font-mono text-[11px] tabular-nums">
                  <div className="space-y-1">
                    <div className="flex justify-between text-zinc-400">
                      <span className="text-zinc-500">CPU</span>
                      <span>{cpu != null ? `${cpu.toFixed(0)}%` : '—'}</span>
                    </div>
                    <ProgressBar value={cpu ?? 0} />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-zinc-400">
                      <span className="text-zinc-500">RAM</span>
                      <span>{memTotal > 0 ? `${memPct}%` : '—'}</span>
                    </div>
                    <ProgressBar value={memPct} />
                  </div>
                </div>

                {/* Col 4: Conns & Streams */}
                <div className="flex items-center gap-4 font-mono text-xs text-zinc-400 tabular-nums lg:justify-end">
                  <span>
                    <strong className="font-medium text-zinc-200">{conns}</strong> conns
                  </span>
                  <span>
                    <strong className="font-medium text-zinc-200">{streams}</strong> streams
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-[#222630] bg-[#15181f]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#222630] bg-[#12151b] text-[11px] text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Node</th>
                <th className="px-4 py-2.5 font-medium">Address</th>
                <th className="px-4 py-2.5 font-medium">Profile</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">CPU / RAM</th>
                <th className="px-4 py-2.5 font-medium">Version</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f232c]">
              {filtered.map((n) => {
                const h = n.last_metrics?.host;
                return (
                  <tr
                    key={n.id}
                    onClick={() => setEditingNodeId(n.id)}
                    className="cursor-pointer transition hover:bg-[#1a1e27]"
                  >
                    <td className="px-4 py-2.5 font-medium text-zinc-100">
                      {n.name}
                      {n.region && (
                        <span className="ml-2 font-mono text-[10px] uppercase text-zinc-500">
                          {n.region}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-zinc-400">
                      {n.host}:{n.agent_port}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-400">
                      {n.template_id ? (tplById.get(n.template_id) ?? '—') : 'Custom'}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={n.status} />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-zinc-300 tabular-nums">
                      {h?.cpu_usage_percent != null
                        ? `${h.cpu_usage_percent.toFixed(0)}% · ${formatBytes(h.memory_used_bytes ?? 0)}`
                        : '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-zinc-400">
                      {n.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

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
