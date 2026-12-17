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
import { CodeEditor } from '../CodeEditor';
import {
  CopyBox,
  Drawer,
  ProfileIcon,
  ProgressBar,
  RegionSelect,
  Sparkline,
  btnGhostCls,
  btnPrimaryCls,
  formatUptime,
  regionFlag,
  useLiquidPill,
  type ConfirmOptions,
} from '../ui';

export type NodeDrawerTab = 'overview' | 'config';
type CodeViewMode = 'rendered' | 'override';

const fieldCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none';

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
  initialTab?: NodeDrawerTab;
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

  const [tab, setTab] = useState<NodeDrawerTab>(initialTab);
  const [codeMode, setCodeMode] = useState<CodeViewMode>('rendered');
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);

  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [region, setRegion] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [overrideBody, setOverrideBody] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [baselineSig, setBaselineSig] = useState('');

  const [preview, setPreview] = useState<{
    rendered: string;
    unresolved_vars: string[];
    sha256: string;
  } | null>(null);
  const [cpuSeries, setCpuSeries] = useState<number[]>([]);
  const [memSeries, setMemSeries] = useState<number[]>([]);

  const [actionResult, setActionResult] = useState<DeployResult | null>(null);
  const [rotatedEnv, setRotatedEnv] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);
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
    const [detailRes, previewRes, metricsRes] = await Promise.allSettled([
      api.getNode(nodeId),
      api.renderNode(nodeId),
      api.nodeMetrics(nodeId, 60),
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
    setCodeMode('rendered');
    setHeaderMenuOpen(false);
    setActionResult(null);
    setRotatedEnv(null);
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
              ? `Конфиг задеплоен на ${updated.name}`
              : `Ошибка деплоя (${res.result.rolled_back ? 'авто-откат' : res.result.stage})`,
          );
        } else {
          notify('ok', `Сохранено: ${updated.name}`);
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
        res.result.ok ? 'Конфиг валиден (raddy validate)' : 'Ошибка валидации',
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
        res.ok ? `Reload (SIGUSR1) выполнен на ${activeNode.name}` : (res.error ?? 'Ошибка reload'),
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
      notify('ok', 'Статус обновлён');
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
      title: `Перевыпустить ключ агента для «${activeNode.name}»?`,
      description:
        'Будет выпущен новый mTLS-сертификат. Его потребуется обновить в /etc/raddy/agent.env на сервере.',
      confirmLabel: 'Перевыпустить',
      danger: true,
      onConfirm: async () => {
        const res = await api.rotateCert(activeNode.id);
        setRotatedEnv(res.agent_env_snippet);
        setTab('overview');
        notify('ok', 'Выпущен новый ключ агента');
      },
    });
  };

  const handleDelete = () => {
    setHeaderMenuOpen(false);
    if (!activeNode) return;
    onConfirm({
      title: `Удалить ноду «${activeNode.name}»?`,
      description: 'Нода будет удалена из панели.',
      confirmLabel: 'Удалить',
      danger: true,
      onConfirm: async () => {
        await api.deleteNode(activeNode.id);
        setBaselineSig('');
        onClose();
        await onRefresh();
        notify('ok', `Удалена нода ${activeNode.name}`);
      },
    });
  };

  const requestClose = () => {
    if (isDirty) {
      onConfirm({
        title: 'Закрыть без сохранения?',
        description: `На ноде «${activeNode?.name}» есть несохранённые изменения.`,
        confirmLabel: 'Отбросить',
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
                ? 'Онлайн'
                : activeNode.status === 'offline'
                  ? 'Офлайн'
                  : 'Проблема'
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
            className={`inline-flex items-center overflow-hidden whitespace-nowrap rounded-full border text-[10.5px] font-medium text-indigo-200 transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isDirty
                ? 'max-w-[110px] scale-100 border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 opacity-100'
                : 'pointer-events-none max-w-0 scale-90 border-transparent bg-transparent px-0 py-0.5 opacity-0'
            }`}
          >
            Изменено
          </span>
        )
      }
      subtitleNode={
        activeNode && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#7e8599] tabular-nums">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(`${activeNode.host}:${activeNode.agent_port}`);
                setCopiedAddr(true);
                setTimeout(() => setCopiedAddr(false), 1500);
              }}
              title="Скопировать адрес"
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
            {shortVersion && (
              <>
                <span className="text-[#4b5263]">·</span>
                <span>{shortVersion}</span>
              </>
            )}
            <span className="text-[#4b5263]">·</span>
            <span>{formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}</span>
          </div>
        )
      }
      headerActions={
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePoll()}
            title="Обновить метрики"
            className="rounded-xl bg-white/[0.04] p-2 text-[#8b93a7] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
          >
            <RefreshCw className={`h-4 w-4 ${busyAction === 'poll' ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => setHeaderMenuOpen((v) => !v)}
            title="Дополнительно"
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
                  Перевыпустить ключ
                </button>
                <div className="my-1 border-t border-white/[0.06]" />
                <button
                  type="button"
                  onClick={handleDelete}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs text-rose-300 transition-colors hover:bg-rose-500/12"
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-400" />
                  Удалить ноду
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
              title="Reload без обрыва туннелей (SIGUSR1)"
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3 py-2 text-xs font-medium text-[#d1d5db] transition-colors hover:border-white/[0.12] hover:bg-white/[0.08] hover:text-white disabled:opacity-45"
            >
              <RotateCw className={`h-3.5 w-3.5 ${busyAction === 'reload' ? 'animate-spin' : ''}`} />
              Reload
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !isDirty}
              onClick={() => void handleSave(false)}
              className={`${btnGhostCls} ${isDirty ? 'border-indigo-400/35 bg-indigo-500/12 text-indigo-200 hover:bg-indigo-500/20' : ''}`}
            >
              {busyAction === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Сохранить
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
                  ? 'Проверка прошла успешно'
                  : 'Конфигурация применена'
                : `Ошибка на этапе ${actionResult.stage}${actionResult.rolled_back ? ' (выполнен откат)' : ''}`}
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
            label="Новый /etc/raddy/agent.env (показывается один раз)"
            value={rotatedEnv}
            onCopy={() => notify('ok', 'Скопирован новый agent.env')}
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
                    {h?.cpu_usage_percent != null ? `${Math.round(cpu)}%` : '—'}
                  </span>
                  {h?.load_avg_1m != null && (
                    <span className="text-[11px] text-[#697084]">
                      load {h.load_avg_1m.toFixed(2)}
                    </span>
                  )}
                </div>
                <ProgressBar value={cpu} color="indigo" />
              </div>

              {/* RAM Tile */}
              <div className="flex flex-col justify-between gap-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#7e8599]">Память</span>
                  {memSeries.length >= 2 && (
                    <Sparkline data={memSeries} color="#34D399" width={62} height={18} />
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-2 tabular-nums">
                  <span className="text-2xl font-medium tracking-tight text-white">
                    {memTotal > 0 ? `${memPct}%` : '—'}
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
            <div className="grid grid-cols-3 divide-x divide-white/[0.06] rounded-2xl border border-white/[0.06] bg-[#11141c] py-4 tabular-nums">
              <div className="px-4">
                <div className="text-xs text-[#7e8599]">Потоки</div>
                <div className="mt-2 flex items-baseline gap-1.5 whitespace-nowrap">
                  <span className="text-base font-medium tracking-tight text-white">
                    {streams.toLocaleString()}
                  </span>
                  <span className="text-xs text-[#697084]">
                    / {r?.pool?.active_conns ?? 0}c
                  </span>
                </div>
              </div>
              <div className="px-4">
                <div className="text-xs text-[#7e8599]">Трафик</div>
                <div className="mt-2 flex items-baseline gap-2.5 whitespace-nowrap text-[15px] font-medium tracking-tight text-white">
                  <span>
                    <span className="font-normal text-emerald-400/90">↓</span>
                    {formatBytes(r?.stream?.bytes_in ?? 0)}
                  </span>
                  <span>
                    <span className="font-normal text-indigo-400/90">↑</span>
                    {formatBytes(r?.stream?.bytes_out ?? 0)}
                  </span>
                </div>
              </div>
              <div className="px-4">
                <div className="text-xs text-[#7e8599]">Агент</div>
                <div className="mt-2 flex items-baseline gap-1.5 whitespace-nowrap">
                  <span className="text-base font-medium tracking-tight text-white">
                    {activeNode.agent_version ? `v${activeNode.agent_version}` : '—'}
                  </span>
                  <span className="text-xs text-[#697084]">
                    · {formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}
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
              <span>Подключение</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">Имя ноды</label>
                <input value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">Страна / Регион</label>
                <RegionSelect value={region} onChange={setRegion} />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">Адрес хоста</label>
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  className={`${fieldCls} tabular-nums`}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">Порт агента</label>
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
                <span>Профиль конфига</span>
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
                В редактор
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
                Переменные ноды{' '}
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
                Добавить
              </button>
            </div>

            {varsList.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.07] px-4 py-4 text-center text-[11px] text-[#697084]">
                Переопределений нет — применяются значения по умолчанию из профиля.
              </div>
            ) : (
              <div className="space-y-2">
                {varsList.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      placeholder="ключ"
                      value={row.key}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                        )
                      }
                      className={`${fieldCls} w-[42%] text-indigo-200`}
                    />
                    <input
                      placeholder="значение"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={`${fieldCls} flex-1`}
                    />
                    <button
                      type="button"
                      onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-xl p-2 text-[#697084] transition-colors hover:bg-rose-500/10 hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. Attached Files (only if any exist in panel) */}
          {files.length > 0 && (
            <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
              <div className="text-xs font-medium text-[#eceef2]">
                Файлы{' '}
                <span className="ml-1 text-[11px] font-normal text-[#697084] tabular-nums">
                  {attachedFiles.length} / {files.length}
                </span>
              </div>
              <div className="space-y-1.5">
                {files.map((f) => {
                  const checked = attachedFiles.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 transition-all ${
                        checked
                          ? 'border-indigo-400/30 bg-indigo-500/[0.09] text-white'
                          : 'border-white/[0.05] bg-[#0f1218] text-[#98a0b4] hover:border-white/[0.1]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAttachedFiles((prev) =>
                              checked ? prev.filter((id) => id !== f.id) : [...prev, f.id],
                            )
                          }
                          className="accent-indigo-500"
                        />
                        <span className="truncate font-medium">{f.name}</span>
                      </span>
                      <span className="ml-2 shrink-0 text-[11px] text-[#697084]">
                        managed/{f.rel_path}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Unified Config Code Card (Rendered Preview / Custom Override) */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#11141c]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-3">
              <CodeModeSwitcher
                mode={codeMode}
                hasOverride={Boolean(overrideBody.trim())}
                onChange={setCodeMode}
              />

              {codeMode === 'rendered' && preview?.rendered && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(preview.rendered);
                    setCopiedPreview(true);
                    setTimeout(() => setCopiedPreview(false), 1600);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2.5 py-1 text-[11px] text-[#d1d5db] transition-colors hover:bg-white/[0.1] hover:text-white"
                >
                  {copiedPreview ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedPreview ? 'Скопировано' : 'Копировать'}
                </button>
              )}
            </div>

            {codeMode === 'rendered' ? (
              <div>
                {preview?.unresolved_vars && preview.unresolved_vars.length > 0 && (
                  <div className="border-b border-amber-400/20 bg-amber-500/[0.08] px-4 py-2 text-[11px] text-amber-200">
                    Незаданные переменные: {preview.unresolved_vars.join(', ')}
                  </div>
                )}
                {preview ? (
                  <CodeEditor
                    value={preview.rendered}
                    format={activeNode.format}
                    readOnly
                    height="300px"
                  />
                ) : (
                  <div className="px-4 py-10 text-center text-xs text-[#697084]">
                    Назначьте профиль или задайте свой конфиг во вкладке «Свой конфиг».
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="border-b border-white/[0.05] bg-white/[0.015] px-4 py-2 text-[11px] text-[#7e8599]">
                  Если поле заполнено, оно полностью заменяет шаблон выбранного профиля для этой ноды.
                </div>
                <CodeEditor
                  value={overrideBody}
                  onChange={setOverrideBody}
                  format={activeNode.format}
                  height="300px"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}

function ProfileDropdown({
  templates,
  value,
  onChange,
}: {
  templates: TemplateRow[];
  value: string;
  onChange: (next: string) => void;
}) {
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
            {selected ? selected.name : 'Без профиля (свой конфиг)'}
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
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium">{t.name}</span>
                        <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#8b93a7]">
                          {t.format === 'json' ? 'JSON' : 'Raddyfile'}
                        </span>
                      </div>
                      {t.description && (
                        <div className="mt-0.5 truncate text-[11px] text-[#6f7688]">
                          {t.description}
                        </div>
                      )}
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
                <span>Без профиля (свой конфиг)</span>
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
          ['overview', 'Нода'],
          ['config', 'Конфигурация'],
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

function CodeModeSwitcher({
  mode,
  hasOverride,
  onChange,
}: {
  mode: CodeViewMode;
  hasOverride: boolean;
  onChange: (next: CodeViewMode) => void;
}) {
  const { containerRef, pillRef, registerItem } = useLiquidPill<CodeViewMode>(mode);

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center gap-0.5 rounded-xl border border-white/[0.06] bg-[#0c0f15] p-0.5"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-lg bg-white/[0.1] opacity-0 will-change-transform"
      />
      <button
        ref={registerItem('rendered')}
        type="button"
        onClick={() => onChange('rendered')}
        className={`relative z-10 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
          mode === 'rendered' ? 'text-white' : 'text-[#7e8599] hover:text-[#d1d5db]'
        }`}
      >
        Итоговый конфиг
      </button>
      <button
        ref={registerItem('override')}
        type="button"
        onClick={() => onChange('override')}
        className={`relative z-10 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
          mode === 'override' ? 'text-white' : 'text-[#7e8599] hover:text-[#d1d5db]'
        }`}
      >
        <span>Свой конфиг</span>
        {hasOverride && <span className="h-1.5 w-1.5 rounded-full bg-indigo-400" />}
      </button>
    </div>
  );
}
