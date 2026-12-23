import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FileCode2,
  GitCompare,
  History,
  KeyRound,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Server,
  ShieldCheck,
  Terminal,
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
  type GlobalVarRow,
  type ManagedFileRow,
  type NodeDiffResponse,
  type NodeGroupRow,
  type NodeRow,
  type NodeSetupResponse,
  type RevisionRow,
  type TemplateRow,
} from '../../api';
import { SECRET_VAR_MASK, computeClientEffectiveVars } from '../../cascade';
import { EffectiveVarsInspector, NodeGroupBadge, NodeGroupDropdown } from '../CascadeUi';
import { CodeEditor } from '../CodeEditor';
import { useI18n } from '../../i18n';
import { computeSimpleLineDiff, renderTemplateForFormat } from '../../templateFormat';
import {
  AnimatedNumber,
  CopyBox,
  DirtyBadge,
  Drawer,
  DrawerTabs,
  OverflowMenu,
  ProfileIcon,
  ProgressBar,
  RegionSelect,
  Sparkline,
  VarsEditor,
  applySavedVarsOrder,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  formatUptime,
  inputCls,
  regionFlag,
  type ConfirmOptions,
} from '../ui';

export type NodeDrawerTab = 'overview' | 'config' | 'setup' | 'history';

const DRAWER_SPARK_LEN = 14;

function padDrawerSeries(values: number[]): number[] {
  if (values.length === 0) return [];
  if (values.length >= DRAWER_SPARK_LEN) return values.slice(-DRAWER_SPARK_LEN);
  const first = values[0];
  return [...Array<number>(DRAWER_SPARK_LEN - values.length).fill(first), ...values];
}

export function EditNodeModal({
  node,
  initialTab = 'overview',
  templates,
  files,
  certificates,
  globalVars,
  nodeGroups,
  onClose,
  onOpenProfileEditor,
  onOpenStats,
  onRefresh,
  onConfirm,
  notify,
}: {
  node: NodeRow | null;
  initialTab?: NodeDrawerTab;
  templates: TemplateRow[];
  files: ManagedFileRow[];
  certificates: CertificateRow[];
  globalVars: GlobalVarRow[];
  nodeGroups: NodeGroupRow[];
  onClose: () => void;
  onOpenProfileEditor: (profileId: string) => void;
  onOpenStats?: (nodeId: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [cachedNode, setCachedNode] = useState<NodeRow | null>(node);
  useEffect(() => {
    if (node) setCachedNode(node);
  }, [node]);
  const activeNode = node ?? cachedNode;

  const [tab, setTab] = useState<NodeDrawerTab>(initialTab);

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [portInput, setPortInput] = useState('8481');
  const [region, setRegion] = useState('');
  const [groupId, setGroupId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [customFormat, setCustomFormat] = useState<'caddyfile' | 'json'>('caddyfile');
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
  const secondaryAbortRef = useRef<AbortController | null>(null);
  const currentNodeIdRef = useRef<string | null>(node?.id ?? null);
  const filesTouchedRef = useRef(false);
  const certsTouchedRef = useRef(false);
  const copiedAddrTimerRef = useRef<number | null>(null);
  const copiedAttachmentTimerRef = useRef<number | null>(null);

  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const [expandedRevId, setExpandedRevId] = useState<string | null>(null);
  const [liveConfig, setLiveConfig] = useState<{
    path: string;
    exists: boolean;
    content: string;
    sha256: string | null;
  } | null>(null);
  const [liveConfigLoading, setLiveConfigLoading] = useState(false);
  const [liveConfigError, setLiveConfigError] = useState<string | null>(null);
  const [liveConfigExpanded, setLiveConfigExpanded] = useState(false);

  const [actionResult, setActionResult] = useState<DeployResult | null>(null);
  const [setupData, setSetupData] = useState<NodeSetupResponse | null>(null);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<'compose' | 'env' | 'systemd'>('compose');
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffBase, setDiffBase] = useState<NodeDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  useEffect(() => {
    currentNodeIdRef.current = node?.id ?? null;
  }, [node?.id]);

  useEffect(() => {
    return () => {
      secondaryAbortRef.current?.abort();
      if (copiedAddrTimerRef.current !== null) window.clearTimeout(copiedAddrTimerRef.current);
      if (copiedAttachmentTimerRef.current !== null) {
        window.clearTimeout(copiedAttachmentTimerRef.current);
      }
    };
  }, []);

  const makeSig = (
    n: string,
    h: string,
    p: string,
    r: string,
    gId: string,
    tId: string,
    fmt: 'caddyfile' | 'json',
    ov: string,
    v: Array<{ key: string; value: string }>,
    f: string[],
    c: string[],
  ) =>
    JSON.stringify({
      n: n.trim(),
      h: h.trim(),
      p: p.trim(),
      r: r.trim(),
      g: gId,
      t: tId,
      fmt: tId ? '' : fmt,
      ov: tId ? '' : ov.trim(),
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
        portInput,
        region,
        groupId,
        templateId,
        customFormat,
        overrideBody,
        varsList,
        attachedFiles,
        attachedCerts,
      ),
    [
      name,
      host,
      portInput,
      region,
      groupId,
      templateId,
      customFormat,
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
    const effectiveGroupId = src.group_id ?? '';
    const portStr = String(src.agent_port);
    filesTouchedRef.current = false;
    certsTouchedRef.current = false;
    setName(src.name);
    setHost(src.host);
    setPortInput(portStr);
    setRegion(src.region ?? '');
    setGroupId(effectiveGroupId);
    setTemplateId(effectiveTemplateId);
    setCustomFormat(src.format);
    setOverrideBody(src.override_body ?? '');
    setVarsList(vars);
    setAttachedFiles(fids);
    setAttachedCerts(cids);
    setBaselineSig(
      makeSig(
        src.name,
        src.host,
        portStr,
        src.region ?? '',
        effectiveGroupId,
        effectiveTemplateId,
        src.format,
        src.override_body ?? '',
        vars,
        fids,
        cids,
      ),
    );
  }, []);

  const fetchSecondaryData = useCallback(async (nodeId: string, updateFilesBaseline: boolean) => {
    secondaryAbortRef.current?.abort();
    const controller = new AbortController();
    secondaryAbortRef.current = controller;
    const reqId = ++secondaryReqIdRef.current;
    const [detailRes, metricsRes] = await Promise.allSettled([
      api.getNode(nodeId),
      api.nodeMetrics(nodeId, 60, controller.signal),
    ]);
    if (
      controller.signal.aborted ||
      reqId !== secondaryReqIdRef.current ||
      currentNodeIdRef.current !== nodeId
    ) {
      return;
    }
    if (detailRes.status === 'fulfilled' && updateFilesBaseline) {
      const fids = detailRes.value.file_ids ?? [];
      const cids = detailRes.value.cert_ids ?? [];
      if (!filesTouchedRef.current) setAttachedFiles(fids);
      if (!certsTouchedRef.current) setAttachedCerts(cids);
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
      const step = Math.max(1, Math.floor(pts.length / DRAWER_SPARK_LEN));
      const c: number[] = [];
      const m: number[] = [];
      for (let i = 0; i < pts.length; i += step) {
        const h = pts[i]?.payload?.host;
        c.push(Math.round((h?.cpu_usage_percent ?? 0) * 10) / 10);
        const tot = h?.memory_total_bytes ?? 0;
        const pct = tot > 0 ? Math.round(((h?.memory_used_bytes ?? 0) / tot) * 100) : 0;
        m.push(pct);
      }
      setCpuSeries(padDrawerSeries(c));
      setMemSeries(padDrawerSeries(m));
    } else {
      setCpuSeries([]);
      setMemSeries([]);
    }
  }, []);

  const fetchSetupData = useCallback(async (nodeId: string) => {
    setSetupLoading(true);
    setSetupError(null);
    try {
      const res = await api.nodeSetup(nodeId);
      if (currentNodeIdRef.current !== nodeId) return;
      setSetupData(res);
    } catch (e) {
      if (currentNodeIdRef.current !== nodeId) return;
      setSetupError(e instanceof Error ? e.message : String(e));
    } finally {
      if (currentNodeIdRef.current === nodeId) {
        setSetupLoading(false);
      }
    }
  }, []);

  const fetchHistoryData = useCallback(async (nodeId: string) => {
    setRevisionsLoading(true);
    setLiveConfigLoading(true);
    setLiveConfigError(null);
    const [revRes, liveRes] = await Promise.allSettled([
      api.revisions(nodeId),
      api.liveConfig(nodeId),
    ]);
    if (currentNodeIdRef.current !== nodeId) return;
    if (revRes.status === 'fulfilled') {
      setRevisions(revRes.value);
    }
    if (liveRes.status === 'fulfilled') {
      setLiveConfig(liveRes.value);
    } else {
      setLiveConfig(null);
      setLiveConfigError(
        liveRes.reason instanceof Error ? liveRes.reason.message : String(liveRes.reason),
      );
    }
    setRevisionsLoading(false);
    setLiveConfigLoading(false);
  }, []);

  const openedNodeId = node?.id ?? null;

  useEffect(() => {
    if (!node) {
      secondaryAbortRef.current?.abort();
      return;
    }
    setTab(initialTab);
    setActionResult(null);
    setSetupData(null);
    setSetupError(null);
    setSnippetTab('compose');
    setDiffOpen(false);
    setDiffBase(null);
    setRevisions([]);
    setExpandedRevId(null);
    setLiveConfig(null);
    setLiveConfigError(null);
    setLiveConfigExpanded(false);
    lastSparkSeenRef.current = node.last_seen_at ?? '';
    hydrateFromNode(node);
    void fetchSecondaryData(node.id, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedNodeId, initialTab]);

  useEffect(() => {
    if (!openedNodeId || tab !== 'history') return;
    void fetchHistoryData(openedNodeId);
  }, [openedNodeId, tab, fetchHistoryData]);

  useEffect(() => {
    if (!openedNodeId || tab !== 'setup') return;
    void fetchSetupData(openedNodeId);
  }, [openedNodeId, tab, fetchSetupData]);

  // Append fresh live points to drawer CPU/RAM sparklines in a fixed-length ring buffer
  useEffect(() => {
    if (!node || !node.last_seen_at) return;
    if (node.last_seen_at === lastSparkSeenRef.current) return;
    lastSparkSeenRef.current = node.last_seen_at;
    const hostMetrics = node.last_metrics?.host;
    if (!hostMetrics) return;
    const nextCpu = Math.round((hostMetrics.cpu_usage_percent ?? 0) * 10) / 10;
    const tot = hostMetrics.memory_total_bytes ?? 0;
    const nextMem = tot > 0 ? Math.round(((hostMetrics.memory_used_bytes ?? 0) / tot) * 100) : 0;
    setCpuSeries((prev) =>
      prev.length >= DRAWER_SPARK_LEN
        ? [...prev.slice(-(DRAWER_SPARK_LEN - 1)), nextCpu]
        : padDrawerSeries([...prev, nextCpu]),
    );
    setMemSeries((prev) =>
      prev.length >= DRAWER_SPARK_LEN
        ? [...prev.slice(-(DRAWER_SPARK_LEN - 1)), nextMem]
        : padDrawerSeries([...prev, nextMem]),
    );
  }, [node]);

  const parsedPort = Number(portInput.trim());
  const portValid =
    portInput.trim().length > 0 &&
    Number.isInteger(parsedPort) &&
    parsedPort >= 1 &&
    parsedPort <= 65535;

  const activeProfile = templates.find((tpl) => tpl.id === templateId);
  const selectedGroup = useMemo(
    () => nodeGroups.find((g) => g.id === groupId) ?? null,
    [nodeGroups, groupId],
  );

  const buildPayload = useCallback(() => {
    const vars: Record<string, string> = {};
    for (const row of varsList) {
      if (row.key.trim()) vars[row.key.trim()] = row.value;
    }
    return {
      name: name.trim(),
      host: host.trim(),
      agent_port: parsedPort,
      region: region.trim(),
      group_id: groupId || null,
      template_id: templateId || null,
      format: activeProfile ? activeProfile.format : customFormat,
      override_body: templateId ? null : overrideBody.trim() ? overrideBody : null,
      vars,
      file_ids: attachedFiles,
      cert_ids: attachedCerts,
    };
  }, [
    name,
    host,
    parsedPort,
    region,
    groupId,
    templateId,
    activeProfile,
    customFormat,
    overrideBody,
    varsList,
    attachedFiles,
    attachedCerts,
  ]);

  const formValid = name.trim().length > 0 && host.trim().length > 0 && portValid;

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
          if (res.ok && diffOpen) {
            setDiffOpen(false);
            setDiffBase(null);
          }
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
        if (tab === 'history') {
          void fetchHistoryData(activeNode.id);
        } else if (tab === 'setup' || setupData !== null) {
          void fetchSetupData(activeNode.id);
        }
      } catch (e) {
        notify('err', (e as Error).message);
      } finally {
        setBusyAction(null);
      }
    },
    [
      activeNode,
      buildPayload,
      currentSig,
      diffOpen,
      fetchHistoryData,
      fetchSecondaryData,
      fetchSetupData,
      formValid,
      isDirty,
      notify,
      onRefresh,
      setupData,
      t,
      tab,
    ],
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
    if (!activeNode) return;
    onConfirm({
      title: t('editNode.rotateConfirmTitle', { name: activeNode.name }),
      description: t('editNode.rotateConfirmDesc'),
      confirmLabel: t('editNode.rotateConfirmBtn'),
      danger: true,
      onConfirm: async () => {
        const res = await api.rotateCert(activeNode.id);
        setSetupData({
          has_stored_cert: true,
          cert_sha256: res.cert_sha256 ?? null,
          agent_port: parsedPort || activeNode.agent_port,
          format: activeProfile ? activeProfile.format : customFormat,
          node_cert: res.node_cert,
          agent_compose_yaml: res.agent_compose_yaml,
          agent_env_snippet: res.agent_env_snippet,
          agent_systemd_snippet: res.agent_systemd_snippet ?? null,
        });
        setSetupError(null);
        setSnippetTab('compose');
        setTab('setup');
        await onRefresh();
        notify('ok', t('editNode.rotateOkToast'));
      },
    });
  };

  const handleRollback = (rev: RevisionRow) => {
    if (!activeNode) return;
    onConfirm({
      title: t('editNode.rollbackConfirmTitle', { name: activeNode.name, rev: rev.revision_num }),
      description: t('editNode.rollbackConfirmDesc', { rev: rev.revision_num }),
      confirmLabel: t('editNode.rollbackBtn'),
      danger: true,
      onConfirm: async () => {
        setBusyAction('rollback');
        try {
          const res = await api.rollback(activeNode.id, rev.id);
          setActionResult(res.result);
          notify(
            res.ok ? 'ok' : 'err',
            res.ok
              ? t('editNode.rollbackOkToast', { rev: res.revision_num })
              : t('editNode.rollbackErrToast', {
                  reason: res.result.rolled_back ? t('editNode.autoRollback') : res.result.stage,
                }),
          );
          await onRefresh();
          await fetchHistoryData(activeNode.id);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleDelete = () => {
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
  const effectivePreview = useMemo(
    () =>
      computeClientEffectiveVars({
        templateBody: activeProfile ? activeProfile.body : overrideBody,
        globalVars,
        profileDefaults: activeProfile?.default_vars ?? null,
        group: selectedGroup,
        nodeVarsList: varsList,
        nodeName: name,
        nodeHost: host,
        nodeRegion: region,
      }),
    [activeProfile, overrideBody, globalVars, selectedGroup, varsList, name, host, region],
  );

  const livePreview = useMemo(() => {
    if (!activeProfile) return null;
    const globalMap = new Map<string, string>();
    for (const gv of globalVars) {
      globalMap.set(gv.key, gv.is_secret ? SECRET_VAR_MASK : gv.value);
    }
    const groupMap = new Map<string, string>();
    if (selectedGroup) {
      for (const [k, v] of Object.entries(selectedGroup.vars ?? {})) {
        groupMap.set(k, typeof v === 'string' ? v : String(v));
      }
      for (const sk of selectedGroup.secret_var_keys ?? []) {
        groupMap.set(sk, SECRET_VAR_MASK);
      }
    }
    return renderTemplateForFormat(
      activeProfile.format,
      activeProfile.body,
      name,
      host,
      region,
      activeProfile.default_vars,
      varsList,
      false,
      {
        globalVars: globalMap,
        groupVars: groupMap,
        nodeGroup: selectedGroup?.name ?? '',
      },
    );
  }, [activeProfile, globalVars, selectedGroup, name, host, region, varsList]);

  const diffData = useMemo<NodeDiffResponse | null>(() => {
    if (!diffBase) return null;
    if (!isDirty) return diffBase;
    const baselineText = diffBase.diff.lines
      .filter((l) => l.kind !== 'add')
      .map((l) => l.text)
      .join('\n');
    const draftRendered = activeProfile ? (livePreview?.rendered ?? '') : overrideBody;
    const origFilesSorted = [...(activeNode?.file_ids ?? [])].sort().join(',');
    const curFilesSorted = [...attachedFiles].sort().join(',');
    const origCertsSorted = [...(activeNode?.cert_ids ?? [])].sort().join(',');
    const curCertsSorted = [...attachedCerts].sort().join(',');
    return {
      ...diffBase,
      format: activeProfile ? activeProfile.format : customFormat,
      files_changed:
        diffBase.files_changed ||
        origFilesSorted !== curFilesSorted ||
        origCertsSorted !== curCertsSorted,
      diff: computeSimpleLineDiff(baselineText, draftRendered),
    };
  }, [
    diffBase,
    isDirty,
    activeProfile,
    livePreview?.rendered,
    overrideBody,
    customFormat,
    activeNode?.file_ids,
    activeNode?.cert_ids,
    attachedFiles,
    attachedCerts,
  ]);

  const editorCompletionVars = useMemo(
    () => effectivePreview.variables.map((v) => v.key),
    [effectivePreview.variables],
  );
  const editorCompletionPaths = useMemo(
    () => [
      ...files.map((f) => `managed/${f.rel_path}`),
      ...certificates.flatMap((c) => [c.cert_path, c.key_path]),
    ],
    [files, certificates],
  );

  const toggleDiffPreview = async () => {
    if (!activeNode) return;
    if (diffOpen) {
      setDiffOpen(false);
      return;
    }
    setDiffOpen(true);
    setDiffLoading(true);
    try {
      const serverDiff = await api.nodeDiff(activeNode.id);
      setDiffBase(serverDiff);
    } catch (e) {
      notify('err', (e as Error).message);
      setDiffOpen(false);
    } finally {
      setDiffLoading(false);
    }
  };
  const busy = busyAction !== null;
  const flag = regionFlag(activeNode?.region);
  const shortVersion = activeNode?.raddy_version?.replace(/^raddy\s+/i, 'v') ?? null;
  const varsCount = varsList.filter((v) => v.key.trim()).length;

  return (
    <Drawer
      open={Boolean(node)}
      onClose={requestClose}
      size="md"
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
      headerExtra={activeNode && <DirtyBadge visible={isDirty} label={t('editNode.modified')} />}
      subtitleNode={
        activeNode && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#7e8599] tabular-nums">
            <button
              type="button"
              onClick={() => {
                if (!copyText(`${activeNode.host}:${activeNode.agent_port}`)) return;
                setCopiedAddr(true);
                if (copiedAddrTimerRef.current !== null) {
                  window.clearTimeout(copiedAddrTimerRef.current);
                }
                copiedAddrTimerRef.current = window.setTimeout(() => {
                  copiedAddrTimerRef.current = null;
                  setCopiedAddr(false);
                }, 1500);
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
            <span>{formatUptime(r?.since_reload_seconds ?? r?.uptime_seconds, locale)}</span>
            {selectedGroup && (
              <>
                <span className="text-[#4b5263]">·</span>
                <NodeGroupBadge
                  name={selectedGroup.name}
                  color={selectedGroup.color}
                  compact
                />
              </>
            )}
            {activeNode.drifted && (activeNode.drift_reasons?.length ?? 0) > 0 && (
              <>
                <span className="text-[#4b5263]">·</span>
                <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-200">
                  drift: {(activeNode.drift_reasons ?? []).join(', ')}
                </span>
              </>
            )}
          </div>
        )
      }
      headerActions={
        <div className="flex items-center gap-1.5">
          {onOpenStats && activeNode && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onOpenStats(activeNode.id)}
              title={t('editNode.openStats')}
              aria-label={t('editNode.openStats')}
              className="rounded-xl bg-white/[0.04] p-2 text-[#8b93a7] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
            >
              <BarChart3 className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePoll()}
            title={t('editNode.refreshMetrics')}
            className="rounded-xl bg-white/[0.04] p-2 text-[#8b93a7] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
          >
            <RefreshCw className={`h-4 w-4 ${busyAction === 'poll' ? 'animate-spin' : ''}`} />
          </button>

          <OverflowMenu
            title={t('editNode.more')}
            items={[
              {
                label: t('editNode.tabSetup'),
                icon: <Terminal className="h-3.5 w-3.5 text-[#7e8599]" />,
                onClick: () => setTab('setup'),
              },
              {
                label: t('editNode.rotateKey'),
                icon: <KeyRound className="h-3.5 w-3.5 text-[#7e8599]" />,
                onClick: handleRotateCert,
              },
              {
                label: t('editNode.deleteNode'),
                icon: <Trash2 className="h-3.5 w-3.5 text-rose-400" />,
                danger: true,
                dividerBefore: true,
                onClick: handleDelete,
              },
            ]}
          />
        </div>
      }
      headerBottom={
        <DrawerTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: t('editNode.tabOverview') },
            { id: 'config', label: t('editNode.tabConfig') },
            { id: 'setup', label: t('editNode.tabSetup') },
            { id: 'history', label: t('editNode.tabHistory') },
          ]}
        />
      }
      footer={
        <>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleValidate()}
              className={`${btnGhostCls} !px-3`}
            >
              {busyAction === 'validate' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5 text-indigo-300" />
              )}
              {t('editNode.validate')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleReload()}
              title={t('editNode.reloadTitle')}
              className={`${btnGhostCls} !px-3`}
            >
              <RotateCw className={`h-3.5 w-3.5 ${busyAction === 'reload' ? 'animate-spin' : ''}`} />
              {t('editNode.reload')}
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
              {t('editNode.deploy')}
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
                      {t('editNode.load')}{' '}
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
                      value={
                        activeNode.status === 'online'
                          ? (r?.stream?.bytes_in_per_sec ?? 0) +
                            (activeNode.last_metrics?.rates?.http_rx_bps ?? 0)
                          : 0
                      }
                      format={formatSpeed}
                    />
                  </span>
                  <span className="whitespace-nowrap">
                    <span className="font-normal text-indigo-400/90">↑</span>
                    <AnimatedNumber
                      value={
                        activeNode.status === 'online'
                          ? (r?.stream?.bytes_out_per_sec ?? 0) +
                            (activeNode.last_metrics?.rates?.http_tx_bps ?? 0)
                          : 0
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
                <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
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
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.portLabel')}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="8481"
                  value={portInput}
                  onChange={(e) => setPortInput(e.target.value.replace(/[^\d]/g, ''))}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('cascade.groupLabel')}
              </label>
              <NodeGroupDropdown
                groups={nodeGroups}
                value={groupId}
                onChange={setGroupId}
              />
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

            <div className="space-y-2 border-t border-white/[0.06] pt-3">
              <div className="flex items-center gap-2 text-xs font-medium text-[#eceef2]">
                <Layers className="h-3.5 w-3.5 text-emerald-300" />
                <span>{t('cascade.groupLabel')}</span>
              </div>
              <NodeGroupDropdown
                groups={nodeGroups}
                value={groupId}
                onChange={setGroupId}
              />
            </div>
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

          {/* 2b. Effective 4-Layer Variable Cascade Inspector */}
          <EffectiveVarsInspector preview={effectivePreview} />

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
                        onClick={() => {
                          certsTouchedRef.current = true;
                          setAttachedCerts((prev) =>
                            checked ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                          );
                        }}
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
                            if (copiedAttachmentTimerRef.current !== null) {
                              window.clearTimeout(copiedAttachmentTimerRef.current);
                            }
                            copiedAttachmentTimerRef.current = window.setTimeout(() => {
                              copiedAttachmentTimerRef.current = null;
                              setCopiedAttachment((cur) => (cur === `cert:${c.id}` ? null : cur));
                            }, 1500);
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
                        onClick={() => {
                          filesTouchedRef.current = true;
                          setAttachedFiles((prev) =>
                            checked ? prev.filter((id) => id !== f.id) : [...prev, f.id],
                          );
                        }}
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
                            if (copiedAttachmentTimerRef.current !== null) {
                              window.clearTimeout(copiedAttachmentTimerRef.current);
                            }
                            copiedAttachmentTimerRef.current = window.setTimeout(() => {
                              copiedAttachmentTimerRef.current = null;
                              setCopiedAttachment((cur) => (cur === `file:${f.id}` ? null : cur));
                            }, 1500);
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

          {/* 3. Config Code Card (Read-only profile preview OR Editable custom config) + Diff Preview */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#11141c]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-[#eceef2]">
                  {diffOpen ? t('editNode.diffTitle') : t('home.config')}
                </span>
                {diffOpen && diffData && (
                  <>
                    <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10.5px] text-[#8b93a7]">
                      {diffData.baseline_source === 'live_agent'
                        ? t('editNode.diffSourceLive')
                        : diffData.baseline_source === 'last_revision'
                          ? t('editNode.diffSourceRev')
                          : t('editNode.diffSourceNone')}
                    </span>
                    {(diffData.diff.added_count > 0 || diffData.diff.removed_count > 0) && (
                      <span className="code-font flex items-center gap-1.5 text-[11px] tabular-nums">
                        <span className="text-emerald-300">+{diffData.diff.added_count}</span>
                        <span className="text-rose-300">-{diffData.diff.removed_count}</span>
                      </span>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                {!activeProfile && !diffOpen && (
                  <div className="inline-flex rounded-lg border border-white/[0.06] bg-[#0f1218] p-0.5">
                    {(['caddyfile', 'json'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setCustomFormat(fmt)}
                        className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                          customFormat === fmt
                            ? 'bg-white/[0.11] text-white'
                            : 'text-[#7e8599] hover:text-[#d8dce6]'
                        }`}
                      >
                        {fmt === 'json' ? 'raddy.json' : 'Raddyfile'}
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void toggleDiffPreview()}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    diffOpen
                      ? 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200'
                      : 'border-white/[0.07] bg-white/[0.04] text-[#c8cdd8] hover:bg-white/[0.09] hover:text-white'
                  }`}
                >
                  <GitCompare className="h-3 w-3" />
                  <span>
                    {diffOpen ? t('editNode.hideDiffBtn') : t('editNode.diffPreviewBtn')}
                  </span>
                </button>
              </div>
            </div>

            {diffOpen ? (
              diffLoading ? (
                <div className="flex h-[260px] items-center justify-center text-xs text-[#7e8599]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-300" />
                  {t('common.loading')}
                </div>
              ) : diffData ? (
                <div>
                  {diffData.files_changed && (
                    <div className="border-b border-amber-400/20 bg-amber-500/[0.08] px-4 py-2 text-[11px] text-amber-200">
                      {t('editNode.diffFilesChanged', { count: diffData.files.length })}
                    </div>
                  )}
                  {!diffData.diff.has_changes ? (
                    <div className="px-4 py-8 text-center text-xs text-[#7e8599]">
                      {t('editNode.diffNoChanges')}
                    </div>
                  ) : (
                    <div className="code-font max-h-[320px] overflow-auto bg-[#0d1017] py-2 text-[11.5px] leading-relaxed">
                      {diffData.diff.lines.map((line, idx) => {
                        const rowCls =
                          line.kind === 'add'
                            ? 'bg-emerald-500/[0.11] text-emerald-200'
                            : line.kind === 'remove'
                              ? 'bg-rose-500/[0.12] text-rose-200'
                              : 'text-[#8b93a7]';
                        const prefix =
                          line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' ';
                        return (
                          <div
                            key={idx}
                            className={`flex items-start px-3 py-0.5 whitespace-pre ${rowCls}`}
                          >
                            <span className="w-8 shrink-0 select-none pr-2 text-right text-[10px] opacity-55 tabular-nums">
                              {line.old_line ?? ''}
                            </span>
                            <span className="w-8 shrink-0 select-none pr-2 text-right text-[10px] opacity-55 tabular-nums">
                              {line.new_line ?? ''}
                            </span>
                            <span className="w-4 shrink-0 select-none font-semibold">{prefix}</span>
                            <span className="min-w-0 flex-1">{line.text}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null
            ) : activeProfile && livePreview ? (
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
                format={customFormat}
                height="300px"
                completionVars={editorCompletionVars}
                completionPaths={editorCompletionPaths}
              />
            )}
          </div>
        </div>
      )}

      {tab === 'setup' && activeNode && (
        <div className="animate-page-enter space-y-4 text-xs">
          {/* Address-free SHA-256 pinned NODE_CERT summary card */}
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium text-[#eceef2]">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{t('editNode.setupTitle')}</span>
              </div>
              {setupData?.cert_sha256 && (
                <span
                  title={setupData.cert_sha256}
                  className="code-font rounded-lg border border-white/[0.06] bg-[#0e1118] px-2 py-0.5 text-[10.5px] text-[#98a0b4]"
                >
                  {t('editNode.setupCertShaLabel')}: {setupData.cert_sha256.slice(0, 12)}…
                </span>
              )}
            </div>
            <p className="text-[11.5px] leading-relaxed text-[#838a9c]">
              {t('editNode.setupAddressFreeHint')}
            </p>
          </div>

          {setupError ? (
            <div className="rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-3 text-xs text-rose-200">
              {setupError}
            </div>
          ) : setupLoading && !setupData ? (
            <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] py-8 text-center text-xs text-[#697084]">
              {t('common.loading')}
            </div>
          ) : setupData && !setupData.has_stored_cert ? (
            <div className="space-y-3.5 rounded-2xl border border-amber-400/20 bg-amber-500/[0.05] p-4">
              <div>
                <div className="font-medium text-amber-100">
                  {t('editNode.setupLegacyNoCertTitle')}
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-amber-200/80">
                  {t('editNode.setupLegacyNoCertDesc')}
                </p>
              </div>
              <button type="button" onClick={handleRotateCert} className={btnPrimaryCls}>
                <KeyRound className="h-3.5 w-3.5" />
                <span>{t('editNode.setupGenerateBtn')}</span>
              </button>
            </div>
          ) : (
            setupData && (
              <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-xl border border-white/[0.06] bg-[#0e1118] p-0.5">
                    {(
                      [
                        ['compose', t('createNode.tabCompose')],
                        ['env', t('createNode.tabEnv')],
                        ['systemd', t('createNode.tabSystemd')],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setSnippetTab(id)}
                        className={`rounded-lg px-3 py-1 text-[11.5px] font-medium transition-colors ${
                          snippetTab === id
                            ? 'bg-white/[0.11] text-white'
                            : 'text-[#7e8599] hover:text-[#d8dce6]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleRotateCert}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-[11.5px] font-medium text-[#d8dce6] transition-colors hover:border-white/[0.15] hover:bg-white/[0.08] hover:text-white"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-[#98a0b4]" />
                    <span>{t('editNode.setupRotateBtn')}</span>
                  </button>
                </div>

                <CopyBox
                  label={
                    snippetTab === 'compose'
                      ? t('createNode.composeLabel')
                      : snippetTab === 'env'
                        ? t('createNode.envLabel')
                        : t('createNode.systemdLabel')
                  }
                  value={
                    snippetTab === 'compose'
                      ? (setupData.agent_compose_yaml ?? '')
                      : snippetTab === 'env'
                        ? (setupData.agent_env_snippet ?? '')
                        : (setupData.agent_systemd_snippet ?? setupData.agent_env_snippet ?? '')
                  }
                  maxHeightClass="max-h-80"
                  onCopy={() =>
                    notify(
                      'ok',
                      snippetTab === 'compose'
                        ? t('createNode.composeCopied')
                        : snippetTab === 'env'
                          ? t('createNode.envCopied')
                          : t('createNode.systemdCopied'),
                    )
                  }
                />

                {snippetTab === 'systemd' && (
                  <p className="text-[11px] leading-relaxed text-[#7e8599]">
                    {t('createNode.systemdHint')}
                  </p>
                )}
              </div>
            )
          )}
        </div>
      )}

      {tab === 'history' && activeNode && (
        <div className="animate-page-enter space-y-5 text-xs">
          {/* 1. Live Config on Node */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#11141c]">
            <div className="flex items-center justify-between gap-2 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
                <span className="font-medium text-[#eceef2]">{t('editNode.liveConfigTitle')}</span>
                {liveConfig?.sha256 && (
                  <span className="code-font truncate rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10.5px] text-[#7e8599]">
                    {liveConfig.sha256.slice(0, 10)}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {liveConfig?.exists && (
                  <button
                    type="button"
                    onClick={() => setLiveConfigExpanded((v) => !v)}
                    className="rounded-lg bg-white/[0.05] px-2.5 py-1 text-[11px] text-[#c8cdd8] transition-colors hover:bg-white/[0.1] hover:text-white"
                  >
                    {liveConfigExpanded ? t('editNode.hideConfig') : t('editNode.viewConfig')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={liveConfigLoading}
                  onClick={() => void fetchHistoryData(activeNode.id)}
                  title={t('editNode.liveConfigRefresh')}
                  className="rounded-lg bg-white/[0.05] p-1.5 text-[#8b93a7] transition-colors hover:bg-white/[0.1] hover:text-white disabled:opacity-45"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${liveConfigLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {liveConfigError ? (
              <div className="border-t border-white/[0.06] px-4 py-3 text-[11.5px] text-rose-200/90">
                {liveConfigError}
              </div>
            ) : liveConfigLoading && !liveConfig ? (
              <div className="border-t border-white/[0.06] px-4 py-4 text-[11.5px] text-[#7e8599]">
                {t('common.loading')}
              </div>
            ) : liveConfig && !liveConfig.exists ? (
              <div className="border-t border-white/[0.06] px-4 py-3 text-[11.5px] text-[#7e8599]">
                {t('editNode.liveConfigMissing')} ({liveConfig.path})
              </div>
            ) : (
              liveConfig &&
              liveConfigExpanded && (
                <div className="border-t border-white/[0.06]">
                  <div className="border-b border-white/[0.05] bg-[#0e1118] px-4 py-1.5 text-[11px] text-[#7e8599]">
                    {liveConfig.path}
                  </div>
                  <CodeEditor
                    value={liveConfig.content}
                    format={liveConfig.path.endsWith('.json') ? 'json' : 'caddyfile'}
                    readOnly
                    height="240px"
                  />
                </div>
              )
            )}
          </div>

          {/* 2. Config Revisions & Rollback */}
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium text-[#eceef2]">
                <History className="h-3.5 w-3.5 text-[#7e8599]" />
                <span>{t('editNode.revisionsTitle')}</span>
                <span className="text-[11px] font-normal text-[#697084] tabular-nums">
                  {revisions.length}
                </span>
              </div>
            </div>

            {revisionsLoading && revisions.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#697084]">{t('common.loading')}</div>
            ) : revisions.length === 0 ? (
              <div className="rounded-xl border border-white/[0.05] bg-[#0f1218] px-4 py-6 text-center text-xs text-[#697084]">
                {t('editNode.revisionsEmpty')}
              </div>
            ) : (
              <div className="space-y-2">
                {revisions.map((rev) => {
                  const expanded = expandedRevId === rev.id;
                  const statusCls =
                    rev.status === 'applied'
                      ? 'border-emerald-400/20 bg-emerald-500/10 text-emerald-300'
                      : rev.status === 'failed'
                        ? 'border-rose-400/25 bg-rose-500/10 text-rose-300'
                        : rev.status === 'rolled_back'
                          ? 'border-amber-400/25 bg-amber-500/10 text-amber-300'
                          : 'border-white/[0.08] bg-white/[0.05] text-[#98a0b4]';
                  const statusLabel =
                    rev.status === 'applied'
                      ? t('status.applied')
                      : rev.status === 'failed'
                        ? t('status.failed')
                        : rev.status === 'rolled_back'
                          ? t('status.rolled_back')
                          : t('status.pending');
                  return (
                    <div
                      key={rev.id}
                      className="overflow-hidden rounded-xl border border-white/[0.06] bg-[#0f1218]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5 tabular-nums">
                          <span className="font-medium text-white">#{rev.revision_num}</span>
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${statusCls}`}
                          >
                            {statusLabel}
                          </span>
                          <span className="code-font text-[10.5px] text-[#697084]">
                            {rev.sha256.slice(0, 10)}
                          </span>
                          <span className="hidden text-[11px] text-[#7e8599] sm:inline">
                            {rev.created_by} · {formatRelativeTime(rev.created_at, locale)}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExpandedRevId(expanded ? null : rev.id)}
                            className="rounded-lg px-2 py-1 text-[11px] text-[#8b93a7] transition-colors hover:bg-white/[0.06] hover:text-white"
                          >
                            {expanded ? t('editNode.hideConfig') : t('editNode.viewConfig')}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRollback(rev)}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-[#d8dce6] transition-colors hover:border-indigo-400/35 hover:bg-indigo-500/15 hover:text-white disabled:opacity-45"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>{t('editNode.rollbackBtn')}</span>
                          </button>
                        </div>
                      </div>

                      {rev.error_output && (
                        <div className="border-t border-rose-500/15 bg-rose-500/[0.05] px-3.5 py-2 text-[11px] text-rose-200/90 break-words">
                          {rev.error_output}
                        </div>
                      )}

                      {expanded && (
                        <div className="border-t border-white/[0.06]">
                          <CodeEditor
                            value={rev.rendered_content}
                            format={rev.format === 'json' ? 'json' : 'caddyfile'}
                            readOnly
                            height="220px"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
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
