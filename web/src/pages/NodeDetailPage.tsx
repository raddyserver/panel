import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Code2,
  Cpu,
  Eye,
  HardDrive,
  History,
  KeyRound,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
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
  type RevisionRow,
  type TemplateRow,
} from '../api';
import {
  CopyBox,
  Modal,
  ProgressBar,
  StatusBadge,
  btnDangerCls,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  formatUptime,
  inputCls,
} from '../components/ui';

type DetailTab = 'overview' | 'config' | 'revisions';

export function NodeDetailPage({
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
  const [subTab, setSubTab] = useState<DetailTab>('overview');
  const [menuOpen, setMenuOpen] = useState(false);

  // Config form state
  const [templateId, setTemplateId] = useState<string>(node.template_id ?? '');
  const [overrideBody, setOverrideBody] = useState<string>(node.override_body ?? '');
  const [showOverride, setShowOverride] = useState<boolean>(Boolean(node.override_body?.trim()));
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>(() =>
    Object.entries(node.vars ?? {}).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    })),
  );
  const [attachedFiles, setAttachedFiles] = useState<string[]>(node.file_ids ?? []);
  const [configPane, setConfigPane] = useState<'edit' | 'preview'>('edit');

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
        setPreview(await api.renderNode(node.id));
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

  const buildVarsObject = () => {
    const out: Record<string, string> = {};
    for (const row of varsList) {
      const k = row.key.trim();
      if (k) out[k] = row.value;
    }
    return out;
  };

  const saveConfig = async () => {
    setBusy(true);
    try {
      await api.updateNode(node.id, {
        template_id: templateId || null,
        override_body: overrideBody.trim() ? overrideBody : null,
        vars: buildVarsObject(),
        file_ids: attachedFiles,
      });
      await onRefresh();
      await loadExtra();
      notify('ok', 'Configuration saved');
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
      setSubTab('config');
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
          ? `Deployed revision #${res.revision_num}`
          : `Deploy failed (${res.result.rolled_back ? 'auto-rolled back' : res.result.stage})`,
      );
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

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
  const currentProfile = templates.find((t) => t.id === node.template_id);
  const drifted =
    Boolean(node.active_config_sha256) &&
    Boolean(node.last_deployed_sha256) &&
    node.active_config_sha256 !== node.last_deployed_sha256;

  return (
    <div className="space-y-5">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button onClick={onBack} className={`${btnGhostCls} px-2.5 py-2`} title="Back to Nodes">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-slate-100">{node.name}</h1>
              <StatusBadge status={node.status} />
              {drifted && <StatusBadge status="drifted" />}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500">
              <span>
                {node.host}:{node.agent_port}
              </span>
              {node.region && (
                <>
                  <span>·</span>
                  <span className="uppercase">{node.region}</span>
                </>
              )}
              <span>·</span>
              <span>{node.raddy_version ?? 'raddy unknown'}</span>
              <span>·</span>
              <span>seen {formatRelativeTime(node.last_seen_at)}</span>
            </div>
          </div>
        </div>

        {/* Clean Action Bar */}
        <div className="flex items-center gap-2">
          <button disabled={busy} onClick={runValidate} className={btnGhostCls}>
            <Play className="h-3.5 w-3.5 text-sky-400" />
            Validate
          </button>
          <button disabled={busy} onClick={runDeploy} className={btnPrimaryCls}>
            <Upload className="h-3.5 w-3.5" />
            Deploy
          </button>

          {/* Secondary actions dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className={`${btnGhostCls} px-2.5`}
              title="More actions"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 z-40 mt-1.5 w-48 overflow-hidden rounded-xl border border-white/[0.08] bg-[#151c29] p-1 shadow-xl shadow-black/50">
                  <button
                    onClick={async () => {
                      setMenuOpen(false);
                      try {
                        await api.pollNode(node.id);
                        await onRefresh();
                        notify('ok', 'Telemetry updated');
                      } catch (e) {
                        notify('err', (e as Error).message);
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-slate-200 hover:bg-white/[0.06]"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
                    Poll Now
                  </button>
                  <button
                    onClick={async () => {
                      setMenuOpen(false);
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
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-slate-200 hover:bg-white/[0.06]"
                  >
                    <Activity className="h-3.5 w-3.5 text-slate-400" />
                    Reload (SIGUSR1)
                  </button>
                  <button
                    onClick={async () => {
                      setMenuOpen(false);
                      try {
                        const res = await api.rotateCert(node.id);
                        setRotatedEnv(res.agent_env_snippet);
                        notify('ok', 'New mTLS certificate issued');
                      } catch (e) {
                        notify('err', (e as Error).message);
                      }
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-slate-200 hover:bg-white/[0.06]"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                    Rotate mTLS Cert
                  </button>
                  <div className="my-1 border-t border-white/[0.06]" />
                  <button
                    onClick={async () => {
                      setMenuOpen(false);
                      if (!confirm(`Delete node "${node.name}"?`)) return;
                      await api.deleteNode(node.id);
                      await onRefresh();
                      onBack();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-rose-300 hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Node
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {node.last_error && (
        <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {node.last_error}
        </div>
      )}

      {/* Segmented Tabs */}
      <div className="flex items-center gap-1 border-b border-white/[0.06]">
        {(
          [
            ['overview', 'Overview', Activity],
            ['config', 'Configuration', Sliders],
            ['revisions', `Revisions (${revisions.length})`, History],
          ] as const
        ).map(([id, label, Icon]) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              onClick={() => setSubTab(id)}
              className={`-mb-px inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-medium transition ${
                active
                  ? 'border-sky-400 text-sky-300'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {subTab === 'overview' && (
        <div className="grid gap-5 lg:grid-cols-3">
          {/* System Resources */}
          <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#121824] p-5 lg:col-span-2">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">System Resources</h2>
              <span className="font-mono text-[11px] text-slate-500">
                Uptime {formatUptime(host?.host_uptime_secs)}
              </span>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 rounded-xl bg-white/[0.02] p-3.5 ring-1 ring-inset ring-white/[0.05]">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 text-slate-400">
                    <Cpu className="h-3.5 w-3.5 text-sky-400" /> CPU Usage
                  </span>
                  <span className="font-mono font-semibold text-slate-100 tabular-nums">
                    {host?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'}
                  </span>
                </div>
                <ProgressBar value={cpu} tone="auto" />
                <div className="text-[11px] text-slate-500 tabular-nums">
                  Load avg (1m): {host?.load_avg_1m != null ? host.load_avg_1m.toFixed(2) : '—'}
                </div>
              </div>

              <div className="space-y-2 rounded-xl bg-white/[0.02] p-3.5 ring-1 ring-inset ring-white/[0.05]">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 text-slate-400">
                    <HardDrive className="h-3.5 w-3.5 text-sky-400" /> Memory
                  </span>
                  <span className="font-mono font-semibold text-slate-100 tabular-nums">
                    {memTotal > 0 ? `${memPct.toFixed(0)}%` : '—'}
                  </span>
                </div>
                <ProgressBar value={memPct} tone="auto" />
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {memTotal > 0 ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : 'No data'}
                </div>
              </div>
            </div>

            {/* Raddy proxy metrics */}
            <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-4">
              <MetricTile label="Active Conns" value={String(conns)} />
              <MetricTile
                label="Pool Streams"
                value={`${raddy?.pool?.active_streams ?? 0} / ${raddy?.pool?.active_conns ?? 0}`}
              />
              <MetricTile
                label="Waiters / Errors"
                value={`${raddy?.pool?.waiters ?? 0} / ${raddy?.pool?.acquire_errors ?? 0}`}
              />
              <MetricTile
                label="Open FDs"
                value={raddy?.open_fds != null ? String(raddy.open_fds) : '—'}
              />
            </div>
          </div>

          {/* Node Info Card */}
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#121824] p-5">
            <h2 className="text-sm font-semibold text-slate-100">Node Info</h2>
            <dl className="divide-y divide-white/[0.05] text-xs">
              <InfoRow label="Config Profile" value={currentProfile?.name ?? 'Custom override'} />
              <InfoRow
                label="Config Sync"
                value={
                  drifted ? (
                    <StatusBadge status="drifted" />
                  ) : node.last_deployed_sha256 ? (
                    <StatusBadge status="synced" />
                  ) : (
                    <span className="text-slate-500">Not deployed</span>
                  )
                }
              />
              <InfoRow
                label="Active Hash"
                value={
                  <span className="font-mono text-slate-300">
                    {node.active_config_sha256?.slice(0, 12) ?? '—'}
                  </span>
                }
              />
              <InfoRow label="Raddy Uptime" value={formatUptime(raddy?.uptime_seconds)} />
              <InfoRow
                label="Reloads (ok/err)"
                value={`${raddy?.reloads?.ok ?? 0} / ${raddy?.reloads?.error ?? 0}`}
              />
              <InfoRow label="Agent Version" value={node.agent_version ?? '—'} />
            </dl>
          </div>
        </div>
      )}

      {/* TAB 2: CONFIGURATION */}
      {subTab === 'config' && (
        <div className="space-y-4">
          {/* Edit / Preview switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#121824] p-0.5">
              <button
                type="button"
                onClick={() => setConfigPane('edit')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  configPane === 'edit'
                    ? 'bg-white/[0.08] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Code2 className="h-3.5 w-3.5" />
                Settings
              </button>
              <button
                type="button"
                onClick={() => setConfigPane('preview')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  configPane === 'preview'
                    ? 'bg-white/[0.08] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Eye className="h-3.5 w-3.5" />
                Rendered Preview
              </button>
            </div>

            <button disabled={busy} onClick={saveConfig} className={btnPrimaryCls}>
              <Save className="h-3.5 w-3.5" />
              Save Changes
            </button>
          </div>

          {deployOutput && (
            <div
              className={`rounded-xl border p-3.5 text-xs ${
                deployOutput.ok
                  ? 'border-emerald-500/25 bg-emerald-500/[0.07] text-emerald-200'
                  : 'border-rose-500/25 bg-rose-500/[0.08] text-rose-200'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {deployOutput.dry_run ? 'Validation' : 'Deploy'} ({deployOutput.stage}):{' '}
                  {deployOutput.ok ? 'Passed' : 'Failed'}
                  {deployOutput.rolled_back && ' · Auto-rolled back'}
                </span>
                <button
                  onClick={() => setDeployOutput(null)}
                  className="rounded p-0.5 opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {(deployOutput.stdout || deployOutput.stderr || deployOutput.error) && (
                <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-black/35 p-2.5 font-mono text-[11px]">
                  {[deployOutput.stdout, deployOutput.stderr, deployOutput.error]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              )}
            </div>
          )}

          {configPane === 'edit' ? (
            <div className="space-y-5 rounded-2xl border border-white/[0.06] bg-[#121824] p-5">
              {/* Profile Select */}
              <div className="max-w-md">
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Config Profile
                </label>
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

              {/* Key-value Variables Editor */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">Node Variables</label>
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
                  <p className="text-xs text-slate-500">
                    No node-specific overrides. Profile default variables will be used.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {varsList.map((row, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          placeholder="variable_name"
                          value={row.key}
                          onChange={(e) =>
                            setVarsList((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                            )
                          }
                          className={`${inputCls} max-w-[220px] font-mono text-xs`}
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
                          className="rounded-lg p-2 text-slate-500 hover:bg-white/[0.06] hover:text-rose-300"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Attached Files */}
              {files.length > 0 && (
                <div>
                  <label className="mb-2 block text-xs font-medium text-slate-300">
                    Attached Files
                  </label>
                  <div className="flex flex-wrap gap-2">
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
                          className={`rounded-lg border px-2.5 py-1.5 font-mono text-xs transition ${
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

              {/* Collapsible Raw Override */}
              <div className="border-t border-white/[0.06] pt-4">
                <button
                  type="button"
                  onClick={() => setShowOverride((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200"
                >
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition ${showOverride ? 'rotate-180' : ''}`}
                  />
                  Custom Config Override
                  {overrideBody.trim() && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                      active
                    </span>
                  )}
                </button>
                {showOverride && (
                  <textarea
                    rows={10}
                    value={overrideBody}
                    onChange={(e) => setOverrideBody(e.target.value)}
                    placeholder="# Leave empty to inherit the selected Config Profile"
                    className={`${inputCls} mt-3 font-mono text-xs leading-relaxed`}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-white/[0.06] bg-[#121824] p-5">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-medium text-slate-300">
                  Final Rendered Configuration
                </span>
                {preview && (
                  <span className="font-mono text-[11px] text-slate-500">
                    sha256: {preview.sha256.slice(0, 12)}
                  </span>
                )}
              </div>
              {preview?.unresolved_vars.length ? (
                <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  Unresolved variables: {preview.unresolved_vars.join(', ')}
                </div>
              ) : null}
              <pre className="max-h-[480px] overflow-auto rounded-xl bg-[#0a0e16] p-4 font-mono text-xs leading-relaxed text-slate-300">
                {preview?.rendered ?? 'Save a Config Profile or override to preview.'}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: REVISIONS */}
      {subTab === 'revisions' && (
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121824]">
          {revisions.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No deployments recorded for this node yet.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.06] bg-white/[0.02] text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-medium">Rev</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Hash</th>
                  <th className="px-4 py-3 font-medium">Deployed By</th>
                  <th className="px-4 py-3 font-medium">Time</th>
                  <th className="px-4 py-3 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {revisions.map((r) => (
                  <tr key={r.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-100">
                      #{r.revision_num}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">{r.sha256.slice(0, 10)}</td>
                    <td className="px-4 py-3 text-slate-300">{r.created_by}</td>
                    <td className="px-4 py-3 text-slate-400">
                      {new Date(r.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        disabled={busy}
                        onClick={async () => {
                          if (!confirm(`Roll back ${node.name} to revision #${r.revision_num}?`))
                            return;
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
                        className={`${btnGhostCls} px-2.5 py-1 text-[11px]`}
                      >
                        <RotateCcw className="h-3 w-3" />
                        Rollback
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Rotated Cert Modal */}
      <Modal
        open={Boolean(rotatedEnv)}
        onClose={() => setRotatedEnv(null)}
        title="Rotated mTLS Certificate"
        subtitle="Replace /etc/raddy/agent.env on the node and restart raddy-agent."
      >
        {rotatedEnv && (
          <div className="space-y-4">
            <CopyBox
              label="/etc/raddy/agent.env"
              value={rotatedEnv}
              onCopy={() => notify('ok', 'Copied updated agent.env')}
            />
            <div className="flex justify-end">
              <button onClick={() => setRotatedEnv(null)} className={btnDangerCls}>
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/[0.02] p-3 ring-1 ring-inset ring-white/[0.05]">
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="mt-1 font-mono text-sm font-semibold text-slate-100 tabular-nums">
        {value}
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2.5">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-200">{value}</dd>
    </div>
  );
}
