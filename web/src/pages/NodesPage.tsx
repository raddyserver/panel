import { useMemo, useState } from 'react';
import {
  Activity,
  Copy,
  Cpu,
  FileCode2,
  HardDrive,
  History,
  LayoutList,
  Network,
  Plus,
  RefreshCw,
  Search,
  Server,
  Table2,
  Upload,
  Waves,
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
  MetricCard,
  PageHeader,
  StatusBadge,
  StatusDot,
  btnGhostCls,
  btnPrimaryCls,
  inputCls,
} from '../components/ui';

export function NodesPage({
  dashboard,
  nodes,
  templates,
  files,
  onRefresh,
  notify,
}: {
  dashboard: DashboardData | null;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [view, setView] = useState<'rows' | 'table'>('rows');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [revisionsNodeId, setRevisionsNodeId] = useState<string | null>(null);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);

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

  const reloadAll = async () => {
    const online = nodes.filter((n) => n.status === 'online');
    if (online.length === 0) return;
    if (!confirm(`Send SIGUSR1 reload to ${online.length} online node(s)?`)) return;
    let ok = 0;
    for (const n of online) {
      try {
        const res = await api.reloadNode(n.id);
        if (res.ok) ok++;
      } catch {
        // continue
      }
    }
    notify('ok', `Reloaded ${ok} / ${online.length} online node(s)`);
    await onRefresh();
  };

  const quickDeploy = async (e: React.MouseEvent, node: NodeRow) => {
    e.stopPropagation();
    setBusyNodeId(node.id);
    try {
      const res = await api.deployNode(node.id);
      notify(
        res.ok ? 'ok' : 'err',
        res.ok
          ? `Deployed revision #${res.revision_num} to ${node.name}`
          : `Deploy failed on ${node.name}`,
      );
      await onRefresh();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusyNodeId(null);
    }
  };

  const quickReload = async (e: React.MouseEvent, node: NodeRow) => {
    e.stopPropagation();
    setBusyNodeId(node.id);
    try {
      const res = await api.reloadNode(node.id);
      notify(
        res.ok ? 'ok' : 'err',
        res.ok ? `Reloaded ${node.name} (SIGUSR1)` : (res.error ?? 'Reload failed'),
      );
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusyNodeId(null);
    }
  };

  const fleet = dashboard?.fleet;

  return (
    <div className="space-y-4">
      {/* Realtime Usage Strip (like NodesRealtimeUsageMetrics in Remnawave) */}
      {fleet && (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <MetricCard
            icon={<Server className="h-4 w-4" />}
            label="Online"
            value={`${fleet.online} / ${fleet.total}`}
            tone={fleet.offline > 0 ? 'rose' : 'emerald'}
          />
          <MetricCard
            icon={<Network className="h-4 w-4" />}
            label="Connections"
            value={String(fleet.active_connections)}
            tone="sky"
          />
          <MetricCard
            icon={<Waves className="h-4 w-4" />}
            label="Pool Streams"
            value={String(fleet.pool_active_streams)}
            tone="sky"
          />
          <MetricCard
            icon={<Activity className="h-4 w-4" />}
            label="Stream Traffic"
            value={formatBytes(fleet.stream_bytes_in + fleet.stream_bytes_out)}
            tone="violet"
          />
        </div>
      )}

      {/* Page Header (like PageHeaderShared + NodesHeaderActionButtonsFeature) */}
      <PageHeader
        icon={<Server className="h-4 w-4" />}
        title="Nodes"
        description={`${nodes.length} registered edge server(s)`}
        actions={
          <>
            <div className="relative w-48 sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter nodes..."
                className={`${inputCls} py-1.5 pl-8 text-xs`}
              />
            </div>
            <button
              type="button"
              onClick={reloadAll}
              title="Reload all online nodes (SIGUSR1)"
              className={btnGhostCls}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Reload All</span>
            </button>
            <div className="flex rounded-lg border border-white/[0.08] bg-[#0c1018] p-0.5">
              <button
                type="button"
                onClick={() => setView('rows')}
                title="Row cards"
                className={`rounded-md p-1.5 transition ${
                  view === 'rows'
                    ? 'bg-white/[0.09] text-slate-100'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <LayoutList className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setView('table')}
                title="Table view"
                className={`rounded-md p-1.5 transition ${
                  view === 'table'
                    ? 'bg-white/[0.09] text-slate-100'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              Create Node
            </button>
          </>
        }
      />

      {/* Node Rows / Table */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Server className="h-5 w-5" />}
          title={nodes.length === 0 ? 'No nodes registered' : 'No matching nodes'}
          description={
            nodes.length === 0
              ? 'Create your first node to issue an mTLS certificate and start pushing configs.'
              : 'Try a different filter.'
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
            const memPct =
              h?.memory_total_bytes && h.memory_total_bytes > 0
                ? Math.round(((h.memory_used_bytes ?? 0) / h.memory_total_bytes) * 100)
                : null;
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

            // Subtle Remnawave-style left status tint
            const rowStyle =
              node.status === 'online'
                ? 'border-emerald-500/20 bg-gradient-to-r from-emerald-500/[0.08] via-[#121824] to-[#121824] hover:border-emerald-400/35'
                : node.status === 'offline'
                  ? 'border-rose-500/20 bg-gradient-to-r from-rose-500/[0.08] via-[#121824] to-[#121824] hover:border-rose-400/35'
                  : 'border-amber-500/20 bg-gradient-to-r from-amber-500/[0.08] via-[#121824] to-[#121824] hover:border-amber-400/35';

            return (
              <div
                key={node.id}
                onClick={() => setEditingNodeId(node.id)}
                className={`group flex cursor-pointer flex-wrap items-center justify-between gap-4 rounded-2xl border px-4 py-3.5 transition ${rowStyle}`}
              >
                {/* Left: Status + Name + Address + Profile */}
                <div className="flex min-w-0 items-center gap-3.5">
                  <StatusDot status={node.status} />

                  <div className="flex items-center gap-2">
                    <span className="inline-flex min-w-[56px] items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-black/25 px-2 py-1 font-mono text-xs text-slate-200 tabular-nums">
                      <Waves className="h-3 w-3 text-sky-400" />
                      {streams}
                    </span>
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100 group-hover:text-sky-300">
                        {node.name}
                      </span>
                      {node.region && (
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-300">
                          {node.region}
                        </span>
                      )}
                      {profileName ? (
                        <span className="inline-flex items-center gap-1 rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                          <FileCode2 className="h-2.5 w-2.5" />
                          {profileName}
                        </span>
                      ) : (
                        <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                          No Profile
                        </span>
                      )}
                      {drifted && <StatusBadge status="drifted" />}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void navigator.clipboard.writeText(`${node.host}:${node.agent_port}`);
                          notify('ok', `Copied ${node.host}:${node.agent_port}`);
                        }}
                        className="inline-flex items-center gap-1 text-slate-400 hover:text-sky-300"
                        title="Click to copy address"
                      >
                        {node.host}:{node.agent_port}
                        <Copy className="h-2.5 w-2.5 opacity-60" />
                      </button>
                      <span>·</span>
                      <span>{node.raddy_version ?? 'raddy —'}</span>
                    </div>
                  </div>
                </div>

                {/* Right: Live Telemetry + Quick Action Buttons */}
                <div className="flex items-center gap-5">
                  <div className="hidden items-center gap-4 text-xs md:flex">
                    <div className="flex items-center gap-1.5 font-mono text-slate-300 tabular-nums">
                      <Cpu className="h-3.5 w-3.5 text-slate-500" />
                      {cpu != null ? `${cpu.toFixed(0)}%` : '—'}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-slate-300 tabular-nums">
                      <HardDrive className="h-3.5 w-3.5 text-slate-500" />
                      {memPct != null ? `${memPct}%` : '—'}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-slate-400 tabular-nums">
                      <Network className="h-3.5 w-3.5 text-slate-500" />
                      {conns}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busyNodeId === node.id}
                      onClick={(e) => void quickDeploy(e, node)}
                      title="Deploy config"
                      className="rounded-lg border border-white/[0.07] bg-white/[0.03] p-2 text-sky-400 transition hover:border-sky-500/40 hover:bg-sky-500/15 disabled:opacity-40"
                    >
                      <Upload className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busyNodeId === node.id}
                      onClick={(e) => void quickReload(e, node)}
                      title="SIGUSR1 Reload"
                      className="rounded-lg border border-white/[0.07] bg-white/[0.03] p-2 text-slate-300 transition hover:border-white/[0.15] hover:bg-white/[0.08] disabled:opacity-40"
                    >
                      <Activity className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRevisionsNodeId(node.id);
                      }}
                      title="Revision history"
                      className="rounded-lg border border-white/[0.07] bg-white/[0.03] p-2 text-slate-300 transition hover:border-white/[0.15] hover:bg-white/[0.08]"
                    >
                      <History className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121824]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-white/[0.02] text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Node</th>
                <th className="px-4 py-3 font-medium">Address</th>
                <th className="px-4 py-3 font-medium">Config Profile</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">CPU / RAM</th>
                <th className="px-4 py-3 font-medium">Streams</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filtered.map((n) => {
                const h = n.last_metrics?.host;
                const r = n.last_metrics?.raddy;
                return (
                  <tr
                    key={n.id}
                    onClick={() => setEditingNodeId(n.id)}
                    className="cursor-pointer transition hover:bg-white/[0.03]"
                  >
                    <td className="px-4 py-3 font-medium text-slate-100">
                      {n.name}
                      {n.region && (
                        <span className="ml-2 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                          {n.region}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">
                      {n.host}:{n.agent_port}
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      {n.template_id ? (tplById.get(n.template_id) ?? '—') : 'Custom'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={n.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300 tabular-nums">
                      {h?.cpu_usage_percent != null
                        ? `${h.cpu_usage_percent.toFixed(0)}% · ${formatBytes(h.memory_used_bytes ?? 0)}`
                        : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300 tabular-nums">
                      {r?.pool?.active_streams ?? 0}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => void quickDeploy(e, n)}
                          className="rounded-md p-1.5 text-sky-400 hover:bg-sky-500/15"
                          title="Deploy"
                        >
                          <Upload className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRevisionsNodeId(n.id);
                          }}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-white/[0.07]"
                          title="Revisions"
                        >
                          <History className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Remnawave-style Modals */}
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
