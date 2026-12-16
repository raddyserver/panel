import { useEffect, useMemo, useState } from 'react';
import {
  History,
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Sliders,
  Table2,
  Trash2,
  Upload,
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
import { EditNodeModal, type NodeModalTab } from '../components/modals/EditNodeModal';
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
  type ConfirmOptions,
} from '../components/ui';

export function NodesPage({
  dashboard,
  nodes,
  templates,
  files,
  externalOpenNodeId,
  onClearExternalNode,
  onOpenProfileEditor,
  onRefresh,
  onConfirm,
  notify,
}: {
  dashboard: DashboardData | null;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  externalOpenNodeId: string | null;
  onClearExternalNode: () => void;
  onOpenProfileEditor: (profileId: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [view, setView] = useState<'rows' | 'table'>('rows');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [modalTab, setModalTab] = useState<NodeModalTab>('overview');
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [reloadingAll, setReloadingAll] = useState(false);

  useEffect(() => {
    if (externalOpenNodeId) {
      setModalTab('overview');
      setEditingNodeId(externalOpenNodeId);
      onClearExternalNode();
    }
  }, [externalOpenNodeId, onClearExternalNode]);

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
  const fleet = dashboard?.fleet;

  const openNode = (id: string, tab: NodeModalTab = 'overview') => {
    setRowMenuId(null);
    setModalTab(tab);
    setEditingNodeId(id);
  };

  const requestReloadAll = () => {
    const online = nodes.filter((n) => n.status === 'online');
    if (online.length === 0) {
      notify('err', 'No online nodes to reload');
      return;
    }
    onConfirm({
      title: `Reload ${online.length} online node(s)?`,
      description: 'Each online node will receive a zero-downtime SIGUSR1 reload signal.',
      confirmLabel: 'Reload All',
      onConfirm: async () => {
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
      },
    });
  };

  return (
    <div className="animate-page-enter space-y-4">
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
            <button
              type="button"
              disabled={reloadingAll}
              onClick={requestReloadAll}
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

      {/* Stable Filter Bar — controls never shift when searching */}
      {nodes.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by name, host, or region..."
              className={`${inputCls} py-1.5 pl-8 pr-7`}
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

          <div className="flex items-center gap-1 rounded-lg border border-[#222630] bg-[#15181f] p-0.5">
            <button
              type="button"
              onClick={() => setView('rows')}
              title="Row cards"
              className={`rounded-md p-1.5 transition-colors ${
                view === 'rows' ? 'bg-[#252a34] text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setView('table')}
              title="Table view"
              className={`rounded-md p-1.5 transition-colors ${
                view === 'table'
                  ? 'bg-[#252a34] text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Table2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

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
                ? 'border-l-emerald-400/75'
                : node.status === 'offline'
                  ? 'border-l-rose-400/75'
                  : 'border-l-amber-400/75';

            const menuOpen = rowMenuId === node.id;

            return (
              <div
                key={node.id}
                onClick={() => openNode(node.id, 'overview')}
                className={`group grid cursor-pointer grid-cols-1 items-center gap-3 rounded-lg border border-[#222630] border-l-2 bg-[#15181f] px-4 py-3 transition-colors duration-150 hover:border-[#323846] hover:bg-[#191d26] lg:grid-cols-[minmax(250px,1.2fr)_minmax(160px,0.8fr)_minmax(220px,1fr)_auto_auto] ${leftAccent}`}
              >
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

                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard.writeText(`${node.host}:${node.agent_port}`);
                      notify('ok', `Copied ${node.host}:${node.agent_port}`);
                    }}
                    className="truncate font-mono text-xs text-zinc-400 transition-colors hover:text-zinc-100"
                    title="Click to copy address"
                  >
                    {node.host}:{node.agent_port}
                  </button>
                </div>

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

                <div className="flex items-center gap-4 font-mono text-xs text-zinc-400 tabular-nums lg:justify-end">
                  <span>
                    <strong className="font-medium text-zinc-200">{conns}</strong> conns
                  </span>
                  <span>
                    <strong className="font-medium text-zinc-200">{streams}</strong> streams
                  </span>
                </div>

                {/* Row Quick Menu */}
                <div
                  className="relative flex justify-end"
                  onClick={(e) => e.stopPropagation()}
                >
                  <IconBtn
                    size="sm"
                    active={menuOpen}
                    title="Node actions"
                    onClick={() => setRowMenuId(menuOpen ? null : node.id)}
                    icon={<MoreHorizontal className="h-3.5 w-3.5" />}
                  />
                  {menuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-30"
                        onClick={() => setRowMenuId(null)}
                      />
                      <div className="animate-toast-enter absolute right-0 top-full z-40 mt-1.5 w-44 overflow-hidden rounded-lg border border-[#2a2f3a] bg-[#181b22] p-1 shadow-xl shadow-black/75">
                        <MenuBtn
                          icon={<Pencil className="h-3.5 w-3.5" />}
                          label="Edit node"
                          onClick={() => openNode(node.id, 'overview')}
                        />
                        <MenuBtn
                          icon={<Sliders className="h-3.5 w-3.5" />}
                          label="Config & Vars"
                          onClick={() => openNode(node.id, 'config')}
                        />
                        <MenuBtn
                          icon={<History className="h-3.5 w-3.5" />}
                          label="Revisions"
                          onClick={() => openNode(node.id, 'revisions')}
                        />
                        <div className="my-1 border-t border-[#242832]" />
                        <MenuBtn
                          icon={<Upload className="h-3.5 w-3.5" />}
                          label="Deploy config"
                          onClick={async () => {
                            setRowMenuId(null);
                            try {
                              const res = await api.deployNode(node.id);
                              notify(
                                res.ok ? 'ok' : 'err',
                                res.ok
                                  ? `Deployed rev #${res.revision_num} to ${node.name}`
                                  : `Deploy failed on ${node.name}`,
                              );
                              await onRefresh();
                            } catch (err) {
                              notify('err', (err as Error).message);
                            }
                          }}
                        />
                        <MenuBtn
                          icon={<RotateCw className="h-3.5 w-3.5" />}
                          label="Reload (SIGUSR1)"
                          onClick={async () => {
                            setRowMenuId(null);
                            try {
                              const res = await api.reloadNode(node.id);
                              notify(
                                res.ok ? 'ok' : 'err',
                                res.ok ? `Reloaded ${node.name}` : (res.error ?? 'Reload failed'),
                              );
                            } catch (err) {
                              notify('err', (err as Error).message);
                            }
                          }}
                        />
                        <div className="my-1 border-t border-[#242832]" />
                        <MenuBtn
                          danger
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          label="Delete"
                          onClick={() => {
                            setRowMenuId(null);
                            onConfirm({
                              title: `Delete node "${node.name}"?`,
                              description:
                                'The node and its revision history will be removed from the panel.',
                              confirmLabel: 'Delete Node',
                              danger: true,
                              onConfirm: async () => {
                                await api.deleteNode(node.id);
                                await onRefresh();
                                notify('ok', `Deleted ${node.name}`);
                              },
                            });
                          }}
                        />
                      </div>
                    </>
                  )}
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
                    onClick={() => openNode(n.id, 'overview')}
                    className="cursor-pointer transition-colors hover:bg-[#1a1e27]"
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
        initialTab={modalTab}
        templates={templates}
        files={files}
        onClose={() => setEditingNodeId(null)}
        onOpenProfileEditor={(pid) => {
          setEditingNodeId(null);
          onOpenProfileEditor(pid);
        }}
        onRefresh={onRefresh}
        onConfirm={onConfirm}
        notify={notify}
      />
    </div>
  );
}

function MenuBtn({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
        danger
          ? 'text-rose-400 hover:bg-rose-500/10'
          : 'text-zinc-300 hover:bg-[#232732] hover:text-zinc-100'
      }`}
    >
      <span className={danger ? 'text-rose-400' : 'text-zinc-500'}>{icon}</span>
      {label}
    </button>
  );
}
