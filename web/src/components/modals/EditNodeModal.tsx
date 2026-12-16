import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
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
  type RevisionRow,
  type TemplateRow,
} from '../../api';
import { CodeEditor } from '../CodeEditor';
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
  type ConfirmOptions,
} from '../ui';

export type NodeModalTab = 'overview' | 'config' | 'preview' | 'revisions';

export function EditNodeModal({
  node,
  initialTab = 'overview',
  templates,
  files,
  onClose,
  onOpenProfileEditor,
  onRefresh,
  onConfirm,
  notify,
}: {
  node: NodeRow | null;
  initialTab?: NodeModalTab;
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onClose: () => void;
  onOpenProfileEditor: (profileId: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const lastNodeRef = useRef<NodeRow | null>(null);
  if (node) lastNodeRef.current = node;
  const activeNode = node ?? lastNodeRef.current;

  const [tab, setTab] = useState<NodeModalTab>(initialTab);

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [overrideBody, setOverrideBody] = useState('');
  const [showOverride, setShowOverride] = useState(false);
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [baselineSig, setBaselineSig] = useState('');

  const [preview, setPreview] = useState<{
    rendered: string;
    unresolved_vars: string[];
    sha256: string;
  } | null>(null);
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [revisionsLoaded, setRevisionsLoaded] = useState(false);
  const [expandedRevId, setExpandedRevId] = useState<string | null>(null);

  const [actionResult, setActionResult] = useState<DeployResult | null>(null);
  const [rotatedEnv, setRotatedEnv] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);

  const makeSig = (
    n: string,
    h: string,
    p: number,
    r: string,
    t: string,
    ov: string,
    v: Array<{ key: string; value: string }>,
    f: string[],
  ) =>
    JSON.stringify({
      n: n.trim(),
      h: h.trim(),
      p: Number(p),
      r: r.trim(),
      t,
      ov: ov.trim(),
      v: v.filter((x) => x.key.trim()).map((x) => [x.key.trim(), x.value]),
      f: [...f].sort(),
    });

  const currentSig = useMemo(
    () => makeSig(name, host, port, region, templateId, overrideBody, varsList, attachedFiles),
    [name, host, port, region, templateId, overrideBody, varsList, attachedFiles],
  );
  const isDirty = baselineSig !== '' && currentSig !== baselineSig;

  const hydrateFromNode = useCallback((src: NodeRow) => {
    const vars = Object.entries(src.vars ?? {}).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    }));
    const fids = src.file_ids ?? [];
    setName(src.name);
    setHost(src.host);
    setPort(src.agent_port);
    setRegion(src.region ?? '');
    setTemplateId(src.template_id ?? '');
    setOverrideBody(src.override_body ?? '');
    setShowOverride(Boolean(src.override_body?.trim()));
    setVarsList(vars);
    setAttachedFiles(fids);
    setBaselineSig(
      makeSig(
        src.name,
        src.host,
        src.agent_port,
        src.region ?? '',
        src.template_id ?? '',
        src.override_body ?? '',
        vars,
        fids,
      ),
    );
  }, []);

  const fetchSecondaryData = useCallback(async (nodeId: string, updateFilesBaseline: boolean) => {
    const [detailRes, previewRes, revRes] = await Promise.allSettled([
      api.getNode(nodeId),
      api.renderNode(nodeId),
      api.revisions(nodeId),
    ]);
    if (detailRes.status === 'fulfilled' && updateFilesBaseline) {
      const fids = detailRes.value.file_ids ?? [];
      setAttachedFiles(fids);
      setBaselineSig((prev) => {
        if (!prev) return prev;
        try {
          const parsed = JSON.parse(prev) as Record<string, unknown>;
          return JSON.stringify({ ...parsed, f: [...fids].sort() });
        } catch {
          return prev;
        }
      });
    }
    if (previewRes.status === 'fulfilled') {
      setPreview(previewRes.value);
    } else {
      setPreview(null);
    }
    if (revRes.status === 'fulfilled') {
      setRevisions(revRes.value);
      setRevisionsLoaded(true);
    }
  }, []);

  const openedNodeId = node?.id ?? null;

  useEffect(() => {
    if (!node) return;
    setTab(initialTab);
    setActionResult(null);
    setRotatedEnv(null);
    setExpandedRevId(null);
    setRevisionsLoaded(false);
    hydrateFromNode(node);
    void fetchSecondaryData(node.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedNodeId, initialTab]);

  const buildPayload = useCallback(() => {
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
  }, [name, host, port, region, templateId, overrideBody, varsList, attachedFiles]);

  const handleSave = useCallback(
    async (alsoDeploy = false) => {
      if (!activeNode) return;
      setBusyAction(alsoDeploy ? 'deploy' : 'save');
      try {
        const updated = await api.updateNode(activeNode.id, buildPayload());
        setBaselineSig(currentSig);
        if (alsoDeploy) {
          const res = await api.deployNode(activeNode.id);
          setActionResult(res.result);
          notify(
            res.ok ? 'ok' : 'err',
            res.ok
              ? `Deployed rev #${res.revision_num} to ${updated.name}`
              : `Deploy failed (${res.result.rolled_back ? 'auto-rolled back' : res.result.stage})`,
          );
        } else {
          notify('ok', `Saved ${updated.name}`);
        }
        await onRefresh();
        await fetchSecondaryData(activeNode.id, false);
      } catch (e) {
        notify('err', (e as Error).message);
      } finally {
        setBusyAction(null);
      }
    },
    [activeNode, buildPayload, currentSig, fetchSecondaryData, notify, onRefresh],
  );

  useEffect(() => {
    if (!node) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!busyAction && isDirty) void handleSave(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [node, busyAction, isDirty, handleSave]);

  const handleValidate = async () => {
    if (!activeNode) return;
    setBusyAction('validate');
    try {
      if (isDirty) {
        await api.updateNode(activeNode.id, buildPayload());
        setBaselineSig(currentSig);
      }
      const res = await api.validateNode(activeNode.id);
      setActionResult(res.result);
      await fetchSecondaryData(activeNode.id, false);
      notify(
        res.result.ok ? 'ok' : 'err',
        res.result.ok ? 'Remote raddy validate passed' : 'Validation failed',
      );
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleReload = async () => {
    if (!activeNode) return;
    setBusyAction('reload');
    try {
      const res = await api.reloadNode(activeNode.id);
      notify(
        res.ok ? 'ok' : 'err',
        res.ok ? `Reloaded ${activeNode.name} (SIGUSR1)` : (res.error ?? 'Reload failed'),
      );
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePoll = async () => {
    if (!activeNode) return;
    setBusyAction('poll');
    try {
      await api.pollNode(activeNode.id);
      await onRefresh();
      notify('ok', 'Telemetry refreshed');
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const requestClose = () => {
    if (isDirty) {
      onConfirm({
        title: 'Discard unsaved changes?',
        description: `You have unsaved edits on "${activeNode?.name}". Closing will discard them.`,
        confirmLabel: 'Discard',
        danger: true,
        onConfirm: () => {
          setBaselineSig('');
          onClose();
        },
      });
      return;
    }
    onClose();
  };

  const h = activeNode?.last_metrics?.host;
  const r = activeNode?.last_metrics?.raddy;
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
  const busy = busyAction !== null;

  return (
    <Modal
      open={Boolean(node)}
      onClose={requestClose}
      size="2xl"
      title={activeNode?.name ?? ''}
      subtitle={activeNode ? `${activeNode.host}:${activeNode.agent_port}` : ''}
      headerExtra={
        activeNode && (
          <div className="flex items-center gap-2">
            <StatusBadge status={activeNode.status} />
            {activeNode.region && (
              <span className="rounded border border-[#262b36] bg-[#181b22] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                {activeNode.region}
              </span>
            )}
          </div>
        )
      }
      headerBottom={
        <div className="flex items-center gap-1">
          {(
            [
              ['overview', 'Overview'],
              ['config', 'Configuration'],
              ['preview', 'Preview'],
              ['revisions', `Revisions${revisionsLoaded ? ` (${revisions.length})` : ''}`],
            ] as const
          ).map(([id, label]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`relative px-3 py-2 text-xs font-medium transition-colors ${
                  active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {label}
                <span
                  className={`absolute inset-x-2 bottom-0 h-[2px] rounded-full transition-opacity ${
                    active ? 'bg-zinc-100 opacity-100' : 'opacity-0'
                  }`}
                />
              </button>
            );
          })}
        </div>
      }
      footer={
        <>
          <div className="flex min-w-0 items-center gap-2 text-xs">
            {isDirty ? (
              <span className="inline-flex items-center gap-1.5 text-amber-300">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                Unsaved changes
              </span>
            ) : (
              <span className="truncate font-mono text-[11px] text-zinc-500">
                sha {activeNode?.active_config_sha256?.slice(0, 12) ?? 'not deployed'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleValidate()}
              className={btnGhostCls}
            >
              {busyAction === 'validate' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Validate
            </button>
            <button
              type="button"
              disabled={busy || !isDirty}
              onClick={() => void handleSave(false)}
              className={btnGhostCls}
            >
              {busyAction === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save
              <kbd className="hidden rounded border border-[#2a2f3a] bg-[#101217] px-1 font-mono text-[10px] text-zinc-500 sm:inline">
                ⌘S
              </kbd>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave(true)}
              className={btnPrimaryCls}
            >
              {busyAction === 'deploy' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {isDirty ? 'Save & Deploy' : 'Deploy'}
            </button>
          </div>
        </>
      }
    >
      {activeNode && (
        <div className="min-h-[420px] space-y-4">
          {/* Alerts / Action Results */}
          {activeNode.last_error && (
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {activeNode.last_error}
            </div>
          )}

          {rotatedEnv && (
            <CopyBox
              label="New /etc/raddy/agent.env (save on node & restart raddy-agent)"
              value={rotatedEnv}
              onCopy={() => notify('ok', 'Copied updated agent.env')}
            />
          )}

          {actionResult && (
            <div
              className={`rounded-lg border p-3 text-xs ${
                actionResult.ok
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
              }`}
            >
              <div className="flex items-center justify-between font-medium">
                <span>
                  {actionResult.dry_run ? 'Validate' : 'Deploy'} ({actionResult.stage}):{' '}
                  {actionResult.ok ? 'Passed' : 'Failed'}
                  {actionResult.rolled_back && ' · Rolled back'}
                </span>
                <button
                  type="button"
                  onClick={() => setActionResult(null)}
                  className="opacity-70 hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {(actionResult.stdout || actionResult.stderr || actionResult.error) && (
                <pre className="mt-2 max-h-24 overflow-auto rounded bg-black/40 p-2 font-mono text-[11px] text-zinc-200">
                  {[actionResult.stdout, actionResult.stderr, actionResult.error]
                    .filter(Boolean)
                    .join('\n')}
                </pre>
              )}
            </div>
          )}

          {/* TAB 1: OVERVIEW — Balanced top KPI strip + even 2-column body */}
          {tab === 'overview' && (
            <div className="animate-page-enter space-y-4">
              {/* Top 4-up compact telemetry strip */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="space-y-1.5 rounded-lg border border-[#222630] bg-[#171a22] px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-500">CPU</span>
                    <span className="font-mono font-medium text-zinc-200 tabular-nums">
                      {h?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'}
                    </span>
                  </div>
                  <ProgressBar value={cpu} />
                  <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                    load {h?.load_avg_1m != null ? h.load_avg_1m.toFixed(2) : '—'}
                  </div>
                </div>

                <div className="space-y-1.5 rounded-lg border border-[#222630] bg-[#171a22] px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-500">Memory</span>
                    <span className="font-mono font-medium text-zinc-200 tabular-nums">
                      {memTotal > 0 ? `${memPct}%` : '—'}
                    </span>
                  </div>
                  <ProgressBar value={memPct} />
                  <div className="truncate font-mono text-[10px] text-zinc-500 tabular-nums">
                    {memTotal > 0 ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : '—'}
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-lg border border-[#222630] bg-[#171a22] px-3.5 py-2.5">
                  <div className="text-[11px] text-zinc-500">Connections</div>
                  <div className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                    {conns}
                  </div>
                  <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                    {r?.pool?.active_streams ?? 0} pool streams
                  </div>
                </div>

                <div className="flex flex-col justify-between rounded-lg border border-[#222630] bg-[#171a22] px-3.5 py-2.5">
                  <div className="text-[11px] text-zinc-500">Runtime</div>
                  <div className="truncate font-mono text-xs font-semibold text-zinc-100">
                    {activeNode.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—'}
                  </div>
                  <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                    up {formatUptime(h?.host_uptime_secs)} · {r?.open_fds ?? '—'} fds
                  </div>
                </div>
              </div>

              {/* Balanced 2-Column Body */}
              <div className="grid gap-4 md:grid-cols-2">
                {/* Left: Node Settings */}
                <div className="space-y-3.5 rounded-lg border border-[#222630] bg-[#171a22] p-4">
                  <div className="text-xs font-medium text-zinc-300">Settings</div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="col-span-2">
                      <label className="mb-1 block text-[11px] text-zinc-500">Name</label>
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className={inputCls}
                      />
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
                      <label className="mb-1 block text-[11px] text-zinc-500">Agent Port</label>
                      <input
                        type="number"
                        value={port}
                        onChange={(e) => setPort(Number(e.target.value))}
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label className="text-[11px] text-zinc-500">Config Profile</label>
                      {activeProfile && (
                        <button
                          type="button"
                          onClick={() => onOpenProfileEditor(activeProfile.id)}
                          className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
                        >
                          Open editor
                          <ExternalLink className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <select
                        value={templateId}
                        onChange={(e) => setTemplateId(e.target.value)}
                        className={`${inputCls} appearance-none pr-8`}
                      >
                        <option value="">None (use custom override)</option>
                        {templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.format})
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    </div>
                  </div>
                </div>

                {/* Right: Proxy Details + Clear Labeled Controls */}
                <div className="flex flex-col justify-between gap-4 rounded-lg border border-[#222630] bg-[#171a22] p-4">
                  <div>
                    <div className="mb-2 text-xs font-medium text-zinc-300">Proxy & Agent</div>
                    <dl className="divide-y divide-[#222630] font-mono text-xs tabular-nums">
                      <StatRow
                        label="Upstream pool"
                        value={`${r?.pool?.active_conns ?? 0} conns · ${r?.pool?.waiters ?? 0} wait`}
                      />
                      <StatRow
                        label="L4 traffic"
                        value={`${formatBytes(r?.stream?.bytes_in ?? 0)} / ${formatBytes(r?.stream?.bytes_out ?? 0)}`}
                      />
                      <StatRow
                        label="Reloads / Agent"
                        value={`${r?.reloads?.ok ?? 0} ok · v${activeNode.agent_version ?? '—'}`}
                      />
                    </dl>
                  </div>

                  {/* Clearly labeled actions — no mystery icon buttons */}
                  <div className="space-y-2 border-t border-[#222630] pt-3">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleReload()}
                        className={`${btnGhostCls} justify-start`}
                      >
                        <RotateCw
                          className={`h-3.5 w-3.5 text-zinc-400 ${busyAction === 'reload' ? 'animate-spin' : ''}`}
                        />
                        SIGUSR1 Reload
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePoll()}
                        className={`${btnGhostCls} justify-start`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-zinc-400 ${busyAction === 'poll' ? 'animate-spin' : ''}`}
                        />
                        Poll Telemetry
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onConfirm({
                            title: `Rotate mTLS certificate for ${activeNode.name}?`,
                            description:
                              'A new client/server certificate bundle will be generated. Update /etc/raddy/agent.env on the node and restart raddy-agent.',
                            confirmLabel: 'Rotate Certificate',
                            onConfirm: async () => {
                              const res = await api.rotateCert(activeNode.id);
                              setRotatedEnv(res.agent_env_snippet);
                              notify('ok', 'Issued new mTLS certificate');
                            },
                          })
                        }
                        className={`${btnGhostCls} justify-start`}
                      >
                        <KeyRound className="h-3.5 w-3.5 text-zinc-400" />
                        Rotate mTLS Cert
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onConfirm({
                            title: `Delete node "${activeNode.name}"?`,
                            description:
                              'The node and its revision history will be removed from the panel. The running Raddy instance on the server will not be stopped.',
                            confirmLabel: 'Delete Node',
                            danger: true,
                            onConfirm: async () => {
                              await api.deleteNode(activeNode.id);
                              await onRefresh();
                              notify('ok', `Deleted ${activeNode.name}`);
                              setBaselineSig('');
                              onClose();
                            },
                          })
                        }
                        className="inline-flex items-center justify-start gap-1.5 rounded-lg border border-[#2d1e22] bg-[#1b1417] px-3 py-1.5 text-xs font-medium text-rose-400 transition-colors hover:border-rose-500/35 hover:bg-rose-500/15 disabled:opacity-45"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete Node
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: CONFIGURATION */}
          {tab === 'config' && (
            <div className="animate-page-enter space-y-4">
              <div className="space-y-3 rounded-lg border border-[#222630] bg-[#171a22] p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-medium text-zinc-200">Node Variables</div>
                    <div className="text-[11px] text-zinc-500">
                      Overrides default variables from the assigned Config Profile.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                    className={btnGhostCls}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Variable
                  </button>
                </div>

                {varsList.length === 0 ? (
                  <p className="py-2 text-xs text-zinc-500">
                    No node-level overrides. Profile defaults will be used.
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
                          className={`${inputCls} max-w-[220px] font-mono`}
                        />
                        <input
                          placeholder="value"
                          value={row.value}
                          onChange={(e) =>
                            setVarsList((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                            )
                          }
                          className={`${inputCls} font-mono`}
                        />
                        <IconBtn
                          size="sm"
                          danger
                          title="Remove variable"
                          onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                          icon={<X className="h-3.5 w-3.5" />}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3 rounded-lg border border-[#222630] bg-[#171a22] p-4">
                <div className="text-xs font-medium text-zinc-200">Attached Managed Files</div>
                {files.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    No managed files created yet. Add them in the Files tab.
                  </p>
                ) : (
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
                          className={`rounded-md border px-2.5 py-1 font-mono text-xs transition-colors ${
                            active
                              ? 'border-zinc-400 bg-zinc-100/10 text-zinc-100'
                              : 'border-[#262b36] bg-[#101217] text-zinc-500 hover:text-zinc-200'
                          }`}
                        >
                          managed/{f.rel_path}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#222630] bg-[#171a22] p-4">
                <button
                  type="button"
                  onClick={() => setShowOverride((v) => !v)}
                  className="flex w-full items-center justify-between text-left text-xs font-medium text-zinc-300"
                >
                  <span>
                    Custom Raw Config Override
                    {overrideBody.trim() && (
                      <span className="ml-2 rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                        Active
                      </span>
                    )}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 text-zinc-500 transition-transform ${showOverride ? 'rotate-180' : ''}`}
                  />
                </button>
                {showOverride && (
                  <div className="mt-3 overflow-hidden rounded-lg border border-[#262b36]">
                    <CodeEditor
                      value={overrideBody}
                      onChange={setOverrideBody}
                      format={activeNode.format}
                      height="240px"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: PREVIEW */}
          {tab === 'preview' && (
            <div className="animate-page-enter space-y-3">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-500">
                  <span>
                    {preview ? `sha256: ${preview.sha256.slice(0, 16)}` : 'No rendered preview'}
                  </span>
                  {isDirty && (
                    <span className="text-amber-400">· Save changes to update preview</span>
                  )}
                </div>
                {preview && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(preview.rendered);
                      setCopiedPreview(true);
                      setTimeout(() => setCopiedPreview(false), 1600);
                    }}
                    className={btnGhostCls}
                  >
                    {copiedPreview ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedPreview ? 'Copied' : 'Copy'}
                  </button>
                )}
              </div>

              {preview?.unresolved_vars.length ? (
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                  Unresolved variables: {preview.unresolved_vars.join(', ')}
                </div>
              ) : null}

              <div className="overflow-hidden rounded-lg border border-[#222630]">
                <CodeEditor
                  value={preview?.rendered ?? '# Save a Config Profile or override to preview.'}
                  format={activeNode.format}
                  readOnly
                  height="360px"
                />
              </div>
            </div>
          )}

          {/* TAB 4: REVISIONS */}
          {tab === 'revisions' && (
            <div className="animate-page-enter space-y-2">
              {!revisionsLoaded ? (
                <div className="py-12 text-center text-xs text-zinc-500">Loading revisions...</div>
              ) : revisions.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  No deployments yet for this node.
                </div>
              ) : (
                revisions.map((rev) => {
                  const expanded = expandedRevId === rev.id;
                  return (
                    <div
                      key={rev.id}
                      className="overflow-hidden rounded-lg border border-[#242832] bg-[#101217]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setExpandedRevId(expanded ? null : rev.id)}
                          className="flex items-center gap-2 text-left"
                        >
                          <ChevronDown
                            className={`h-3.5 w-3.5 text-zinc-500 transition-transform ${
                              expanded ? 'rotate-180' : ''
                            }`}
                          />
                          <span className="font-mono font-medium text-zinc-100">
                            #{rev.revision_num}
                          </span>
                          <StatusBadge status={rev.status} />
                          <span className="font-mono text-[11px] text-zinc-500">
                            {rev.sha256.slice(0, 10)}
                          </span>
                          <span className="text-zinc-500">
                            · {rev.created_by} · {new Date(rev.created_at).toLocaleString()}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            onConfirm({
                              title: `Roll back ${activeNode.name} to #${rev.revision_num}?`,
                              description:
                                'The agent will validate this revision, atomically swap Raddyfile, and trigger a SIGUSR1 reload.',
                              confirmLabel: `Rollback to #${rev.revision_num}`,
                              onConfirm: async () => {
                                const res = await api.rollback(activeNode.id, rev.id);
                                setActionResult(res.result);
                                await onRefresh();
                                await fetchSecondaryData(activeNode.id, false);
                                notify('ok', `Rolled back ${activeNode.name} to #${rev.revision_num}`);
                              },
                            })
                          }
                          className={`${btnGhostCls} px-2.5 py-1 text-[11px]`}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Rollback
                        </button>
                      </div>

                      {expanded && (
                        <div className="border-t border-[#20242d] bg-[#0c0e12] p-3">
                          {rev.error_output && (
                            <div className="mb-2 rounded border border-rose-500/25 bg-rose-500/10 p-2 font-mono text-[11px] text-rose-300">
                              {rev.error_output}
                            </div>
                          )}
                          <pre className="max-h-60 overflow-auto font-mono text-[11px] leading-relaxed text-zinc-300">
                            {rev.rendered_content}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}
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
