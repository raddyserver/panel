import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileCode2,
  Files,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  api,
  formatBytes,
  type AuditRow,
  type AuthStatus,
  type DashboardData,
  type DeployResult,
  type ManagedFileRow,
  type NodeRow,
  type RevisionRow,
  type TemplateRow,
} from './api';

type Tab = 'dashboard' | 'nodes' | 'templates' | 'files' | 'audit';

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    online: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    applied: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    degraded: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    rolled_back: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    offline: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    unknown: 'bg-zinc-800 text-zinc-400 border-zinc-700',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[status] ?? styles.unknown}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {status}
    </span>
  );
}

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [tab, setTab] = useState<Tab>('dashboard');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [nodes, setNodes] = useState<NodeRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [files, setFiles] = useState<ManagedFileRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const notify = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    setTimeout(() => setToast(null), 5000);
  }, []);

  const refreshAuth = useCallback(async () => {
    try {
      setAuth(await api.authStatus());
    } catch (e) {
      notify('err', String(e));
    }
  }, [notify]);

  const refreshAll = useCallback(async () => {
    try {
      const [d, n, t, f, a] = await Promise.all([
        api.dashboard(),
        api.listNodes(),
        api.listTemplates(),
        api.listFiles(),
        api.audit(),
      ]);
      setDashboard(d);
      setNodes(n);
      setTemplates(t);
      setFiles(f);
      setAudit(a);
    } catch (e) {
      notify('err', (e as Error).message);
    }
  }, [notify]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (auth?.authenticated) {
      void refreshAll();
      const id = setInterval(() => void refreshAll(), 10000);
      return () => clearInterval(id);
    }
  }, [auth?.authenticated, refreshAll]);

  if (!auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        Loading Raddy Panel...
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <AuthScreen
        needsSetup={auth.needs_setup}
        onSuccess={() => void refreshAuth()}
        notify={notify}
      />
    );
  }

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;

  return (
    <div className="flex min-h-screen bg-zinc-950 text-zinc-100">
      <aside className="flex w-60 flex-col border-r border-zinc-800/80 bg-zinc-900/50">
        <div className="flex items-center gap-2.5 border-b border-zinc-800/80 px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight">Raddy Panel</div>
            <div className="text-[11px] text-zinc-500">v{auth.panel_version} · mTLS</div>
          </div>
        </div>
        <nav className="flex-1 space-y-1 p-3">
          {(
            [
              ['dashboard', 'Dashboard', LayoutDashboard],
              ['nodes', 'Nodes', Server],
              ['templates', 'Templates', FileCode2],
              ['files', 'Managed Files', Files],
              ['audit', 'Audit Log', History],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => {
                setTab(id);
                if (id !== 'nodes') setSelectedNodeId(null);
              }}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                tab === id
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
              {id === 'nodes' && (
                <span className="ml-auto rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">
                  {nodes.length}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className="border-t border-zinc-800/80 p-3">
          <div className="flex items-center justify-between px-2 py-1 text-xs text-zinc-400">
            <span>{auth.username}</span>
            <button
              onClick={async () => {
                await api.logout();
                await refreshAuth();
              }}
              className="flex items-center gap-1 rounded px-2 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              Logout
            </button>
          </div>
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto p-6">
        {toast && (
          <div
            className={`mb-4 flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm ${
              toast.kind === 'ok'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {toast.kind === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span className="break-all">{toast.text}</span>
          </div>
        )}

        {tab === 'dashboard' && dashboard && (
          <DashboardView
            data={dashboard}
            nodes={nodes}
            onSelectNode={(id) => {
              setSelectedNodeId(id);
              setTab('nodes');
            }}
          />
        )}

        {tab === 'nodes' && !selectedNode && (
          <NodesView
            nodes={nodes}
            templates={templates}
            onSelect={(id) => setSelectedNodeId(id)}
            onRefresh={refreshAll}
            notify={notify}
          />
        )}

        {tab === 'nodes' && selectedNode && (
          <NodeDetailView
            node={selectedNode}
            templates={templates}
            files={files}
            onBack={() => setSelectedNodeId(null)}
            onRefresh={refreshAll}
            notify={notify}
          />
        )}

        {tab === 'templates' && (
          <TemplatesView templates={templates} onRefresh={refreshAll} notify={notify} />
        )}

        {tab === 'files' && (
          <FilesView files={files} onRefresh={refreshAll} notify={notify} />
        )}

        {tab === 'audit' && <AuditView audit={audit} />}
      </main>
    </div>
  );
}

function AuthScreen({
  needsSetup,
  onSuccess,
  notify,
}: {
  needsSetup: boolean;
  onSuccess: () => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (needsSetup) {
        await api.setup(username, password);
      } else {
        await api.login(username, password);
      }
      onSuccess();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-4 rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-xl"
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold">
              {needsSetup ? 'Initialize Raddy Panel' : 'Sign in to Raddy Panel'}
            </h1>
            <p className="text-xs text-zinc-400">
              {needsSetup
                ? 'Create the initial administrator account'
                : 'Centralized Raddy cluster control plane'}
            </p>
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs text-zinc-400">Username</label>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs text-zinc-400">
            Password {needsSetup && '(min 8 chars)'}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
          />
        </div>
        <button
          disabled={busy}
          className="w-full rounded-lg bg-emerald-600 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {busy ? 'Working...' : needsSetup ? 'Create Admin' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}

function DashboardView({
  data,
  nodes,
  onSelectNode,
}: {
  data: DashboardData;
  nodes: NodeRow[];
  onSelectNode: (id: string) => void;
}) {
  const { fleet } = data;
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Cluster Overview</h1>
          <p className="text-sm text-zinc-400">Real-time mTLS telemetry across all Raddy nodes</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard
          label="Nodes Online"
          value={`${fleet.online} / ${fleet.total}`}
          sub={`${fleet.offline} offline · ${fleet.drifted} drifted`}
          accent="emerald"
        />
        <KpiCard
          label="Active Connections"
          value={String(fleet.active_connections)}
          sub="HTTP / HTTPS / WS / L4"
          accent="sky"
        />
        <KpiCard
          label="Upstream Pool Streams"
          value={String(fleet.pool_active_streams)}
          sub={`waiters: ${fleet.pool_waiters}`}
          accent="violet"
        />
        <KpiCard
          label="L4 Stream Traffic"
          value={`${formatBytes(fleet.stream_bytes_in)} / ${formatBytes(fleet.stream_bytes_out)}`}
          sub="Ingress / Egress total"
          accent="amber"
        />
      </div>

      {data.expiring_certs.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-amber-200">
            <AlertTriangle className="h-4 w-4" />
            TLS Certificates Expiring Within 14 Days
          </div>
          <div className="space-y-1 text-xs text-amber-100/90">
            {data.expiring_certs.map((c, i) => (
              <div key={i}>
                <span className="font-semibold">{c.node_name}</span> — {c.host}:{' '}
                {(c.remaining_secs / 86400).toFixed(1)} days remaining
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <h2 className="mb-3 text-sm font-semibold text-zinc-200">Nodes</h2>
          {nodes.length === 0 ? (
            <p className="text-sm text-zinc-500">No nodes registered yet.</p>
          ) : (
            <div className="divide-y divide-zinc-800">
              {nodes.map((n) => (
                <button
                  key={n.id}
                  onClick={() => onSelectNode(n.id)}
                  className="flex w-full items-center justify-between py-2.5 text-left hover:bg-zinc-800/40"
                >
                  <div>
                    <div className="text-sm font-medium">{n.name}</div>
                    <div className="text-xs text-zinc-500">
                      {n.host}:{n.agent_port} {n.region && `· ${n.region}`}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-zinc-400">
                      {n.last_metrics?.raddy?.pool?.active_streams ?? 0} streams
                    </span>
                    <StatusBadge status={n.status} />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <h2 className="mb-3 text-sm font-semibold text-zinc-200">Recent Activity</h2>
          <div className="divide-y divide-zinc-800 text-xs">
            {data.recent_audit.slice(0, 8).map((a) => (
              <div key={a.id} className="flex items-center justify-between py-2">
                <div>
                  <span className="font-medium text-zinc-200">{a.action}</span>{' '}
                  <span className="text-zinc-500">by {a.actor}</span>
                </div>
                <span className="text-zinc-500">
                  {new Date(a.created_at).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub: string;
  accent: 'emerald' | 'sky' | 'violet' | 'amber';
}) {
  const colors = {
    emerald: 'text-emerald-400',
    sky: 'text-sky-400',
    violet: 'text-violet-400',
    amber: 'text-amber-400',
  };
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="text-xs text-zinc-400">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${colors[accent]}`}>{value}</div>
      <div className="mt-1 text-xs text-zinc-500">{sub}</div>
    </div>
  );
}

function NodesView({
  nodes,
  templates,
  onSelect,
  onRefresh,
  notify,
}: {
  nodes: NodeRow[];
  templates: TemplateRow[];
  onSelect: (id: string) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [issuedEnv, setIssuedEnv] = useState<string | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.createNode({
        name,
        host,
        agent_port: Number(port),
        region,
        template_id: templateId || null,
      });
      setIssuedEnv(res.agent_env_snippet);
      setName('');
      setHost('');
      setRegion('');
      await onRefresh();
      notify('ok', `Node "${res.node.name}" created with mTLS certificate`);
    } catch (err) {
      notify('err', (err as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Nodes</h1>
          <p className="text-sm text-zinc-400">
            Managed Raddy servers reached via TLS 1.3 mTLS
          </p>
        </div>
        <button
          onClick={() => {
            setIssuedEnv(null);
            setShowAdd((v) => !v);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          Add Node
        </button>
      </div>

      {showAdd && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-4">
          <form onSubmit={create} className="grid gap-3 md:grid-cols-5">
            <input
              placeholder="Name (e.g. de-fra-01)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            />
            <input
              placeholder="IP or Hostname"
              value={host}
              onChange={(e) => setHost(e.target.value)}
              required
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            />
            <input
              type="number"
              placeholder="Agent Port"
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            />
            <input
              placeholder="Region (optional)"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            />
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            >
              <option value="">No template</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <button className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 md:col-span-5 md:w-fit">
              Issue mTLS Certificate & Create Node
            </button>
          </form>

          {issuedEnv && (
            <div className="rounded-lg border border-emerald-500/30 bg-zinc-950 p-3">
              <div className="mb-2 flex items-center justify-between text-xs text-emerald-300">
                <span>Save to /etc/raddy/agent.env on the node (shown once):</span>
                <button
                  onClick={() => {
                    void navigator.clipboard.writeText(issuedEnv);
                    notify('ok', 'Copied agent.env to clipboard');
                  }}
                  className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-1 text-zinc-200 hover:bg-zinc-700"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </button>
              </div>
              <pre className="overflow-x-auto text-xs text-zinc-300">{issuedEnv}</pre>
            </div>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/50">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-zinc-800 bg-zinc-900 text-xs text-zinc-400">
            <tr>
              <th className="px-4 py-3">Node</th>
              <th className="px-4 py-3">Endpoint</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Raddy</th>
              <th className="px-4 py-3">Streams / CPU</th>
              <th className="px-4 py-3">Config</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/80">
            {nodes.map((n) => {
              const drifted =
                n.active_config_sha256 &&
                n.last_deployed_sha256 &&
                n.active_config_sha256 !== n.last_deployed_sha256;
              return (
                <tr
                  key={n.id}
                  onClick={() => onSelect(n.id)}
                  className="cursor-pointer hover:bg-zinc-800/40"
                >
                  <td className="px-4 py-3 font-medium">
                    {n.name}
                    {n.region && (
                      <span className="ml-2 rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">
                        {n.region}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-zinc-400">
                    {n.host}:{n.agent_port}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={n.status} />
                  </td>
                  <td className="px-4 py-3 text-xs text-zinc-400">
                    {n.raddy_version ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-zinc-300">
                    {n.last_metrics?.raddy?.pool?.active_streams ?? 0} streams ·{' '}
                    {n.last_metrics?.host?.cpu_usage_percent != null
                      ? `${n.last_metrics.host.cpu_usage_percent.toFixed(0)}% CPU`
                      : '—'}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {drifted ? (
                      <span className="text-amber-400">Drifted</span>
                    ) : n.last_deployed_sha256 ? (
                      <span className="font-mono text-emerald-400">
                        {n.last_deployed_sha256.slice(0, 8)}
                      </span>
                    ) : (
                      <span className="text-zinc-500">Not deployed</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function NodeDetailView({
  node,
  templates,
  files,
  onBack,
  onRefresh,
  notify,
}: {
  node: NodeRow;
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onBack: () => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [templateId, setTemplateId] = useState<string>(node.template_id ?? '');
  const [overrideBody, setOverrideBody] = useState<string>(node.override_body ?? '');
  const [varsJson, setVarsJson] = useState<string>(JSON.stringify(node.vars ?? {}, null, 2));
  const [attachedFiles, setAttachedFiles] = useState<string[]>(node.file_ids ?? []);
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [preview, setPreview] = useState<{
    rendered: string;
    unresolved_vars: string[];
    sha256: string;
  } | null>(null);
  const [deployOutput, setDeployOutput] = useState<DeployResult | null>(null);
  const [rotatedEnv, setRotatedEnv] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadExtra = useCallback(async () => {
    try {
      const [detail, revs] = await Promise.all([api.getNode(node.id), api.revisions(node.id)]);
      setAttachedFiles(detail.file_ids ?? []);
      setRevisions(revs);
      try {
        const rendered = await api.renderNode(node.id);
        setPreview(rendered);
      } catch {
        setPreview(null);
      }
    } catch (e) {
      notify('err', (e as Error).message);
    }
  }, [node.id, notify]);

  useEffect(() => {
    void loadExtra();
  }, [loadExtra]);

  const saveConfig = async () => {
    setBusy(true);
    try {
      const parsedVars = JSON.parse(varsJson || '{}');
      await api.updateNode(node.id, {
        template_id: templateId || null,
        override_body: overrideBody.trim() ? overrideBody : null,
        vars: parsedVars,
        file_ids: attachedFiles,
      });
      await onRefresh();
      await loadExtra();
      notify('ok', 'Node configuration saved');
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runValidate = async () => {
    setBusy(true);
    try {
      const res = await api.validateNode(node.id);
      setDeployOutput(res.result);
      notify(res.result.ok ? 'ok' : 'err', res.result.ok ? 'Remote raddy validate passed' : 'Validation failed');
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runDeploy = async () => {
    setBusy(true);
    try {
      const res = await api.deployNode(node.id);
      setDeployOutput(res.result);
      await onRefresh();
      await loadExtra();
      notify(
        res.ok ? 'ok' : 'err',
        res.ok
          ? `Deployed revision #${res.revision_num} & reloaded via SIGUSR1`
          : `Deploy failed (${res.result.rolled_back ? 'auto-rolled back' : res.result.stage})`,
      );
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const raddy = node.last_metrics?.raddy;
  const host = node.last_metrics?.host;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            ← Back
          </button>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-semibold">{node.name}</h1>
              <StatusBadge status={node.status} />
            </div>
            <div className="font-mono text-xs text-zinc-500">
              https://{node.host}:{node.agent_port} · {node.raddy_version ?? 'raddy unknown'}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            disabled={busy}
            onClick={async () => {
              try {
                await api.pollNode(node.id);
                await onRefresh();
                notify('ok', 'Polled node telemetry');
              } catch (e) {
                notify('err', (e as Error).message);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Poll
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              try {
                const res = await api.reloadNode(node.id);
                notify(res.ok ? 'ok' : 'err', res.ok ? 'SIGUSR1 reload succeeded' : (res.error ?? 'Reload failed'));
              } catch (e) {
                notify('err', (e as Error).message);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs hover:bg-zinc-800"
          >
            <Activity className="h-3.5 w-3.5" />
            SIGUSR1 Reload
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              try {
                const res = await api.rotateCert(node.id);
                setRotatedEnv(res.agent_env_snippet);
                notify('ok', 'New mTLS node certificate issued');
              } catch (e) {
                notify('err', (e as Error).message);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs hover:bg-zinc-800"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Rotate Cert
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              if (!confirm(`Delete node "${node.name}"?`)) return;
              await api.deleteNode(node.id);
              await onRefresh();
              onBack();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/15"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </button>
        </div>
      </div>

      {node.last_error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          Last poll error: {node.last_error}
        </div>
      )}

      {rotatedEnv && (
        <div className="rounded-lg border border-emerald-500/30 bg-zinc-900 p-3">
          <div className="mb-1 text-xs text-emerald-300">Updated /etc/raddy/agent.env:</div>
          <pre className="overflow-x-auto text-xs text-zinc-300">{rotatedEnv}</pre>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <MiniStat
          label="CPU / RAM"
          value={
            host?.cpu_usage_percent != null
              ? `${host.cpu_usage_percent.toFixed(0)}% · ${formatBytes(host.memory_used_bytes ?? 0)}`
              : '—'
          }
        />
        <MiniStat
          label="Active Conns"
          value={String(
            (raddy?.active_connections?.http ?? 0) +
              (raddy?.active_connections?.https ?? 0) +
              (raddy?.active_connections?.stream ?? 0) +
              (raddy?.active_connections?.websocket ?? 0),
          )}
        />
        <MiniStat
          label="Pool Streams / Conns"
          value={`${raddy?.pool?.active_streams ?? 0} / ${raddy?.pool?.active_conns ?? 0}`}
        />
        <MiniStat
          label="Pool Waiters / Errors"
          value={`${raddy?.pool?.waiters ?? 0} / ${raddy?.pool?.acquire_errors ?? 0}`}
        />
        <MiniStat
          label="Open FDs / Reloads"
          value={`${raddy?.open_fds ?? '—'} · ok ${raddy?.reloads?.ok ?? 0}`}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <h2 className="text-sm font-semibold">Configuration & Variables</h2>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Template</label>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
            >
              <option value="">None (use custom override below)</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.format})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              Node Variables (JSON — overrides template defaults)
            </label>
            <textarea
              rows={5}
              value={varsJson}
              onChange={(e) => setVarsJson(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              Custom Config Override (optional — leave empty to use Template)
            </label>
            <textarea
              rows={8}
              value={overrideBody}
              onChange={(e) => setOverrideBody(e.target.value)}
              placeholder="# Optional raw Raddyfile override for this node"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs"
            />
          </div>
          {files.length > 0 && (
            <div>
              <label className="mb-1.5 block text-xs text-zinc-400">Attached Managed Files</label>
              <div className="flex flex-wrap gap-2">
                {files.map((f) => {
                  const checked = attachedFiles.includes(f.id);
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() =>
                        setAttachedFiles((prev) =>
                          checked ? prev.filter((x) => x !== f.id) : [...prev, f.id],
                        )
                      }
                      className={`rounded-md border px-2.5 py-1 text-xs ${
                        checked
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-zinc-700 bg-zinc-950 text-zinc-400'
                      }`}
                    >
                      managed/{f.rel_path}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              disabled={busy}
              onClick={saveConfig}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-medium text-zinc-950 hover:bg-white disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
            <button
              disabled={busy}
              onClick={runValidate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              Validate on Node
            </button>
            <button
              disabled={busy}
              onClick={runDeploy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              Deploy & Reload
            </button>
          </div>
        </div>

        <div className="space-y-4">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Rendered Preview</h2>
              {preview && (
                <span className="font-mono text-[11px] text-zinc-500">
                  sha256: {preview.sha256.slice(0, 12)}
                </span>
              )}
            </div>
            {preview?.unresolved_vars.length ? (
              <div className="mb-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
                Unresolved variables: {preview.unresolved_vars.join(', ')}
              </div>
            ) : null}
            <pre className="max-h-72 overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-xs text-zinc-300">
              {preview?.rendered ?? 'Save a template or override to preview rendered config.'}
            </pre>
          </div>

          {deployOutput && (
            <div
              className={`rounded-xl border p-4 text-xs ${
                deployOutput.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-100'
              }`}
            >
              <div className="font-semibold">
                {deployOutput.dry_run ? 'Validate' : 'Deploy'} ({deployOutput.stage}):{' '}
                {deployOutput.ok ? 'SUCCESS' : 'FAILED'}
                {deployOutput.rolled_back && ' · ROLLED BACK'}
              </div>
              {(deployOutput.error || deployOutput.stderr || deployOutput.stdout) && (
                <pre className="mt-2 max-h-40 overflow-auto rounded bg-zinc-950/80 p-2 font-mono text-[11px]">
                  {[deployOutput.stdout, deployOutput.stderr, deployOutput.error]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              )}
            </div>
          )}

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <h2 className="mb-3 text-sm font-semibold">Revision History</h2>
            <div className="divide-y divide-zinc-800 text-xs">
              {revisions.length === 0 ? (
                <p className="text-zinc-500">No deployments yet.</p>
              ) : (
                revisions.map((r) => (
                  <div key={r.id} className="flex items-center justify-between py-2">
                    <div>
                      <span className="font-semibold">#{r.revision_num}</span>{' '}
                      <span className="font-mono text-zinc-500">{r.sha256.slice(0, 8)}</span>{' '}
                      <StatusBadge status={r.status} />
                      <div className="mt-0.5 text-[11px] text-zinc-500">
                        {r.created_by} · {new Date(r.created_at).toLocaleString()}
                      </div>
                    </div>
                    <button
                      disabled={busy}
                      onClick={async () => {
                        if (!confirm(`Roll back ${node.name} to revision #${r.revision_num}?`)) return;
                        setBusy(true);
                        try {
                          const res = await api.rollback(node.id, r.id);
                          setDeployOutput(res.result);
                          await onRefresh();
                          await loadExtra();
                          notify('ok', `Rolled back to #${r.revision_num}`);
                        } catch (e) {
                          notify('err', (e as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Rollback
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="text-[11px] text-zinc-500">{label}</div>
      <div className="mt-0.5 text-sm font-semibold text-zinc-100">{value}</div>
    </div>
  );
}

function TemplatesView({
  templates,
  onRefresh,
  notify,
}: {
  templates: TemplateRow[];
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [editing, setEditing] = useState<TemplateRow | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [format, setFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [body, setBody] = useState(
    `{\n\tmetrics_addr 127.0.0.1:9100\n\ttls_alpn_mode nginx\n\th2_keepalive_interval off\n\ttcp_keepalive 300s 30s 4\n}\n\nhttps://{{domain}} {\n\treverse_proxy {{upstream}}\n}\n`,
  );
  const [defaultsJson, setDefaultsJson] = useState(
    '{\n  "upstream": "h2c+unix//run/xray/xhttp.sock"\n}',
  );

  const selectForEdit = (t: TemplateRow) => {
    setEditing(t);
    setName(t.name);
    setDesc(t.description);
    setFormat(t.format);
    setBody(t.body);
    setDefaultsJson(JSON.stringify(t.default_vars ?? {}, null, 2));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        name,
        description: desc,
        format,
        body,
        default_vars: JSON.parse(defaultsJson || '{}'),
      };
      if (editing) {
        await api.updateTemplate(editing.id, payload);
        notify('ok', `Template "${name}" updated`);
      } else {
        await api.createTemplate(payload);
        notify('ok', `Template "${name}" created`);
      }
      setEditing(null);
      await onRefresh();
    } catch (err) {
      notify('err', (err as Error).message);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">Templates</h1>
          <button
            onClick={() => {
              setEditing(null);
              setName('');
              setDesc('');
            }}
            className="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs hover:bg-zinc-800"
          >
            New
          </button>
        </div>
        <div className="space-y-2">
          {templates.map((t) => (
            <div
              key={t.id}
              className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2"
            >
              <div className="flex items-center justify-between">
                <button
                  onClick={() => selectForEdit(t)}
                  className="text-left text-sm font-medium hover:text-emerald-300"
                >
                  {t.name}
                </button>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">
                  {t.format}
                </span>
              </div>
              {t.description && <p className="text-xs text-zinc-500">{t.description}</p>}
              <div className="flex gap-2">
                <button
                  onClick={async () => {
                    if (!confirm(`Rolling deploy "${t.name}" to all attached nodes?`)) return;
                    try {
                      const res = await api.deployTemplate(t.id);
                      const failed = res.results.filter((r) => !r.outcome.ok).length;
                      notify(
                        failed === 0 ? 'ok' : 'err',
                        `Deployed to ${res.deployed} node(s), ${failed} failed`,
                      );
                      await onRefresh();
                    } catch (e) {
                      notify('err', (e as Error).message);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded bg-emerald-600/20 px-2 py-1 text-xs text-emerald-300 hover:bg-emerald-600/30"
                >
                  <Upload className="h-3 w-3" />
                  Rolling Deploy
                </button>
                <button
                  onClick={async () => {
                    if (!confirm(`Delete template "${t.name}"?`)) return;
                    await api.deleteTemplate(t.id);
                    await onRefresh();
                  }}
                  className="rounded px-2 py-1 text-xs text-rose-400 hover:bg-rose-500/10"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <form
        onSubmit={save}
        className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:col-span-2"
      >
        <h2 className="text-sm font-semibold">
          {editing ? `Edit Template: ${editing.name}` : 'Create Template'}
        </h2>
        <div className="grid gap-3 md:grid-cols-3">
          <input
            placeholder="Template name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <input
            placeholder="Description"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as 'caddyfile' | 'json')}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          >
            <option value="caddyfile">Raddyfile (Caddyfile)</option>
            <option value="json">raddy.json</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-zinc-400">
            Template Body (use {'{{var}}'} for panel vars; single {'{client_ip}'} stays for Raddy)
          </label>
          <textarea
            rows={14}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            required
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs text-zinc-400">Default Variables (JSON)</label>
          <textarea
            rows={4}
            value={defaultsJson}
            onChange={(e) => setDefaultsJson(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs"
          />
        </div>
        <button className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500">
          <Save className="h-4 w-4" />
          {editing ? 'Update Template' : 'Create Template'}
        </button>
      </form>
    </div>
  );
}

function FilesView({
  files,
  onRefresh,
  notify,
}: {
  files: ManagedFileRow[];
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [name, setName] = useState('');
  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<ManagedFileRow['kind']>('cidr_list');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createFile({ name, rel_path: relPath, kind, content, is_secret: isSecret });
      setName('');
      setRelPath('');
      setContent('');
      setIsSecret(false);
      await onRefresh();
      notify('ok', 'Managed file saved');
    } catch (err) {
      notify('err', (err as Error).message);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-3">
        <h1 className="text-xl font-semibold">Managed Files</h1>
        <p className="text-xs text-zinc-400">
          Synced into <code>managed/&lt;rel_path&gt;</code> next to Raddyfile
        </p>
        <div className="space-y-2">
          {files.map((f) => (
            <div key={f.id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
              <div className="flex items-center justify-between">
                <div className="text-sm font-medium">{f.name}</div>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">
                  {f.kind}
                </span>
              </div>
              <div className="mt-1 font-mono text-xs text-emerald-400">managed/{f.rel_path}</div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500">
                <span>
                  {f.is_secret ? 'secret (0600)' : 'plain'} · {f.sha256.slice(0, 8)}
                </span>
                <button
                  onClick={async () => {
                    if (!confirm(`Delete file "${f.name}"?`)) return;
                    await api.deleteFile(f.id);
                    await onRefresh();
                  }}
                  className="text-rose-400 hover:underline"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <form
        onSubmit={create}
        className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:col-span-2"
      >
        <h2 className="text-sm font-semibold">Add Managed File</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <input
            placeholder="Name (e.g. RU Mobile CIDRs)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <input
            placeholder="Relative path (e.g. cidrs/mobile.txt)"
            value={relPath}
            onChange={(e) => setRelPath(e.target.value)}
            required
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          />
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as ManagedFileRow['kind'])}
            className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm"
          >
            <option value="cidr_list">CIDR list (remote_ip_file)</option>
            <option value="waf_rules">WAF rules (.conf)</option>
            <option value="tls_cert">TLS Certificate (PEM)</option>
            <option value="tls_key">TLS Private Key (PEM)</option>
            <option value="snippet">Caddyfile Snippet</option>
          </select>
        </div>
        <textarea
          rows={10}
          placeholder="File content..."
          value={content}
          onChange={(e) => setContent(e.target.value)}
          required
          className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs"
        />
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={isSecret}
            onChange={(e) => setIsSecret(e.target.checked)}
          />
          Secret file (write with mode 0600 on nodes & mask in panel UI)
        </label>
        <button className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500">
          <Save className="h-4 w-4" />
          Save File
        </button>
      </form>
    </div>
  );
}

function AuditView({ audit }: { audit: AuditRow[] }) {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Audit Log</h1>
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/50">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-zinc-800 bg-zinc-900 text-zinc-400">
            <tr>
              <th className="px-4 py-2.5">Time</th>
              <th className="px-4 py-2.5">Actor</th>
              <th className="px-4 py-2.5">Action</th>
              <th className="px-4 py-2.5">Target</th>
              <th className="px-4 py-2.5">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/80">
            {audit.map((a) => (
              <tr key={a.id}>
                <td className="px-4 py-2 text-zinc-400">
                  {new Date(a.created_at).toLocaleString()}
                </td>
                <td className="px-4 py-2 font-medium">{a.actor}</td>
                <td className="px-4 py-2 font-mono text-emerald-300">{a.action}</td>
                <td className="px-4 py-2 text-zinc-400">
                  {a.target_type}:{a.target_id.slice(0, 8)}
                </td>
                <td className="px-4 py-2 font-mono text-zinc-500">
                  {JSON.stringify(a.details)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
