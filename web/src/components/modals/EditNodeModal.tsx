import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Eye,
  HardDrive,
  History,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  Save,
  Server,
  Trash2,
  Upload,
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
  Modal,
  OverlayHeader,
  ProgressBar,
  StatusBadge,
  btnDangerCls,
  btnGhostCls,
  btnPrimaryCls,
  btnSoftCls,
  formatUptime,
  inputCls,
} from '../ui';

export function EditNodeModal({
  node,
  templates,
  files,
  onClose,
  onOpenRevisions,
  onRefresh,
  notify,
}: {
  node: NodeRow | null;
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onClose: () => void;
  onOpenRevisions: (node: NodeRow) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [overrideBody, setOverrideBody] = useState('');
  const [showOverride, setShowOverride] = useState(false);
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);

  const [showPreview, setShowPreview] = useState(false);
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
            ? `Saved & deployed revision #${res.revision_num}`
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

  const h = node.last_metrics?.host;
  const r = node.last_metrics?.raddy;
  const cpu = h?.cpu_usage_percent ?? 0;
  const memUsed = h?.memory_used_bytes ?? 0;
  const memTotal = h?.memory_total_bytes ?? 0;
  const memPct = memTotal > 0 ? (memUsed / memTotal) * 100 : 0;
  const conns =
    (r?.active_connections?.http ?? 0) +
    (r?.active_connections?.https ?? 0) +
    (r?.active_connections?.stream ?? 0) +
    (r?.active_connections?.websocket ?? 0);

  return (
    <Modal
      open={Boolean(node)}
      onClose={onClose}
      size="xl"
      header={
        <OverlayHeader
          icon={<Server className="h-4 w-4" />}
          tone={node.status === 'online' ? 'emerald' : node.status === 'offline' ? 'rose' : 'amber'}
          title={node.name}
          subtitle={`${node.host}:${node.agent_port} · ${node.raddy_version ?? 'raddy unknown'}`}
          badge={<StatusBadge status={node.status} />}
        />
      }
      footer={
        <>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              if (!confirm(`Delete node "${node.name}"?`)) return;
              setBusy(true);
              try {
                await api.deleteNode(node.id);
                await onRefresh();
                notify('ok', `Node "${node.name}" deleted`);
                onClose();
              } catch (e) {
                notify('err', (e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
            className={btnDangerCls}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </button>

          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className={btnGhostCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave(false)}
              className={btnSoftCls}
            >
              <Save className="h-3.5 w-3.5" />
              Save
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave(true)}
              className={btnPrimaryCls}
            >
              <Upload className="h-3.5 w-3.5" />
              Save & Deploy
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-5">
        {/* Top System & Quick Actions Strip (like NodeSystemCard + NodeDetailsCard in Remnawave) */}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-white/[0.06] bg-[#0c1018] p-3.5">
            <div className="mb-2.5 flex items-center justify-between text-[11px] text-slate-400">
              <span className="font-medium text-slate-300">System & Proxy</span>
              <span className="font-mono text-slate-500">
                up {formatUptime(h?.host_uptime_secs)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 text-slate-500">
                    <Cpu className="h-3 w-3" /> CPU
                  </span>
                  <span className="font-mono text-slate-200 tabular-nums">
                    {h?.cpu_usage_percent != null ? `${cpu.toFixed(0)}%` : '—'}
                  </span>
                </div>
                <ProgressBar value={cpu} tone="auto" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1 text-slate-500">
                    <HardDrive className="h-3 w-3" /> RAM
                  </span>
                  <span className="font-mono text-slate-200 tabular-nums">
                    {memTotal > 0 ? `${memPct.toFixed(0)}%` : '—'}
                  </span>
                </div>
                <ProgressBar value={memPct} tone="auto" />
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-3 text-[11px] text-slate-400 tabular-nums">
              <span>{conns} conns</span>
              <span className="text-slate-600">·</span>
              <span>{r?.pool?.active_streams ?? 0} streams</span>
              <span className="text-slate-600">·</span>
              <span>{r?.open_fds ?? '—'} fds</span>
              <span className="text-slate-600">·</span>
              <span>{formatBytes(memUsed)}</span>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-xl border border-white/[0.06] bg-[#0c1018] p-3.5">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-300">Quick Actions</span>
              <span className="font-mono text-slate-500">
                sha {node.active_config_sha256?.slice(0, 8) ?? '—'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={handleValidate}
                className={`${btnGhostCls} px-2.5 py-1.5 text-[11px]`}
              >
                <Play className="h-3 w-3 text-sky-400" />
                Validate
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  try {
                    const res = await api.reloadNode(node.id);
                    notify(
                      res.ok ? 'ok' : 'err',
                      res.ok ? 'SIGUSR1 reload succeeded' : (res.error ?? 'Reload failed'),
                    );
                  } catch (e) {
                    notify('err', (e as Error).message);
                  }
                }}
                className={`${btnGhostCls} px-2.5 py-1.5 text-[11px]`}
              >
                <Activity className="h-3 w-3 text-emerald-400" />
                Reload
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  try {
                    await api.pollNode(node.id);
                    await onRefresh();
                    notify('ok', 'Telemetry polled');
                  } catch (e) {
                    notify('err', (e as Error).message);
                  }
                }}
                className={`${btnGhostCls} px-2.5 py-1.5 text-[11px]`}
              >
                <RefreshCw className="h-3 w-3" />
                Poll
              </button>
              <button
                type="button"
                onClick={() => onOpenRevisions(node)}
                className={`${btnGhostCls} px-2.5 py-1.5 text-[11px]`}
              >
                <History className="h-3 w-3" />
                Revisions
              </button>
              <button
                type="button"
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
                className={`${btnGhostCls} px-2.5 py-1.5 text-[11px]`}
              >
                <KeyRound className="h-3 w-3 text-amber-400" />
                Rotate Cert
              </button>
            </div>
          </div>
        </div>

        {/* Alerts / Outputs */}
        {node.last_error && (
          <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            Last error: {node.last_error}
          </div>
        )}

        {rotatedEnv && (
          <CopyBox
            label="Rotated /etc/raddy/agent.env (replace on node & restart raddy-agent)"
            value={rotatedEnv}
            onCopy={() => notify('ok', 'Copied updated agent.env')}
          />
        )}

        {deployOutput && (
          <div
            className={`rounded-xl border p-3 text-xs ${
              deployOutput.ok
                ? 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-200'
                : 'border-rose-500/25 bg-rose-500/[0.08] text-rose-200'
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
              <pre className="mt-2 max-h-32 overflow-auto rounded-lg bg-black/40 p-2 font-mono text-[11px]">
                {[deployOutput.stdout, deployOutput.stderr, deployOutput.error]
                  .filter(Boolean)
                  .join('\n')}
              </pre>
            )}
          </div>
        )}

        {/* Section 1: Connection */}
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">Name</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Region</label>
            <input
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              placeholder="DE"
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Port</label>
            <input
              type="number"
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">Address</label>
            <input
              value={host}
              onChange={(e) => setHost(e.target.value)}
              className={`${inputCls} font-mono`}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-400">Config Profile</label>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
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
        </div>

        {/* Section 2: Node Variables */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="text-xs font-medium text-slate-300">Variables</label>
            <button
              type="button"
              onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:text-sky-300"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Variable
            </button>
          </div>
          {varsList.length === 0 ? (
            <p className="text-xs text-slate-500">Using Config Profile defaults.</p>
          ) : (
            <div className="space-y-2">
              {varsList.map((row, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    placeholder="key"
                    value={row.key}
                    onChange={(e) =>
                      setVarsList((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                      )
                    }
                    className={`${inputCls} max-w-[200px] font-mono text-xs`}
                  />
                  <input
                    placeholder="value"
                    value={row.value}
                    onChange={(e) =>
                      setVarsList((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                      )
                    }
                    className={`${inputCls} font-mono text-xs`}
                  />
                  <button
                    type="button"
                    onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-rose-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Section 3: Managed Files */}
        {files.length > 0 && (
          <div>
            <label className="mb-2 block text-xs font-medium text-slate-300">Attached Files</label>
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
                    className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                      active
                        ? 'border-sky-500/40 bg-sky-500/12 text-sky-300'
                        : 'border-white/[0.08] bg-[#0c1018] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    managed/{f.rel_path}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Section 4: Collapsible Override & Rendered Preview */}
        <div className="flex flex-wrap items-center gap-4 border-t border-white/[0.06] pt-3">
          <button
            type="button"
            onClick={() => setShowOverride((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition ${showOverride ? 'rotate-180' : ''}`}
            />
            Custom Override
            {overrideBody.trim() && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                active
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowPreview((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-400 hover:text-sky-300"
          >
            <Eye className="h-3.5 w-3.5" />
            {showPreview ? 'Hide Rendered Preview' : 'Rendered Preview'}
          </button>
        </div>

        {showOverride && (
          <textarea
            rows={8}
            value={overrideBody}
            onChange={(e) => setOverrideBody(e.target.value)}
            placeholder="# Optional raw Raddyfile override for this node"
            spellCheck={false}
            className={`${inputCls} font-mono text-xs leading-relaxed`}
          />
        )}

        {showPreview && (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0e16] p-3.5">
            {preview?.unresolved_vars.length ? (
              <div className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                Unresolved variables: {preview.unresolved_vars.join(', ')}
              </div>
            ) : null}
            <pre className="max-h-60 overflow-auto font-mono text-[11px] leading-relaxed text-slate-300">
              {preview?.rendered ?? 'Save configuration to render preview.'}
            </pre>
          </div>
        )}
      </div>
    </Modal>
  );
}
