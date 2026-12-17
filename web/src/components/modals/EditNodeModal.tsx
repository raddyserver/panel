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
  Drawer,
  ProgressBar,
  StatusBadge,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  formatUptime,
  inputCls,
  regionFlag,
  type ConfirmOptions,
} from '../ui';

export type NodeDrawerTab = 'overview' | 'config';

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
    }
  }, []);

  const openedNodeId = node?.id ?? null;

  useEffect(() => {
    if (!node) return;
    setTab(initialTab);
    setActionResult(null);
    setRotatedEnv(null);
    setExpandedRevId(null);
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
              ? `Задеплоена ревизия #${res.revision_num} на ${updated.name}`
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
      notify('ok', 'Метрики обновлены');
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotateCert = () => {
    if (!activeNode) return;
    onConfirm({
      title: `Перевыпустить сертификат для «${activeNode.name}»?`,
      description:
        'Будет выпущен новый mTLS-сертификат агента. Его потребуется обновить в /etc/raddy/agent.env на сервере.',
      confirmLabel: 'Перевыпустить',
      danger: true,
      onConfirm: async () => {
        const res = await api.rotateCert(activeNode.id);
        setRotatedEnv(res.agent_env_snippet);
        setTab('overview');
        notify('ok', 'Выпущен новый сертификат агента');
      },
    });
  };

  const handleDelete = () => {
    if (!activeNode) return;
    onConfirm({
      title: `Удалить ноду «${activeNode.name}»?`,
      description: 'Нода и вся история её ревизий будут удалены из панели.',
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
  const activeProfile = templates.find((t) => t.id === templateId);
  const busy = busyAction !== null;
  const flag = regionFlag(activeNode?.region);

  return (
    <Drawer
      open={Boolean(node)}
      onClose={requestClose}
      widthClass="max-w-[580px]"
      title={activeNode ? `${flag ? `${flag} ` : ''}${activeNode.name}` : ''}
      subtitle={
        activeNode
          ? `${activeNode.host}:${activeNode.agent_port}${activeNode.region ? ` · ${activeNode.region}` : ''}`
          : ''
      }
      headerExtra={
        activeNode && (
          <div className="flex items-center gap-2">
            <StatusBadge status={activeNode.status} />
            {isDirty && (
              <span className="rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200">
                Изменено
              </span>
            )}
          </div>
        )
      }
      headerActions={
        <button
          type="button"
          onClick={handleDelete}
          title="Удалить ноду"
          className="rounded-xl p-2 text-[#7e8599] transition-colors hover:bg-rose-500/12 hover:text-rose-300"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      }
      headerBottom={
        /* T3: Strictly 2 clean tabs */
        <div className="flex items-center gap-6">
          {(
            [
              ['overview', 'Состояние и доступ'],
              ['config', `Конфигурация${revisions.length ? ` (${revisions.length})` : ''}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`border-b-2 py-3 text-xs font-medium transition-colors ${
                tab === id
                  ? 'border-indigo-400 text-white'
                  : 'border-transparent text-[#7e8599] hover:text-[#d1d5db]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      }
      footer={
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleValidate()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.05] px-3 py-1.5 text-xs text-[#d1d5db] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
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
              disabled={busy}
              onClick={() => void handleReload()}
              title="Reload без обрыва туннелей (SIGUSR1)"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.05] px-2.5 py-1.5 text-xs text-[#d1d5db] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
            >
              <RotateCw className={`h-3.5 w-3.5 ${busyAction === 'reload' ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Reload</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePoll()}
              title="Опросить агента сейчас"
              className="rounded-xl bg-white/[0.05] p-2 text-[#9ca3b5] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'poll' ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleRotateCert}
              title="Перевыпустить mTLS-ключ агента"
              className="rounded-xl bg-white/[0.05] p-2 text-[#9ca3b5] transition-colors hover:bg-white/[0.09] hover:text-white disabled:opacity-45"
            >
              <KeyRound className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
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
      {/* Inline Validate/Deploy Result Banner */}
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
        <div className="animate-page-enter space-y-4 text-xs">
          {/* Connection Block */}
          <div className="space-y-3 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
              Подключение
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-[#838a9c]">Имя</label>
                <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#838a9c]">Регион</label>
                <input
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  placeholder="DE"
                  className={inputCls}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="mb-1 block text-[11px] text-[#838a9c]">Адрес</label>
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[#838a9c]">Порт</label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>
          </div>

          {/* Assigned Profile Block */}
          <div className="space-y-2.5 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                Профиль конфига
              </span>
              {activeProfile && (
                <button
                  type="button"
                  onClick={() => onOpenProfileEditor(activeProfile.id)}
                  className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
                >
                  Открыть в редакторе
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className={inputCls}
            >
              <option value="">Без профиля (свой конфиг)</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'})
                </option>
              ))}
            </select>
            <div className="flex items-center justify-between pt-0.5 text-[11px] text-[#7e8599]">
              <span>
                Хэш:{' '}
                {activeNode.active_config_sha256
                  ? activeNode.active_config_sha256.slice(0, 10)
                  : '—'}
              </span>
              <button
                type="button"
                onClick={() => setTab('config')}
                className="text-indigo-300 hover:text-indigo-200"
              >
                Переменные ({varsList.filter((v) => v.key.trim()).length}) →
              </button>
            </div>
          </div>

          {/* System & Proxy Health */}
          <div className="space-y-4 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                Система и прокси
              </span>
              <span className="text-[11px] text-[#7e8599] tabular-nums">
                up {formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs)}
              </span>
            </div>

            <div className="space-y-3 tabular-nums">
              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <span className="text-[#838a9c]">Память</span>
                  <span className="text-[#eceef2]">
                    {memTotal > 0 ? `${memPct}%` : '—'}{' '}
                    {memTotal > 0 && (
                      <span className="text-[#697084]">
                        ({formatBytes(memUsed)} / {formatBytes(memTotal)})
                      </span>
                    )}
                  </span>
                </div>
                <ProgressBar value={memPct} color="emerald" />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <span className="text-[#838a9c]">CPU</span>
                  <span className="text-[#eceef2]">
                    {h?.cpu_usage_percent != null ? `${cpu.toFixed(1)}%` : '—'}
                    {h?.load_avg_1m != null && (
                      <span className="text-[#697084]"> · load {h.load_avg_1m.toFixed(2)}</span>
                    )}
                  </span>
                </div>
                <ProgressBar value={cpu} color="indigo" />
              </div>
            </div>

            <div className="divide-y divide-white/[0.05] text-xs tabular-nums">
              <StatRow
                label="Raddy / Агент"
                value={`${activeNode.raddy_version ?? '—'} · ${activeNode.agent_version ?? '—'}`}
              />
              <StatRow
                label="Соединения (HTTP / HTTPS / L4)"
                value={`${conns} (${r?.active_connections?.https ?? 0} HTTPS)`}
              />
              <StatRow
                label="Потоки / h2c-пул"
                value={`${r?.pool?.active_streams ?? 0} · ${r?.pool?.active_conns ?? 0} conns`}
              />
              <StatRow
                label="Очередь / Ошибки пула"
                value={`${r?.pool?.waiters ?? 0} / ${r?.pool?.acquire_errors ?? 0}`}
                warn={(r?.pool?.waiters ?? 0) > 0 || (r?.pool?.acquire_errors ?? 0) > 0}
              />
              <StatRow
                label="Трафик L4 (↓ / ↑)"
                value={`${formatBytes(r?.stream?.bytes_in ?? 0)} / ${formatBytes(r?.stream?.bytes_out ?? 0)}`}
              />
              <StatRow
                label="Открытые FD / Reloads"
                value={`${r?.open_fds ?? '—'} / ${r?.reloads?.ok ?? 0}`}
              />
              <StatRow
                label="WAF / Rate limit / Ошибки upstream"
                value={`${r?.waf_blocked_total ?? 0} / ${r?.rate_limited_total ?? 0} / ${r?.upstream_errors_total ?? 0}`}
                warn={(r?.upstream_errors_total ?? 0) > 0}
              />
            </div>

            {activeNode.last_error && (
              <div className="rounded-xl border border-rose-400/25 bg-rose-500/[0.08] px-3 py-2 text-[11px] text-rose-200">
                {activeNode.last_error}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'config' && activeNode && (
        <div className="animate-page-enter space-y-4 text-xs">
          {/* Node Variables */}
          <div className="space-y-3 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                Переменные ноды ({varsList.filter((v) => v.key.trim()).length})
              </span>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
              >
                <Plus className="h-3 w-3" />
                Добавить
              </button>
            </div>
            {varsList.length === 0 ? (
              <p className="text-[11px] text-[#697084]">
                Переопределений нет — используются значения по умолчанию из профиля.
              </p>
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
                      className={`${inputCls} w-2/5 text-indigo-200`}
                    />
                    <input
                      placeholder="значение"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} flex-1`}
                    />
                    <button
                      type="button"
                      onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-[#6f7688] hover:text-rose-300"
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
            <div className="space-y-2.5 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                Синхронизируемые файлы ({attachedFiles.length})
              </div>
              <div className="space-y-1.5">
                {files.map((f) => {
                  const checked = attachedFiles.includes(f.id);
                  return (
                    <label
                      key={f.id}
                      className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 transition-colors ${
                        checked
                          ? 'border-indigo-400/30 bg-indigo-500/[0.08] text-white'
                          : 'border-white/[0.05] bg-[#171a21] text-[#98a0b4] hover:border-white/[0.1]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 truncate">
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
                      <span className="shrink-0 text-[11px] text-[#697084]">
                        managed/{f.rel_path}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Optional Custom Override Config */}
          <div className="rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <button
              type="button"
              onClick={() => setShowOverride((v) => !v)}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                Переопределение конфига {overrideBody.trim() ? '(активно)' : ''}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[#7e8599] transition-transform ${showOverride ? 'rotate-180' : ''}`}
              />
            </button>
            {showOverride && (
              <div className="mt-3 overflow-hidden rounded-xl border border-white/[0.06]">
                <CodeEditor
                  value={overrideBody}
                  onChange={setOverrideBody}
                  format={activeNode.format}
                  height="200px"
                />
              </div>
            )}
          </div>

          {/* Rendered Config Preview (Monospace CodeEditor) */}
          <div className="space-y-2.5 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                Итоговый конфиг
              </span>
              <div className="flex items-center gap-2">
                {preview?.sha256 && (
                  <span className="text-[11px] text-[#697084]">{preview.sha256.slice(0, 10)}</span>
                )}
                {preview?.rendered && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(preview.rendered);
                      setCopiedPreview(true);
                      setTimeout(() => setCopiedPreview(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/[0.05] px-2 py-1 text-[11px] text-[#d1d5db] hover:bg-white/[0.09]"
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
            </div>

            {preview?.unresolved_vars && preview.unresolved_vars.length > 0 && (
              <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3 py-2 text-[11px] text-amber-200">
                Незаданные переменные: {preview.unresolved_vars.join(', ')}
              </div>
            )}

            {preview ? (
              <div className="overflow-hidden rounded-xl border border-white/[0.05]">
                <CodeEditor
                  value={preview.rendered}
                  format={activeNode.format}
                  readOnly
                  height="220px"
                />
              </div>
            ) : (
              <p className="text-[11px] text-[#697084]">
                Назначьте профиль или добавьте свой конфиг, чтобы увидеть итоговый рендер.
              </p>
            )}
          </div>

          {/* Revisions & Rollback */}
          <div className="space-y-2.5 rounded-2xl border border-white/[0.05] bg-[#12151c] p-4">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
              История ревизий ({revisions.length})
            </div>
            {revisions.length === 0 ? (
              <p className="text-[11px] text-[#697084]">Деплоев пока не было.</p>
            ) : (
              <div className="divide-y divide-white/[0.05]">
                {revisions.slice(0, 8).map((rev) => {
                  const expanded = expandedRevId === rev.id;
                  return (
                    <div key={rev.id} className="py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedRevId(expanded ? null : rev.id)}
                          className="flex min-w-0 items-center gap-2 text-left"
                        >
                          <span className="font-medium text-[#eceef2] tabular-nums">
                            #{rev.revision_num}
                          </span>
                          <StatusBadge status={rev.status} />
                          <span className="truncate text-[11px] text-[#697084]">
                            {rev.sha256.slice(0, 8)} · {formatRelativeTime(rev.created_at)}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            onConfirm({
                              title: `Откатить «${activeNode.name}» на ревизию #${rev.revision_num}?`,
                              description: 'На ноду будет задеплоен сохранённый конфиг этой ревизии.',
                              confirmLabel: 'Откатить',
                              onConfirm: async () => {
                                const res = await api.rollback(activeNode.id, rev.id);
                                setActionResult(res.result);
                                await onRefresh();
                                await fetchSecondaryData(activeNode.id, false);
                                notify(
                                  res.ok ? 'ok' : 'err',
                                  res.ok
                                    ? `Выполнен откат на #${rev.revision_num}`
                                    : 'Ошибка отката',
                                );
                              },
                            })
                          }
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/[0.05] px-2.5 py-1 text-[11px] text-[#d1d5db] hover:bg-white/[0.09] hover:text-white"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Откатить
                        </button>
                      </div>
                      {expanded && (
                        <div className="mt-2.5 overflow-hidden rounded-xl border border-white/[0.05]">
                          <CodeEditor
                            value={rev.rendered_content}
                            format={rev.format === 'json' ? 'json' : 'caddyfile'}
                            readOnly
                            height="180px"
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

function StatRow({
  label,
  value,
  warn = false,
}: {
  label: string;
  value: string;
  warn?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className="text-[#7e8599]">{label}</span>
      <span className={warn ? 'font-medium text-amber-300' : 'text-[#eceef2]'}>{value}</span>
    </div>
  );
}
