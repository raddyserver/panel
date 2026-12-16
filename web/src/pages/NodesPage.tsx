import { useMemo, useState } from 'react';
import { LayoutGrid, List, Plus, Search, Server } from 'lucide-react';
import { api, formatBytes, type NodeRow, type TemplateRow } from '../api';
import {
  CopyBox,
  EmptyState,
  Modal,
  StatusBadge,
  btnGhostCls,
  btnPrimaryCls,
  inputCls,
} from '../components/ui';
import { NodeCard } from './DashboardPage';

export function NodesPage({
  nodes,
  templates,
  addModalOpen,
  setAddModalOpen,
  onSelect,
  onRefresh,
  notify,
}: {
  nodes: NodeRow[];
  templates: TemplateRow[];
  addModalOpen: boolean;
  setAddModalOpen: (open: boolean) => void;
  onSelect: (id: string) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'grid' | 'table'>('grid');

  // Add modal state
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [issuedEnv, setIssuedEnv] = useState<string | null>(null);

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

  const closeAdd = () => {
    setAddModalOpen(false);
    setIssuedEnv(null);
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.createNode({
        name: name.trim(),
        host: host.trim(),
        agent_port: Number(port),
        region: region.trim(),
        template_id: templateId || null,
      });
      setIssuedEnv(res.agent_env_snippet);
      setName('');
      setHost('');
      setRegion('');
      await onRefresh();
      notify('ok', `Node "${res.node.name}" created`);
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search nodes..."
            className={`${inputCls} pl-8 py-1.5 text-xs`}
          />
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border border-white/[0.08] bg-[#121824] p-0.5">
            <button
              type="button"
              onClick={() => setView('grid')}
              className={`rounded-md p-1.5 transition ${
                view === 'grid' ? 'bg-white/[0.08] text-slate-100' : 'text-slate-500 hover:text-slate-300'
              }`}
              title="Card view"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setView('table')}
              className={`rounded-md p-1.5 transition ${
                view === 'table' ? 'bg-white/[0.08] text-slate-100' : 'text-slate-500 hover:text-slate-300'
              }`}
              title="Table view"
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            onClick={() => {
              setIssuedEnv(null);
              setAddModalOpen(true);
            }}
            className={btnPrimaryCls}
          >
            <Plus className="h-3.5 w-3.5" />
            Add Node
          </button>
        </div>
      </div>

      {/* Content */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Server className="h-5 w-5" />}
          title={nodes.length === 0 ? 'No nodes yet' : 'No matching nodes'}
          description={
            nodes.length === 0
              ? 'Register your first edge server to generate its mTLS certificate.'
              : 'Try another search query.'
          }
          action={
            nodes.length === 0 ? (
              <button onClick={() => setAddModalOpen(true)} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                Add Node
              </button>
            ) : undefined
          }
        />
      ) : view === 'grid' ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((n) => (
            <NodeCard
              key={n.id}
              node={n}
              profileName={n.template_id ? tplById.get(n.template_id) : undefined}
              onClick={() => onSelect(n.id)}
            />
          ))}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121824]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-white/[0.02] text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Node</th>
                <th className="px-4 py-3 font-medium">Address</th>
                <th className="px-4 py-3 font-medium">Profile</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Resources</th>
                <th className="px-4 py-3 font-medium">Version</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filtered.map((n) => {
                const h = n.last_metrics?.host;
                return (
                  <tr
                    key={n.id}
                    onClick={() => onSelect(n.id)}
                    className="cursor-pointer transition hover:bg-white/[0.03]"
                  >
                    <td className="px-4 py-3 font-medium text-slate-100">
                      {n.name}
                      {n.region && (
                        <span className="ml-2 rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                          {n.region}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">
                      {n.host}:{n.agent_port}
                    </td>
                    <td className="px-4 py-3 text-slate-400">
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
                    <td className="px-4 py-3 font-mono text-slate-400">
                      {n.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Add Node Modal */}
      <Modal
        open={addModalOpen}
        onClose={closeAdd}
        title={issuedEnv ? 'Node Certificate Issued' : 'Add Node'}
        subtitle={
          issuedEnv
            ? 'Save this configuration on the target server and start raddy-agent.'
            : 'Issue a dedicated TLS 1.3 mTLS certificate for a Raddy server.'
        }
      >
        {issuedEnv ? (
          <div className="space-y-4">
            <CopyBox
              label="/etc/raddy/agent.env (shown once)"
              value={issuedEnv}
              onCopy={() => notify('ok', 'Copied agent.env')}
            />
            <div className="flex justify-end">
              <button onClick={closeAdd} className={btnPrimaryCls}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={create} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Name</label>
                <input
                  placeholder="de-fra-01"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className={inputCls}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Region</label>
                <input
                  placeholder="DE (optional)"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  IP or Hostname
                </label>
                <input
                  placeholder="203.0.113.10"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  required
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">Agent Port</label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  required
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Config Profile
              </label>
              <select
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                className={inputCls}
              >
                <option value="">None (assign later)</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.format})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={closeAdd} className={btnGhostCls}>
                Cancel
              </button>
              <button disabled={busy} className={btnPrimaryCls}>
                {busy ? 'Creating...' : 'Create & Issue Cert'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
