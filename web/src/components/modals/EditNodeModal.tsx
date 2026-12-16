import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  FileCode2,
  FolderKey,
  Globe,
  History,
  KeyRound,
  MoreHorizontal,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  Server,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import {
  api,
  formatBytes,
  type DeployResult,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../../api';
import {
  CopyBox,
  IconSquareBtn,
  Modal,
  OverlayHeader,
  ProgressBar,
  btnGhostCls,
  btnPrimaryCls,
  formatShortUptime,
  formatUptime,
  inputCls,
} from '../ui';

export function EditNodeModal({
  node,
  templates,
  files,
  onClose,
  onOpenRevisions,
  onOpenProfileEditor,
  onRefresh,
  notify,
}: {
  node: NodeRow | null;
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onClose: () => void;
  onOpenRevisions: (node: NodeRow) => void;
  onOpenProfileEditor: (profileId: string) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [overrideBody, setOverrideBody] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);

  const [editingProfileSelect, setEditingProfileSelect] = useState(false);
  const [showOverride, setShowOverride] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const [preview, setPreview] = useState<{
    rendered: string;
    unresolved_vars: string[];
    sha256: string;
  } | null>(null);
  const [deployOutput, setDeployOutput] = useState<DeployResult | null>(null);
  const [rotatedEnv, setRotatedEnv] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDetail = useCallback(
    async (nodeId: string) => {
      try {
        const detail = await api.getNode(nodeId);
        setName(detail.name);
        setHost(detail.host);
        setPort(detail.agent_port);
        setRegion(detail.region ?? '');
        setTemplateId(detail.template_id ?? '');
        setOverrideBody(detail.override_body ?? '');
        setShowOverride(Boolean(detail.override_body?.trim()));
        setVarsList(
          Object.entries(detail.vars ?? {}).map(([key, value]) => ({
            key,
            value: typeof value === 'string' ? value : JSON.stringify(value),
          })),
        );
        setAttachedFiles(detail.file_ids ?? []);
        try {
          setPreview(await api.renderNode(nodeId));
        } catch {
          setPreview(null);
        }
      } catch (e) {
        notify('err', (e as Error).message);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (node) {
      setDeployOutput(null);
      setRotatedEnv(null);
      setShowPreview(false);
      setEditingProfileSelect(false);
      setMoreOpen(false);
      void loadDetail(node.id);
    }
  }, [node, loadDetail]);

  if (!node) return null;

  const buildPayload = () => {
    const vars: Record<string, string> = {};
    for (const row of varsList) {
      if (row.key.trim()) vars[row.key.trim()] = row.value;
    }
    return {
      name: name.trim(),
      host: host.trim(),
      agent_port: Number(port),
      region: region.trim(),
      template_id: templateId || null,
      override_body: overrideBody.trim() ? overrideBody : null,
      vars,
      file_ids: attachedFiles,
    };
  };

  const handleSave = async (alsoDeploy = false) => {
    setBusy(true);
    try {
      await api.updateNode(node.id, buildPayload());
      if (alsoDeploy) {
        const res = await api.deployNode(node.id);
        setDeployOutput(res.result);
        notify(
          res.ok ? 'ok' : 'err',
          res.ok
            ? `Saved & deployed rev #${res.revision_num}`
            : `Deploy failed (${res.result.rolled_back ? 'auto-rolled back' : res.result.stage})`,
        );
      } else {
        notify('ok', `Node "${name.trim()}" saved`);
      }
      await onRefresh();
      await loadDetail(node.id);
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    setBusy(true);
    try {
      await api.updateNode(node.id, buildPayload());
      const res = await api.validateNode(node.id);
      setDeployOutput(res.result);
      notify(
        res.result.ok ? 'ok' : 'err',
        res.result.ok ? 'Remote raddy validate passed' : 'Validation failed',
      );
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleReload = async () => {
    setBusy(true);
    try {
      const res = await api.reloadNode(node.id);
      notify(
        res.ok ? 'ok' : 'err',
        res.ok ? 'SIGUSR1 reload succeeded' : (res.error ?? 'Reload failed'),
      );
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const h = node.last_metrics?.host;
  const r = node.last_metrics?.raddy;
  const cpu = h?.cpu_usage_percent ?? 0;
  const memUsed = h?.memory_used_bytes ?? 0;
  const memTotal = h?.memory_total_bytes ?? 0;
  const memPct = memTotal > 0 ? Math.round((memUsed / memTotal) * 100) : 0;
  const conns =
    (r?.active_connections?.http ?? 0) +
    (r?.active_connections?.https ?? 0) +
    (r?.active_connections?.stream ?? 0) +
    (r?.active_connections?.websocket ?? 0);
  const trafficTotal = (r?.stream?.bytes_in ?? 0) + (r?.stream?.bytes_out ?? 0);
  const activeProfile = templates.find((t) => t.id === templateId);

  return (
    <Modal
      open={Boolean(node)}
      onClose={onClose}
      size="2xl"
      header={
        <OverlayHeader
          icon={<Cpu className="h-4 w-4" />}
          tone={node.status === 'online' ? 'teal' : node.status === 'offline' ? 'rose' : 'amber'}
          title={node.name}
          extra={
            <div className="flex items-center gap-1.5">
              {node.region && (
                <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-zinc-200">
                  {node.region}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(node.id);
                  notify('ok', 'Copied node UUID');
                }}
                className="text-zinc-500 hover:text-zinc-200"
                title="Copy UUID"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          }
        />
      }
      footer={
        <>
          <div className="text-[11px] font-mono text-zinc-500">
            sha {node.active_config_sha256?.slice(0, 12) ?? 'not deployed'}
          </div>

          <div className="flex items-center gap-2">
            {/* More actions dropdown (exact Screenshot 2 footer style) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                className={btnGhostCls}
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
                More actions
              </button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setMoreOpen(false)} />
                  <div className="absolute bottom-full right-0 z-40 mb-1.5 w-52 overflow-hidden rounded-xl border border-white/[0.09] bg-[#1a1f27] p-1 shadow-xl shadow-black/80">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        void handleSave(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-teal-300 hover:bg-teal-500/12"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Save & Deploy Config
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setShowPreview((v) => !v);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/[0.06]"
                    >
                      <Eye className="h-3.5 w-3.5 text-zinc-400" />
                      {showPreview ? 'Hide Rendered Config' : 'View Rendered Config'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setShowOverride((v) => !v);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-zinc-200 hover:bg-white/[0.06]"
                    >
                      <Code2 className="h-3.5 w-3.5 text-zinc-400" />
                      {showOverride ? 'Hide Custom Override' : 'Custom Config Override'}
                    </button>
                    <div className="my-1 border-t border-white/[0.07]" />
                    <button
                      type="button"
                      onClick={async () => {
                        setMoreOpen(false);
                        if (!confirm(`Delete node "${node.name}"?`)) return;
                        await api.deleteNode(node.id);
                        await onRefresh();
                        notify('ok', `Node "${node.name}" deleted`);
                        onClose();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/12"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Node
                    </button>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave(false)}
              className={btnPrimaryCls}
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
          </div>
        </>
      }
    >
      {/* Inline Outputs if triggered */}
      <div className="space-y-3">
        {node.last_error && (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
            {node.last_error}
          </div>
        )}

        {rotatedEnv && (
          <CopyBox
            label="Rotated /etc/raddy/agent.env (shown once)"
            value={rotatedEnv}
            onCopy={() => notify('ok', 'Copied updated agent.env')}
          />
        )}

        {deployOutput && (
          <div
            className={`rounded-lg border p-3 text-xs ${
              deployOutput.ok
                ? 'border-teal-500/30 bg-teal-500/10 text-teal-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            <div className="flex items-center justify-between font-medium">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {deployOutput.dry_run ? 'Validate' : 'Deploy'} ({deployOutput.stage}):{' '}
                {deployOutput.ok ? 'Passed' : 'Failed'}
                {deployOutput.rolled_back && ' · Auto-rolled back'}
              </span>
              <button onClick={() => setDeployOutput(null)} className="opacity-70 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {(deployOutput.stdout || deployOutput.stderr || deployOutput.error) && (
              <pre className="mt-2 max-h-28 overflow-auto rounded bg-black/40 p-2 font-mono text-[11px]">
                {[deployOutput.stdout, deployOutput.stderr, deployOutput.error]
                  .filter(Boolean)
                  .join('\n')}
              </pre>
            )}
          </div>
        )}

        {/* Exact 2-Column Remnawave Grid (Screenshot 2) */}
        <div className="grid gap-4 lg:grid-cols-2">
          {/* LEFT COLUMN: Details + Vitals */}
          <div className="space-y-4">
            {/* Details Card */}
            <div className="space-y-3.5 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-lg border ${
                      node.status === 'online'
                        ? 'border-teal-500/30 bg-teal-500/12 text-teal-400'
                        : 'border-rose-500/30 bg-rose-500/12 text-rose-400'
                    }`}
                  >
                    <Wifi className="h-4 w-4" />
                  </span>
                  <span className="text-sm font-semibold text-zinc-100">Details</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md border border-teal-500/25 bg-teal-500/10 px-2 py-1 font-mono text-[11px] font-medium uppercase text-teal-300">
                    <Sparkles className="h-3 w-3" />
                    {formatShortUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}
                  </span>
                  <IconSquareBtn
                    size="sm"
                    tone="rose"
                    title="Reload Raddy (SIGUSR1)"
                    disabled={busy}
                    onClick={() => void handleReload()}
                    icon={<Power className="h-3.5 w-3.5" />}
                  />
                </div>
              </div>

              {/* Row of colorful square action buttons (Screenshot 2 signature!) */}
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <IconSquareBtn
                  size="sm"
                  tone={showPreview ? 'teal' : 'gray'}
                  title="Preview rendered config"
                  onClick={() => setShowPreview((v) => !v)}
                  icon={<span className="font-mono text-[10px] font-bold">CFG</span>}
                />
                <IconSquareBtn
                  size="sm"
                  tone="sky"
                  title="Validate config on node"
                  disabled={busy}
                  onClick={() => void handleValidate()}
                  icon={<Play className="h-3.5 w-3.5" />}
                />
                <IconSquareBtn
                  size="sm"
                  tone="teal"
                  title="Deploy config to node"
                  disabled={busy}
                  onClick={() => void handleSave(true)}
                  icon={<Upload className="h-3.5 w-3.5" />}
                />
                <IconSquareBtn
                  size="sm"
                  tone="violet"
                  title="Revision history & rollback"
                  onClick={() => onOpenRevisions(node)}
                  icon={<History className="h-3.5 w-3.5" />}
                />
                <IconSquareBtn
                  size="sm"
                  tone="blue"
                  title="Poll telemetry now"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      await api.pollNode(node.id);
                      await onRefresh();
                      notify('ok', 'Telemetry updated');
                    } catch (e) {
                      notify('err', (e as Error).message);
                    }
                  }}
                  icon={<RefreshCw className="h-3.5 w-3.5" />}
                />
                <IconSquareBtn
                  size="sm"
                  tone="amber"
                  title="Rotate mTLS certificate"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      const res = await api.rotateCert(node.id);
                      setRotatedEnv(res.agent_env_snippet);
                      notify('ok', 'New mTLS cert issued');
                    } catch (e) {
                      notify('err', (e as Error).message);
                    }
                  }}
                  icon={<KeyRound className="h-3.5 w-3.5" />}
                />
              </div>

              {/* Traffic Progress */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between font-mono text-xs text-zinc-200 tabular-nums">
                  <span>{formatBytes(trafficTotal)}</span>
                  <span className="text-zinc-500">∞</span>
                </div>
                <ProgressBar value={node.status === 'online' ? 100 : 0} tone="teal" height="h-1.5" />
              </div>

              {/* 3 Stat Tiles (Connections / Raddy Version / Agent Version) */}
              <div className="grid grid-cols-3 gap-2">
                <div className="flex items-center justify-center gap-1.5 rounded-lg border border-teal-500/20 bg-teal-500/[0.07] px-2 py-2 font-mono text-xs text-teal-300 tabular-nums">
                  <Users className="h-3.5 w-3.5" />
                  {conns}
                </div>
                <div className="flex items-center justify-center gap-1 rounded-lg border border-violet-500/20 bg-violet-500/[0.08] px-2 py-2 font-mono text-[11px] text-violet-300 truncate">
                  <Sparkles className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {node.raddy_version?.replace(/^raddy\s+/i, '') ?? '—'}
                  </span>
                </div>
                <div className="flex items-center justify-center gap-1 rounded-lg border border-blue-500/20 bg-blue-500/[0.08] px-2 py-2 font-mono text-[11px] text-blue-300">
                  <Activity className="h-3 w-3 shrink-0" />
                  {node.agent_version ?? '—'}
                </div>
              </div>
            </div>

            {/* Vitals Card */}
            <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-blue-500/25 bg-blue-500/12 text-blue-400">
                  <Server className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-zinc-100">Vitals</div>
                  <div className="truncate font-mono text-[10px] text-zinc-500">{node.id}</div>
                </div>
              </div>

              <div className="space-y-3 pt-1">
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">Country / Region</label>
                  <input
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    placeholder="DE, NL, local..."
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">
                    Internal name <span className="text-rose-400">*</span>
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={inputCls}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs text-zinc-400">
                      Address <span className="text-rose-400">*</span>
                    </label>
                    <input
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">
                      Agent Port <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      value={port}
                      onChange={(e) => setPort(Number(e.target.value))}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: System Info + Core Configuration + Variables & Files */}
          <div className="space-y-4">
            {/* System Info Card (exact Screenshot 2 blocks!) */}
            <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-violet-500/25 bg-violet-500/12 text-violet-400">
                    <Cpu className="h-4 w-4" />
                  </span>
                  <span className="text-sm font-semibold text-zinc-100">System info</span>
                </div>
                <div className="flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase">
                  <span className="rounded border border-violet-500/25 bg-violet-500/12 px-2 py-0.5 text-violet-300">
                    LINUX
                  </span>
                  <span className="rounded border border-teal-500/25 bg-teal-500/12 px-2 py-0.5 text-teal-300">
                    {formatUptime(h?.host_uptime_secs)}
                  </span>
                </div>
              </div>

              {/* MEMORY sub-block */}
              <div className="space-y-1.5 rounded-lg border border-white/[0.06] bg-[#14171e] p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Memory
                </div>
                <div className="font-mono text-xs font-medium text-zinc-200 tabular-nums">
                  {memTotal > 0
                    ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)} (${memPct}%)`
                    : 'No memory telemetry'}
                </div>
                <ProgressBar value={memPct} tone="auto" height="h-1.5" />
              </div>

              {/* PROXY / POOL sub-block (like INTERFACE in Screenshot 2) */}
              <div className="rounded-lg border border-sky-500/15 bg-sky-500/[0.04] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Proxy & Pool
                  </span>
                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                    H2C
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 font-mono text-xs tabular-nums">
                  <div>
                    <div className="text-[10px] text-teal-400">↓ INGRESS / STREAMS</div>
                    <div className="mt-0.5 font-semibold text-zinc-100">
                      {r?.pool?.active_streams ?? 0} active
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      Total: {formatBytes(r?.stream?.bytes_in ?? 0)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-sky-400">↑ EGRESS / CONNS</div>
                    <div className="mt-0.5 font-semibold text-zinc-100">
                      {r?.pool?.active_conns ?? 0} pool · {r?.pool?.waiters ?? 0} wait
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      Total: {formatBytes(r?.stream?.bytes_out ?? 0)}
                    </div>
                  </div>
                </div>
              </div>

              {/* SYSTEM sub-block */}
              <div className="rounded-lg border border-violet-500/15 bg-violet-500/[0.04] p-3 font-mono text-xs">
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  System
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <div className="text-[10px] text-zinc-500">CPU / Load 1m</div>
                    <div className="text-zinc-200 tabular-nums">
                      {h?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'} ·{' '}
                      {h?.load_avg_1m != null ? h.load_avg_1m.toFixed(2) : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-zinc-500">FDs / Reloads</div>
                    <div className="text-zinc-200 tabular-nums">
                      {r?.open_fds ?? '—'} fds · {r?.reloads?.ok ?? 0} ok
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Core Configuration Card (exact Screenshot 2 block!) */}
            <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-teal-500/25 bg-teal-500/12 text-teal-400">
                  <Sparkles className="h-4 w-4" />
                </span>
                <span className="text-sm font-semibold text-zinc-100">Core configuration</span>
              </div>

              {editingProfileSelect ? (
                <div className="space-y-2">
                  <select
                    value={templateId}
                    onChange={(e) => {
                      setTemplateId(e.target.value);
                      setEditingProfileSelect(false);
                    }}
                    className={inputCls}
                  >
                    <option value="">None (use custom override)</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.format})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#14171e] px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-sky-500/25 bg-sky-500/12 text-sky-400">
                      <FileCode2 className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-zinc-100">
                        {activeProfile?.name ?? 'Custom override'}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-500">
                        {activeProfile?.format === 'json' ? 'raddy.json' : 'Raddyfile'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="rounded border border-teal-500/25 bg-teal-500/10 px-1.5 py-0.5 font-mono text-[10px] text-teal-300">
                      {varsList.length} vars
                    </span>
                    {activeProfile && (
                      <IconSquareBtn
                        size="sm"
                        tone="gray"
                        title="Open profile in editor"
                        onClick={() => onOpenProfileEditor(activeProfile.id)}
                        icon={<ExternalLink className="h-3 w-3" />}
                      />
                    )}
                    <IconSquareBtn
                      size="sm"
                      tone="gray"
                      title="Change Config Profile"
                      onClick={() => setEditingProfileSelect(true)}
                      icon={<Code2 className="h-3 w-3" />}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Variables & Files Card (like IP addresses [+] in Screenshot 2) */}
            <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/25 bg-sky-500/12 text-sky-400">
                    <Globe className="h-4 w-4" />
                  </span>
                  <span className="text-sm font-semibold text-zinc-100">Variables & Files</span>
                </div>
                <IconSquareBtn
                  size="sm"
                  tone="sky"
                  title="Add variable"
                  onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                  icon={<Plus className="h-3.5 w-3.5" />}
                />
              </div>

              {varsList.length === 0 ? (
                <p className="text-xs text-zinc-500">Inheriting default profile variables.</p>
              ) : (
                <div className="space-y-1.5">
                  {varsList.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        placeholder="key"
                        value={row.key}
                        onChange={(e) =>
                          setVarsList((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                          )
                        }
                        className={`${inputCls} w-2/5 px-2.5 py-1.5 font-mono text-xs`}
                      />
                      <input
                        placeholder="value"
                        value={row.value}
                        onChange={(e) =>
                          setVarsList((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                          )
                        }
                        className={`${inputCls} flex-1 px-2.5 py-1.5 font-mono text-xs`}
                      />
                      <button
                        type="button"
                        onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                        className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-300"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {files.length > 0 && (
                <div className="border-t border-white/[0.06] pt-2.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <FolderKey className="h-3 w-3" />
                    Attached Managed Files
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {files.map((f) => {
                      const active = attachedFiles.includes(f.id);
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() =>
                            setAttachedFiles((prev) =>
                              active ? prev.filter((x) => x !== f.id) : [...prev, f.id],
                            )
                          }
                          className={`rounded-md border px-2 py-1 font-mono text-[11px] transition ${
                            active
                              ? 'border-teal-500/35 bg-teal-500/12 text-teal-300'
                              : 'border-white/[0.08] bg-[#14171e] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          managed/{f.rel_path}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Optional Rendered Preview / Custom Override panels */}
        {showOverride && (
          <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-zinc-200">Custom Config Override</span>
              <button
                type="button"
                onClick={() => setShowOverride(false)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <textarea
              rows={8}
              value={overrideBody}
              onChange={(e) => setOverrideBody(e.target.value)}
              placeholder="# Leave empty to inherit Config Profile"
              spellCheck={false}
              className={`${inputCls} font-mono text-xs leading-relaxed`}
            />
          </div>
        )}

        {showPreview && (
          <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#12151b] p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-zinc-200">Rendered Config Preview</span>
              <button
                type="button"
                onClick={() => setShowPreview(false)}
                className="text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {preview?.unresolved_vars.length ? (
              <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                Unresolved variables: {preview.unresolved_vars.join(', ')}
              </div>
            ) : null}
            <pre className="max-h-64 overflow-auto font-mono text-[11px] leading-relaxed text-zinc-300">
              {preview?.rendered ?? 'Save configuration to render preview.'}
            </pre>
          </div>
        )}
      </div>
    </Modal>
  );
}
