import { useCallback, useEffect, useState } from 'react';
import {
  Code2,
  ExternalLink,
  Eye,
  History,
  KeyRound,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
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
  IconBtn,
  Modal,
  ProgressBar,
  StatusBadge,
  btnGhostCls,
  btnPrimaryCls,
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

  const [changingProfile, setChangingProfile] = useState(false);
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
      setChangingProfile(false);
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
  const activeProfile = templates.find((t) => t.id === templateId);

  return (
    <Modal
      open={Boolean(node)}
      onClose={onClose}
      size="2xl"
      title={node.name}
      subtitle={`${node.host}:${node.agent_port} · ${node.id}`}
      headerExtra={<StatusBadge status={node.status} />}
      footer={
        <>
          <div className="flex items-center gap-1.5">
            <IconBtn
              size="sm"
              title="Validate config on node"
              disabled={busy}
              onClick={() => void handleValidate()}
              icon={<Play className="h-3.5 w-3.5" />}
            />
            <IconBtn
              size="sm"
              title="Reload Raddy (SIGUSR1)"
              disabled={busy}
              onClick={() => void handleReload()}
              icon={<RotateCw className="h-3.5 w-3.5" />}
            />
            <IconBtn
              size="sm"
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
            <IconBtn
              size="sm"
              title="Revisions & Rollback"
              onClick={() => onOpenRevisions(node)}
              icon={<History className="h-3.5 w-3.5" />}
            />
            <IconBtn
              size="sm"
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

          <div className="flex items-center gap-2">
            <div className="relative">
              <button type="button" onClick={() => setMoreOpen((v) => !v)} className={btnGhostCls}>
                <MoreHorizontal className="h-3.5 w-3.5" />
                More
              </button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setMoreOpen(false)} />
                  <div className="absolute bottom-full right-0 z-40 mb-1.5 w-48 overflow-hidden rounded-lg border border-[#2a2f3a] bg-[#181b22] p-1 shadow-xl shadow-black/75">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setShowPreview((v) => !v);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-[#222630]"
                    >
                      <Eye className="h-3.5 w-3.5 text-zinc-400" />
                      {showPreview ? 'Hide Preview' : 'Rendered Preview'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setShowOverride((v) => !v);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-[#222630]"
                    >
                      <Code2 className="h-3.5 w-3.5 text-zinc-400" />
                      {showOverride ? 'Hide Override' : 'Custom Override'}
                    </button>
                    <div className="my-1 border-t border-[#242832]" />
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
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-rose-400 hover:bg-rose-500/10"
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
              className={btnGhostCls}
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
              Deploy
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-4">
        {node.last_error && (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {node.last_error}
          </div>
        )}

        {rotatedEnv && (
          <CopyBox
            label="Rotated /etc/raddy/agent.env (shown once)"
            value={rotatedEnv}
            onCopy={() => notify('ok', 'Copied agent.env')}
          />
        )}

        {deployOutput && (
          <div
            className={`rounded-lg border p-3 text-xs ${
              deployOutput.ok
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
            }`}
          >
            <div className="flex items-center justify-between font-medium">
              <span>
                {deployOutput.dry_run ? 'Validate' : 'Deploy'} ({deployOutput.stage}):{' '}
                {deployOutput.ok ? 'Passed' : 'Failed'}
                {deployOutput.rolled_back && ' · Rolled back'}
              </span>
              <button onClick={() => setDeployOutput(null)} className="opacity-70 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {(deployOutput.stdout || deployOutput.stderr || deployOutput.error) && (
              <pre className="mt-2 max-h-28 overflow-auto rounded bg-black/40 p-2 font-mono text-[11px] text-zinc-200">
                {[deployOutput.stdout, deployOutput.stderr, deployOutput.error]
                  .filter(Boolean)
                  .join('\n')}
              </pre>
            )}
          </div>
        )}

        {/* Clean 2-Column Layout — flat sections, zero nested rainbow boxes */}
        <div className="grid gap-5 lg:grid-cols-2">
          {/* LEFT: Vitals */}
          <div className="space-y-4">
            <div className="space-y-3 rounded-lg border border-[#222630] bg-[#171a22] p-4">
              <div className="text-xs font-semibold text-zinc-200">Vitals</div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] text-zinc-500">Name</label>
                  <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">Region</label>
                  <input
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    placeholder="DE"
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-2">
                  <label className="mb-1 block text-[11px] text-zinc-500">Address</label>
                  <input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    className={`${inputCls} font-mono`}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">Port</label>
                  <input
                    type="number"
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value))}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>
            </div>

            {/* Core Configuration */}
            <div className="space-y-3 rounded-lg border border-[#222630] bg-[#171a22] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">Config Profile</span>
                <button
                  type="button"
                  onClick={() => setChangingProfile((v) => !v)}
                  className="text-[11px] text-zinc-400 hover:text-zinc-100"
                >
                  {changingProfile ? 'Done' : 'Change'}
                </button>
              </div>

              {changingProfile ? (
                <select
                  value={templateId}
                  onChange={(e) => {
                    setTemplateId(e.target.value);
                    setChangingProfile(false);
                  }}
                  className={inputCls}
                >
                  <option value="">None (custom override)</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.format})
                    </option>
                  ))}
                </select>
              ) : (
                <div className="flex items-center justify-between rounded-md border border-[#242832] bg-[#111419] px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-zinc-100">
                      {activeProfile?.name ?? 'Custom override'}
                    </div>
                    <div className="font-mono text-[10px] text-zinc-500">
                      {activeProfile?.format === 'json' ? 'raddy.json' : 'Raddyfile'} · sha{' '}
                      {node.active_config_sha256?.slice(0, 8) ?? '—'}
                    </div>
                  </div>
                  {activeProfile && (
                    <IconBtn
                      size="sm"
                      title="Edit profile"
                      onClick={() => onOpenProfileEditor(activeProfile.id)}
                      icon={<ExternalLink className="h-3 w-3" />}
                    />
                  )}
                </div>
              )}

              {/* Variables */}
              <div className="border-t border-[#222630] pt-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-zinc-400">Variables</span>
                  <button
                    type="button"
                    onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white"
                  >
                    <Plus className="h-3 w-3" />
                    Add
                  </button>
                </div>
                {varsList.length === 0 ? (
                  <p className="text-[11px] text-zinc-600">Using profile defaults.</p>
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
                          className={`${inputCls} w-2/5 px-2.5 py-1.5 font-mono`}
                        />
                        <input
                          placeholder="value"
                          value={row.value}
                          onChange={(e) =>
                            setVarsList((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                            )
                          }
                          className={`${inputCls} flex-1 px-2.5 py-1.5 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                          className="rounded p-1 text-zinc-500 hover:text-rose-400"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Files */}
              {files.length > 0 && (
                <div className="border-t border-[#222630] pt-3">
                  <div className="mb-1.5 text-[11px] font-medium text-zinc-400">Managed Files</div>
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
                          className={`rounded border px-2 py-0.5 font-mono text-[11px] transition ${
                            active
                              ? 'border-zinc-400 bg-zinc-100/10 text-zinc-100'
                              : 'border-[#262b36] bg-[#111419] text-zinc-500 hover:text-zinc-300'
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

          {/* RIGHT: System & Proxy Telemetry */}
          <div className="space-y-4">
            <div className="space-y-4 rounded-lg border border-[#222630] bg-[#171a22] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">System</span>
                <span className="font-mono text-[11px] text-zinc-500">
                  up {formatUptime(h?.host_uptime_secs)}
                </span>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex justify-between font-mono text-xs tabular-nums">
                    <span className="text-zinc-500">Memory</span>
                    <span className="text-zinc-200">
                      {memTotal > 0
                        ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)} (${memPct}%)`
                        : '—'}
                    </span>
                  </div>
                  <ProgressBar value={memPct} />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between font-mono text-xs tabular-nums">
                    <span className="text-zinc-500">CPU</span>
                    <span className="text-zinc-200">
                      {h?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'}
                      {h?.load_avg_1m != null && ` · load ${h.load_avg_1m.toFixed(2)}`}
                    </span>
                  </div>
                  <ProgressBar value={cpu} />
                </div>
              </div>

              <dl className="divide-y divide-[#222630] border-t border-[#222630] pt-1 font-mono text-xs tabular-nums">
                <StatRow label="Raddy" value={node.raddy_version ?? '—'} />
                <StatRow label="Agent" value={node.agent_version ?? '—'} />
                <StatRow label="Connections" value={String(conns)} />
                <StatRow
                  label="Pool streams / conns"
                  value={`${r?.pool?.active_streams ?? 0} / ${r?.pool?.active_conns ?? 0}`}
                />
                <StatRow
                  label="Pool waiters / errors"
                  value={`${r?.pool?.waiters ?? 0} / ${r?.pool?.acquire_errors ?? 0}`}
                />
                <StatRow
                  label="L4 traffic (in / out)"
                  value={`${formatBytes(r?.stream?.bytes_in ?? 0)} / ${formatBytes(r?.stream?.bytes_out ?? 0)}`}
                />
                <StatRow
                  label="Open FDs / Reloads"
                  value={`${r?.open_fds ?? '—'} / ${r?.reloads?.ok ?? 0}`}
                />
              </dl>
            </div>
          </div>
        </div>

        {showOverride && (
          <div className="space-y-2 rounded-lg border border-[#222630] bg-[#171a22] p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-200">Custom Config Override</span>
              <button type="button" onClick={() => setShowOverride(false)} className="text-zinc-500 hover:text-zinc-200">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <textarea
              rows={8}
              value={overrideBody}
              onChange={(e) => setOverrideBody(e.target.value)}
              placeholder="# Leave empty to inherit Config Profile"
              spellCheck={false}
              className={`${inputCls} font-mono leading-relaxed`}
            />
          </div>
        )}

        {showPreview && (
          <div className="space-y-2 rounded-lg border border-[#222630] bg-[#101217] p-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-300">Rendered Config Preview</span>
              <button type="button" onClick={() => setShowPreview(false)} className="text-zinc-500 hover:text-zinc-200">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {preview?.unresolved_vars.length ? (
              <div className="rounded border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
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

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between py-2">
      <dt className="font-sans text-zinc-500">{label}</dt>
      <dd className="text-zinc-200">{value}</dd>
    </div>
  );
}
