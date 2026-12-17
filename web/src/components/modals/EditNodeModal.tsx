import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FileCode2,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  formatBytes,
  formatSpeed,
  type CertificateRow,
  type DeployResult,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../../api';
import { CodeEditor } from '../CodeEditor';
import { useI18n } from '../../i18n';
import {
  AnimatedNumber,
  CopyBox,
  Drawer,
  ProfileIcon,
  ProgressBar,
  RegionSelect,
  Sparkline,
  VarsEditor,
  applySavedVarsOrder,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatUptime,
  regionFlag,
  useLiquidPill,
  type ConfirmOptions,
} from '../ui';

export type NodeDrawerTab = 'overview' | 'config';

function flattenVars(
  obj: unknown,
  prefix: string,
  out: Map<string, string>,
) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenVars(v, key, out);
    } else if (v !== undefined && v !== null) {
      out.set(key, typeof v === 'string' ? v : JSON.stringify(v));
    }
  }
}

function renderTemplateLive(
  raw: string,
  nodeName: string,
  nodeHost: string,
  nodeRegion: string,
  defaultVars: Record<string, unknown> | undefined,
  nodeVars: Array<{ key: string; value: string }>,
): { rendered: string; unresolved: string[] } {
  const vars = new Map<string, string>();
  vars.set('node.name', nodeName);
  vars.set('node.host', nodeHost);
  vars.set('node.region', nodeRegion);
  if (defaultVars) flattenVars(defaultVars, '', vars);
  for (const row of nodeVars) {
    const k = row.key.trim();
    if (k) vars.set(k, row.value);
  }

  const unresolvedSet = new Set<string>();
  const rendered = raw.replace(/\{\{([\s\S]*?)\}\}/g, (full, expr: string) => {
    const key = expr.trim();
    if (!key) return full;
    const val = vars.get(key);
    if (val !== undefined) return val;
    unresolvedSet.add(key);
    return full;
  });

  return { rendered, unresolved: Array.from(unresolvedSet).sort() };
}

const fieldCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none';

export function EditNodeModal({
  node,
  initialTab = 'overview',
  templates,
  files,
  certificates,
  onClose,
  onOpenProfileEditor,
  onRefresh,
  onConfirm,
  notify,
}: {
  node: NodeRow | null;
  initialTab?: NodeDrawerTab;
  templates: TemplateRow[];
  files: ManagedFileRow[];
  certificates: CertificateRow[];
  onClose: () => void;
  onOpenProfileEditor: (profileId: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const lastNodeRef = useRef<NodeRow | null>(null);
  if (node) lastNodeRef.current = node;
  const activeNode = node ?? lastNodeRef.current;

  const [tab, setTab] = useState<NodeDrawerTab>(initialTab);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [overrideBody, setOverrideBody] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [attachedCerts, setAttachedCerts] = useState<string[]>([]);
  const [copiedAttachment, setCopiedAttachment] = useState<string | null>(null);
  const [baselineSig, setBaselineSig] = useState('');

  const [cpuSeries, setCpuSeries] = useState<number[]>([]);
  const [memSeries, setMemSeries] = useState<number[]>([]);
  const lastSparkSeenRef = useRef<string>('');
  const secondaryReqIdRef = useRef(0);
  const currentNodeIdRef = useRef<string | null>(null);
  currentNodeIdRef.current = node?.id ?? null;

  const [actionResult, setActionResult] = useState<DeployResult | null>(null);
  const [rotatedEnv, setRotatedEnv] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const makeSig = (
    n: string,
    h: string,
    p: number,
    r: string,
    t: string,
    ov: string,
    v: Array<{ key: string; value: string }>,
    f: string[],
    c: string[],
  ) =>
    JSON.stringify({
      n: n.trim(),
      h: h.trim(),
      p: Number(p),
      r: r.trim(),
      t,
      ov: t ? '' : ov.trim(),
      v: v
        .filter((x) => x.key.trim())
        .map((x) => [x.key.trim(), x.value] as const)
        .sort((a, b) => a[0].localeCompare(b[0])),
      f: [...f].sort(),
      c: [...c].sort(),
    });

  const currentSig = useMemo(
    () =>
      makeSig(
        name,
        host,
        port,
        region,
        templateId,
        overrideBody,
        varsList,
        attachedFiles,
        attachedCerts,
      ),
    [
      name,
      host,
      port,
      region,
      templateId,
      overrideBody,
      varsList,
      attachedFiles,
      attachedCerts,
    ],
  );
  const isDirty = baselineSig !== '' && currentSig !== baselineSig;

  const hydrateFromNode = useCallback((src: NodeRow) => {
    const vars = applySavedVarsOrder(
      Object.entries(src.vars ?? {}).map(([key, value]) => ({
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })),
      `node:${src.id}`,
    );
    const fids = src.file_ids ?? [];
    const cids = src.cert_ids ?? [];
    const hasCustomOverride = Boolean(src.override_body?.trim());
    const effectiveTemplateId = hasCustomOverride ? '' : (src.template_id ?? '');
    setName(src.name);
    setHost(src.host);
    setPort(src.agent_port);
    setRegion(src.region ?? '');
    setTemplateId(effectiveTemplateId);
    setOverrideBody(src.override_body ?? '');
    setVarsList(vars);
    setAttachedFiles(fids);
    setAttachedCerts(cids);
    setBaselineSig(
      makeSig(
        src.name,
        src.host,
        src.agent_port,
        src.region ?? '',
        effectiveTemplateId,
        src.override_body ?? '',
        vars,
        fids,
        cids,
      ),
    );
  }, []);

  const fetchSecondaryData = useCallback(async (nodeId: string, updateFilesBaseline: boolean) => {
    const reqId = ++secondaryReqIdRef.current;
    const [detailRes, metricsRes] = await Promise.allSettled([
      api.getNode(nodeId),
      api.nodeMetrics(nodeId, 60),
    ]);
    if (reqId !== secondaryReqIdRef.current || currentNodeIdRef.current !== nodeId) return;
    if (detailRes.status === 'fulfilled' && updateFilesBaseline) {
      const fids = detailRes.value.file_ids ?? [];
      const cids = detailRes.value.cert_ids ?? [];
      setAttachedFiles(fids);
      setAttachedCerts(cids);
      setBaselineSig((prev) => {
        if (!prev) return prev;
        try {
          const parsed = JSON.parse(prev) as Record<string, unknown>;
          return JSON.stringify({ ...parsed, f: [...fids].sort(), c: [...cids].sort() });
        } catch {
          return prev;
        }
      });
    }
    if (metricsRes.status === 'fulfilled' && metricsRes.value.length >= 2) {
      const pts = metricsRes.value;
      const step = Math.max(1, Math.floor(pts.length / 14));
      const c: number[] = [];
      const m: number[] = [];
      for (let i = 0; i < pts.length; i += step) {
        const h = pts[i]?.payload?.host;
        c.push(Math.round((h?.cpu_usage_percent ?? 0) * 10) / 10);
        const tot = h?.memory_total_bytes ?? 0;
        const pct = tot > 0 ? Math.round(((h?.memory_used_bytes ?? 0) / tot) * 100) : 0;
        m.push(pct);
      }
      setCpuSeries(c.slice(-14));
      setMemSeries(m.slice(-14));
    } else {
      setCpuSeries([]);
      setMemSeries([]);
    }
  }, []);

  const openedNodeId = node?.id ?? null;

  useEffect(() => {
    if (!node) return;
    setTab(initialTab);
    setHeaderMenuOpen(false);
    setActionResult(null);
    setRotatedEnv(null);
    lastSparkSeenRef.current = node.last_seen_at ?? '';
    hydrateFromNode(node);
    void fetchSecondaryData(node.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedNodeId, initialTab]);

  // Append fresh 2-second live points to drawer CPU/RAM sparklines
  useEffect(() => {
    if (!node || !node.last_seen_at) return;
    if (node.last_seen_at === lastSparkSeenRef.current) return;
    lastSparkSeenRef.current = node.last_seen_at;
    const hostMetrics = node.last_metrics?.host;
    if (!hostMetrics) return;
    const nextCpu = Math.round((hostMetrics.cpu_usage_percent ?? 0) * 10) / 10;
    const tot = hostMetrics.memory_total_bytes ?? 0;
    const nextMem = tot > 0 ? Math.round(((hostMetrics.memory_used_bytes ?? 0) / tot) * 100) : 0;
    setCpuSeries((prev) => (prev.length >= 2 ? [...prev.slice(-15), nextCpu] : [nextCpu, nextCpu]));
    setMemSeries((prev) => (prev.length >= 2 ? [...prev.slice(-15), nextMem] : [nextMem, nextMem]));
  }, [node]);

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
      override_body: templateId ? null : overrideBody.trim() ? overrideBody : null,
      vars,
      file_ids: attachedFiles,
      cert_ids: attachedCerts,
    };
  }, [name, host, port, region, templateId, overrideBody, varsList, attachedFiles, attachedCerts]);

  const formValid =
    name.trim().length > 0 && host.trim().length > 0 && Number.isFinite(port) && port > 0 && port <= 65535;

  const handleSave = useCallback(
    async (alsoDeploy = false) => {
      if (!activeNode || !formValid) return;
      setBusyAction(alsoDeploy ? 'deploy' : 'save');
      try {
        let updatedName = activeNode.name;
        if (!alsoDeploy || isDirty) {
          const updated = await api.updateNode(activeNode.id, buildPayload());
          updatedName = updated.name;
          setBaselineSig(currentSig);
        }
        if (alsoDeploy) {
          const res = await api.deployNode(activeNode.id);
          setActionResult(res.result);
          notify(
            res.ok ? 'ok' : 'err',
            res.ok
              ? t('editNode.deployedToast', { name: updatedName })
              : t('editNode.deployErrToast', {
                  reason: res.result.rolled_back ? t('editNode.autoRollback') : res.result.stage,
                }),
          );
        } else {
          notify('ok', t('editNode.savedToast', { name: updatedName }));
        }
        await onRefresh();
        await fetchSecondaryData(activeNode.id, false);
      } catch (e) {
        notify('err', (e as Error).message);
      } finally {
        setBusyAction(null);
      }
    },
    [activeNode, buildPayload, currentSig, fetchSecondaryData, formValid, isDirty, notify, onRefresh, t],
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
        res.result.ok ? t('editNode.validToast') : t('editNode.invalidToast'),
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
        res.ok
          ? t('editNode.reloadOkToast', { name: activeNode.name })
          : (res.error ?? t('editNode.reloadErrToast')),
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
      await fetchSecondaryData(activeNode.id, false);
      notify('ok', t('editNode.statusRefreshed'));
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateCert = () => {
    setHeaderMenuOpen(false);
    if (!activeNode) return;
    onConfirm({
      title: t('editNode.rotateConfirmTitle', { name: activeNode.name }),
      description: t('editNode.rotateConfirmDesc'),
      confirmLabel: t('editNode.rotateConfirmBtn'),
      danger: true,
      onConfirm: async () => {
        const res = await api.rotateCert(activeNode.id);
        setRotatedEnv(res.agent_env_snippet);
        setTab('overview');
        notify('ok', t('editNode.rotateOkToast'));
      },
    });
  };

  const handleDelete = () => {
    setHeaderMenuOpen(false);
    if (!activeNode) return;
    onConfirm({
      title: t('nodes.deleteConfirmTitle', { name: activeNode.name }),
      description: t('editNode.deleteConfirmDesc'),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteNode(activeNode.id);
        setBaselineSig('');
        onClose();
        await onRefresh();
        notify('ok', t('nodes.deletedNode', { name: activeNode.name }));
      },
    });
  };

  const requestClose = () => {
    if (isDirty) {
      onConfirm({
        title: t('editNode.discardTitle'),
        description: t('editNode.discardDesc', { name: activeNode?.name ?? '' }),
        confirmLabel: t('editNode.discardBtn'),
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
  const streams = r?.pool?.active_streams || conns;
  const activeProfile = templates.find((t) => t.id === templateId);
  const livePreview = useMemo(
    () =>
      activeProfile
        ? renderTemplateLive(
            activeProfile.body,
            name,
            host,
            region,
            activeProfile.default_vars,
            varsList,
          )
        : null,
    [activeProfile, name, host, region, varsList],
  );
  const busy = busyAction !== null;
  const flag = regionFlag(activeNode?.region);
  const shortVersion = activeNode?.raddy_version?.replace(/^raddy\s+/i, 'v') ?? null;
  const varsCount = varsList.filter((v) => v.key.trim()).length;

  return (
    <Drawer
      open={Boolean(node)}
      onClose={requestClose}
      widthClass="max-w-[560px]"
      title={activeNode?.name ?? ''}
      headerLeading={
        activeNode && (
          <div
            title={
              activeNode.status === 'online'
                ? t('status.online')
                : activeNode.status === 'offline'
                  ? t('status.offline')
                  : t('status.degraded')
            }
            className="relative flex h-9 w-9 shrink-0 items-center justify-center text-2xl leading-none"
          >
            {flag ? <span>{flag}</span> : <Server className="h-5 w-5 text-[#8b93a7]" />}
            <span
              className={`absolute right-0 bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#161922] ${
                activeNode.status === 'online'
                  ? 'bg-emerald-400/95'
                  : activeNode.status === 'offline'
                    ? 'bg-rose-400/95'
                    : 'bg-amber-400/95'
              }`}
            />
          </div>
        )
      }
      headerExtra={
        activeNode && (
          <span
            aria-hidden={!isDirty}
            data-visible={isDirty ? 'true' : 'false'}
            className="dirty-pill inline-flex items-center whitespace-nowrap rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200"
          >
            {t('editNode.modified')}
          </span>
        )
      }
      subtitleNode={
        activeNode && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#7e8599] tabular-nums">
            <button
              type="button"
              onClick={() => {
                if (!copyText(`${activeNode.host}:${activeNode.agent_port}`)) return;
                setCopiedAddr(true);
                setTimeout(() => setCopiedAddr(false), 1500);
              }}
              title={t('editNode.copyAddr')}
              className="group inline-flex items-center gap-1 transition-colors hover:text-white"
            >
              <span>
                {activeNode.host}:{activeNode.agent_port}
              </span>
              {copiedAddr ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-75" />
              )}
            </button>
            {activeNode.agent_version && (
              <>
                <span className="text-[#4b5263]">·</span>
                <span>{t('editNode.agentVersion', { version: activeNode.agent_version })}</span>
              </>
            )}
            <span className="text-[#4b5263]">·</span>
            <span>{formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs, locale)}</span>
          </div>
        )
      }
      headerActions={
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePoll()}
            title={t('editNode.refreshMetrics')}
            className="rounded-xl bg-white/[0.04] p-2 text-[#8b93a7] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
          >
            <RefreshCw className={`h-4 w-4 ${busyAction === 'poll' ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setHeaderMenuOpen((v) => !v)}
            title={t('editNode.more')}
            className={`rounded-xl p-2 transition-colors ${
              headerMenuOpen
                ? 'bg-white/[0.1] text-white'
                : 'bg-white/[0.04] text-[#8b93a7] hover:bg-white/[0.09] hover:text-white'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {headerMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setHeaderMenuOpen(false)} />
              <div className="animate-toast-enter absolute right-0 top-full z-40 mt-2 w-52 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#181c26]/95 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl">
                <button
                  type="button"
                  onClick={handleRotateCert}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs text-[#d1d5db] transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <KeyRound className="h-3.5 w-3.5 text-[#7e8599]" />
                  {t('editNode.rotateKey')}
                </button>
                <div className="my-1 border-t border-white/[0.06]" />
                <button
                  type="button"
                  onClick={handleDelete}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs text-rose-300 transition-colors hover:bg-rose-500/12"
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                  {t('editNode.deleteNode')}
                </button>
              </div>
            </>
          )}
        </div>
      }
      headerBottom={<DrawerTabs tab={tab} onChange={setTab} />}
      footer={
        <>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleValidate()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#d1d5db] transition-colors hover:border-white/[0.12] hover:bg-white/[0.08] hover:text-white disabled:opacity-45"
            >
              {busyAction === 'validate' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 text-indigo-300" />
              )}
              Validate
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleReload()}
              title={t('editNode.reloadTitle')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#d1d5db] transition-colors hover:border-white/[0.12] hover:bg-white/[0.08] hover:text-white disabled:opacity-45"
            >
              <RotateCw className={`h-3.5 w-3.5 ${busyAction === 'reload' ? 'animate-spin' : ''}`} />
              Reload
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !isDirty || !formValid}
              onClick={() => void handleSave(false)}
              className={`${btnGhostCls} ${isDirty && formValid ? 'border-indigo-400/35 bg-indigo-500/12 text-indigo-200 hover:bg-indigo-500/20' : ''}`}
            >
              {busyAction === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {t('common.save')}
            </button>
            <button
              type="button"
              disabled={busy || !formValid}
              onClick={() => void handleSave(true)}
              className={btnPrimaryCls}
            >
              {busyAction === 'deploy' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              Deploy
            </button>
          </div>
        </>
      }
    >
      {/* Validate / Deploy Feedback */}
      {actionResult && (
        <div
          className={`mb-4 rounded-2xl border p-3.5 text-xs ${
            actionResult.ok
              ? 'border-emerald-400/20 bg-emerald-500/[0.07] text-emerald-200'
              : 'border-rose-400/25 bg-rose-500/[0.08] text-rose-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {actionResult.ok
                ? actionResult.dry_run
                  ? t('editNode.validateOk')
                  : t('editNode.appliedOk')
                : t('editNode.stageError', {
                    stage: actionResult.stage,
                    rollback: actionResult.rolled_back ? t('editNode.rolledBackSuffix') : '',
                  })}
            </span>
            <button
              type="button"
              onClick={() => setActionResult(null)}
              className="text-current opacity-60 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {(actionResult.stderr || actionResult.error || actionResult.stdout) && (
            <pre className="code-font mt-2 max-h-32 overflow-auto rounded-xl bg-black/25 p-2.5 text-[11px] leading-relaxed">
              {[actionResult.stdout, actionResult.stderr, actionResult.error]
                .filter(Boolean)
                .join('\n')
                .trim()}
            </pre>
          )}
        </div>
      )}

      {rotatedEnv && (
        <div className="mb-4">
          <CopyBox
            label={t('editNode.newEnvLabel')}
            value={rotatedEnv}
            onCopy={() => notify('ok', t('editNode.newEnvCopied'))}
          />
        </div>
      )}

      {tab === 'overview' && activeNode && (
        <div className="animate-page-enter space-y-5 text-xs">
          {/* 1. Live Health Hero (visual priority #1) */}
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              {/* CPU Tile */}
              <div className="flex flex-col justify-between gap-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#7e8599]">CPU</span>
                  {cpuSeries.length >= 2 && (
                    <Sparkline data={cpuSeries} color="#818CF8" width={62} height={18} />
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-2 tabular-nums">
                  <span className="text-2xl font-medium tracking-tight text-white">
                    {h?.cpu_usage_percent != null ? (
                      <AnimatedNumber
                        value={Math.round(cpu)}
                        format={(v) => `${Math.round(v)}%`}
                      />
                    ) : (
                      '—'
                    )}
                  </span>
                  {h?.load_avg_1m != null && (
                    <span className="text-[11px] text-[#697084]">
                      load{' '}
                      <AnimatedNumber
                        value={h.load_avg_1m}
                        format={(v) => v.toFixed(2)}
                      />
                    </span>
                  )}
                </div>
                <ProgressBar value={cpu} color="indigo" />
              </div>

              {/* RAM Tile */}
              <div className="flex flex-col justify-between gap-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#7e8599]">
                    {t('editNode.memory')}
                  </span>
                  {memSeries.length >= 2 && (
                    <Sparkline data={memSeries} color="#34D399" width={62} height={18} />
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-2 tabular-nums">
                  <span className="text-2xl font-medium tracking-tight text-white">
                    {memTotal > 0 ? (
                      <AnimatedNumber value={memPct} format={(v) => `${Math.round(v)}%`} />
                    ) : (
                      '—'
                    )}
                  </span>
                  {memTotal > 0 && (
                    <span className="truncate text-[11px] text-[#697084]">
                      {formatBytes(memUsed)} / {formatBytes(memTotal)}
                    </span>
                  )}
                </div>
                <ProgressBar value={memPct} color="emerald" />
              </div>
            </div>

            {/* Unified 3-column live metrics bar (V1 inline pairs) */}
            <div className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.95fr)_minmax(0,1.05fr)] divide-x divide-white/[0.06] rounded-2xl border border-white/[0.06] bg-[#11141c] py-4 tabular-nums">
              <div className="min-w-0 px-4">
                <div className="text-xs text-[#7e8599]">{t('editNode.streams')}</div>
                <div className="mt-2 flex items-baseline gap-1.5 whitespace-nowrap">
                  <AnimatedNumber
                    value={streams}
                    className="text-base font-medium tracking-tight text-white"
                  />
                  {((r?.pool?.waiters ?? 0) > 0 || (r?.pool?.active_conns ?? 0) > 0) && (
                    <span
                      className={`truncate text-xs ${
                        (r?.pool?.waiters ?? 0) > 0 ? 'text-amber-300' : 'text-[#697084]'
                      }`}
                    >
                      {(r?.pool?.waiters ?? 0) > 0
                        ? `+${r?.pool?.waiters}w`
                        : `/ ${r?.pool?.active_conns}c`}
                    </span>
                  )}
                </div>
              </div>
              <div className="min-w-0 px-4">
                <div className="text-xs text-[#7e8599]">{t('editNode.traffic')}</div>
                <div className="mt-2 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[14.5px] font-medium tracking-tight text-white">
                  <span className="whitespace-nowrap">
                    <span className="font-normal text-emerald-400/90">↓</span>
                    <AnimatedNumber
                      value={activeNode.status === 'online' ? (r?.stream?.bytes_in_per_sec ?? 0) : 0}
                      format={formatSpeed}
                    />
                  </span>
                  <span className="whitespace-nowrap">
                    <span className="font-normal text-indigo-400/90">↑</span>
                    <AnimatedNumber
                      value={
                        activeNode.status === 'online' ? (r?.stream?.bytes_out_per_sec ?? 0) : 0
                      }
                      format={formatSpeed}
                    />
                  </span>
                </div>
              </div>
              <div className="min-w-0 px-4">
                <div className="text-xs text-[#7e8599]">Raddy</div>
                <div className="mt-2 flex items-baseline whitespace-nowrap">
                  <span
                    title={shortVersion ?? undefined}
                    className="truncate text-[15px] font-medium tracking-tight text-white"
                  >
                    {shortVersion ?? '—'}
                  </span>
                </div>
              </div>
            </div>

            {activeNode.last_error && (
              <div className="rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-3 text-xs text-rose-200">
                {activeNode.last_error}
              </div>
            )}
          </div>

          {/* 2. Connection Details */}
          <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-[#eceef2]">
              <Server className="h-3.5 w-3.5 text-[#7e8599]" />
              <span>{t('editNode.connection')}</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('editNode.nodeName')}
                </label>
                <input value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.regionLabel')}
                </label>
                <RegionSelect value={region} onChange={setRegion} />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('editNode.hostAddr')}
                </label>
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  className={`${fieldCls} tabular-nums`}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.portLabel')}
                </label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className={`${fieldCls} tabular-nums`}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'config' && activeNode && (
        <div className="animate-page-enter space-y-5 text-xs">
          {/* 1. Custom Mist Glass Profile Selector */}
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex min-h-[28px] items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-[#eceef2]">
                <FileCode2 className="h-3.5 w-3.5 text-indigo-300" />
                <span>{t('editNode.profileTitle')}</span>
              </div>
              <button
                type="button"
                disabled={!activeProfile}
                tabIndex={activeProfile ? 0 : -1}
                onClick={() => activeProfile && onOpenProfileEditor(activeProfile.id)}
                className={`inline-flex items-center gap-1 rounded-lg bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-indigo-500/15 hover:text-indigo-200 ${
                  activeProfile
                    ? 'scale-100 opacity-100'
                    : 'pointer-events-none scale-95 opacity-0'
                }`}
              >
                {t('editNode.openEditor')}
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>

            <ProfileDropdown
              templates={templates}
              value={templateId}
              onChange={setTemplateId}
            />
          </div>

          {/* 2. Node Variables */}
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#eceef2]">
                {t('editNode.nodeVars')}{' '}
                <span className="ml-1 text-[11px] font-normal text-[#697084] tabular-nums">
                  {varsCount}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/12 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/20 hover:text-indigo-200"
              >
                <Plus className="h-3 w-3" />
                {t('common.add')}
              </button>
            </div>

            <VarsEditor
              rows={varsList}
              onChange={setVarsList}
              orderKey={`node:${activeNode.id}`}
              emptyText={t('editNode.varsEmpty')}
            />
          </div>

          {/* 3. Attached Certificates (only if any exist in panel) */}
          {certificates.length > 0 && (
            <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[#eceef2]">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-300/85" />
                  <span>{t('editNode.certs')}</span>
                  <span className="text-[11px] font-normal text-[#697084] tabular-nums">
                    {attachedCerts.length} / {certificates.length}
                  </span>
                </div>
              </div>
              <div className="space-y-1.5">
                {certificates.map((c) => {
                  const checked = attachedCerts.includes(c.id);
                  const snippet = `tls ${c.cert_path} ${c.key_path}`;
                  const dotCls =
                    c.status === 'valid'
                      ? 'bg-emerald-400'
                      : c.status === 'expiring'
                        ? 'bg-amber-400'
                        : c.status === 'issuing'
                          ? 'bg-indigo-400 animate-pulse'
                          : c.status === 'expired' || c.status === 'error'
                            ? 'bg-rose-400'
                            : 'bg-[#697084]';
                  return (
                    <div
                      key={c.id}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition-all ${
                        checked
                          ? 'border-indigo-400/30 bg-indigo-500/[0.08] text-white'
                          : 'border-white/[0.05] bg-[#0f1218] text-[#98a0b4] hover:border-white/[0.1]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setAttachedCerts((prev) =>
                            checked ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                          )
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-colors ${
                            checked
                              ? 'border-indigo-400 bg-indigo-500 text-white'
                              : 'border-white/15 bg-transparent'
                          }`}
                        >
                          {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                        </span>
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotCls}`} />
                        <span className="truncate font-medium">{c.name}</span>
                        <span className="hidden truncate text-[11px] text-[#697084] sm:inline">
                          {c.domains[0]}
                          {c.domains.length > 1 ? ` +${c.domains.length - 1}` : ''}
                        </span>
                      </button>
                      <button
                        type="button"
                        title={t('certs.copyTls')}
                        onClick={() => {
                          if (copyText(snippet)) {
                            setCopiedAttachment(`cert:${c.id}`);
                            notify('ok', t('certs.tlsCopied'));
                            setTimeout(
                              () =>
                                setCopiedAttachment((cur) =>
                                  cur === `cert:${c.id}` ? null : cur,
                                ),
                              1500,
                            );
                          }
                        }}
                        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-lg px-2 text-[11px] text-[#7e8599] transition-colors hover:bg-white/[0.06] hover:text-white"
                      >
                        {copiedAttachment === `cert:${c.id}` ? (
                          <Check className="h-3 w-3 text-emerald-300" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span className="hidden sm:inline">tls</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4. Attached Files (only if any exist in panel) */}
          {files.length > 0 && (
            <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
              <div className="text-xs font-medium text-[#eceef2]">
                {t('editNode.files')}{' '}
                <span className="ml-1 text-[11px] font-normal text-[#697084] tabular-nums">
                  {attachedFiles.length} / {files.length}
                </span>
              </div>
              <div className="space-y-1.5">
                {files.map((f) => {
                  const checked = attachedFiles.includes(f.id);
                  const path = `managed/${f.rel_path}`;
                  return (
                    <div
                      key={f.id}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition-all ${
                        checked
                          ? 'border-indigo-400/30 bg-indigo-500/[0.08] text-white'
                          : 'border-white/[0.05] bg-[#0f1218] text-[#98a0b4] hover:border-white/[0.1]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setAttachedFiles((prev) =>
                            checked ? prev.filter((id) => id !== f.id) : [...prev, f.id],
                          )
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-colors ${
                            checked
                              ? 'border-indigo-400 bg-indigo-500 text-white'
                              : 'border-white/15 bg-transparent'
                          }`}
                        >
                          {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                        </span>
                        <span className="truncate font-medium">{f.name}</span>
                      </button>
                      <button
                        type="button"
                        title={t('files.copyPath')}
                        onClick={() => {
                          if (copyText(path)) {
                            setCopiedAttachment(`file:${f.id}`);
                            setTimeout(
                              () =>
                                setCopiedAttachment((cur) =>
                                  cur === `file:${f.id}` ? null : cur,
                                ),
                              1500,
                            );
                          }
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-0.5 text-[11px] text-[#697084] transition-colors hover:bg-white/[0.06] hover:text-white"
                      >
                        <span className="max-w-[160px] truncate">{path}</span>
                        {copiedAttachment === `file:${f.id}` ? (
                          <Check className="h-3 w-3 text-emerald-300" />
                        ) : (
                          <Copy className="h-3 w-3 opacity-60" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Config Code Card (Read-only profile preview OR Editable custom config) */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#11141c]">
            {activeProfile && livePreview ? (
              <div>
                {livePreview.unresolved.length > 0 && (
                  <div className="border-b border-amber-400/20 bg-amber-500/[0.08] px-4 py-2 text-[11px] text-amber-200">
                    {t('editNode.unresolvedVars', { vars: livePreview.unresolved.join(', ') })}
                  </div>
                )}
                <CodeEditor
                  value={livePreview.rendered}
                  format={activeProfile.format}
                  readOnly
                  height="300px"
                />
              </div>
            ) : (
              <CodeEditor
                value={overrideBody}
                onChange={setOverrideBody}
                format={activeNode.format}
                height="300px"
              />
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}

export function ProfileDropdown({
  templates,
  value,
  onChange,
}: {
  templates: TemplateRow[];
  value: string;
  onChange: (next: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const selected = templates.find((t) => t.id === value) ?? null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-all duration-150 ${
          open
            ? 'border-indigo-400/50 bg-[#0d1017] ring-2 ring-indigo-500/15'
            : 'border-white/[0.08] bg-[#0e1118] hover:border-white/[0.14] hover:bg-[#10141d]'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <ProfileIcon format={selected ? selected.format : 'none'} />
          <span
            className={`truncate text-[13px] font-medium ${
              selected ? 'text-[#f3f4f6]' : 'text-[#7e8599]'
            }`}
          >
            {selected ? selected.name : t('editNode.noProfileCustom')}
          </span>
          {selected && (
            <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-[#98a0b4]">
              {selected.format === 'json' ? 'JSON' : 'Raddyfile'}
            </span>
          )}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#7e8599] transition-transform duration-200 ${
            open ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="animate-toast-enter absolute left-0 right-0 top-full z-40 mt-2 max-h-64 overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#181c26]/98 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl">
            {templates.map((t) => {
              const active = t.id === value;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    onChange(t.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${
                    active
                      ? 'bg-indigo-500/15 text-white'
                      : 'text-[#d1d5db] hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ProfileIcon format={t.format} />
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-xs font-medium">{t.name}</span>
                      <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#8b93a7]">
                        {t.format === 'json' ? 'JSON' : 'Raddyfile'}
                      </span>
                    </div>
                  </div>
                  {active && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
                </button>
              );
            })}

            {templates.length > 0 && <div className="my-1 border-t border-white/[0.06]" />}

            <button
              type="button"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                value === ''
                  ? 'bg-indigo-500/15 font-medium text-white'
                  : 'text-[#8b93a7] hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <ProfileIcon format="none" />
                <span>{t('editNode.noProfileCustom')}</span>
              </span>
              {value === '' && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function DrawerTabs({
  tab,
  onChange,
}: {
  tab: NodeDrawerTab;
  onChange: (next: NodeDrawerTab) => void;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<NodeDrawerTab>(tab);

  return (
    <div
      ref={containerRef}
      className="relative grid grid-cols-2 rounded-full border border-white/[0.06] bg-[#10131a] p-1"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-white/[0.11] opacity-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] will-change-transform"
      />
      {(
        [
          ['overview', t('editNode.tabOverview')],
          ['config', t('editNode.tabConfig')],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          ref={registerItem(id)}
          type="button"
          onClick={() => onChange(id)}
          className={`relative z-10 rounded-full py-1.5 text-center text-xs font-medium transition-colors duration-200 ${
            tab === id ? 'text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
