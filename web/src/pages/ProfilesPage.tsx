import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Code2,
  Copy,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Save,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, formatSpeed, type ManagedFileRow, type NodeRow, type TemplateRow } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  Drawer,
  EmptyState,
  IconBtn,
  PageHeader,
  ProfileIcon,
  StatusDot,
  VarsEditor,
  applySavedVarsOrder,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  regionFlag,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n } from '../i18n';

const fieldCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none';

const STARTER_BODY = `{
  profile nginx-1.28-openssl-3
  metrics_addr 127.0.0.1:9100
  h2_keepalive_interval off
  tcp_keepalive 300s 30s 4
}

https://{{domain}} {
  reverse_proxy {{upstream}} {
    max_streams_per_conn 1
    header_up X-Real-IP {client_ip}
    header_up X-Forwarded-For {client_ip}
  }
}
`;

export function ProfilesPage({
  templates,
  nodes,
  files,
  selectedProfileId,
  onSelectProfile,
  onOpenNode,
  onRefresh,
  onConfirm,
  notify,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  files: ManagedFileRow[];
  selectedProfileId: string | null;
  onSelectProfile: (id: string | null) => void;
  onOpenNode: (nodeId: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const activeProfile = useMemo(() => {
    if (selectedProfileId) {
      const found = templates.find((t) => t.id === selectedProfileId);
      if (found) return found;
    }
    return templates[0] ?? null;
  }, [templates, selectedProfileId]);

  const [name, setName] = useState('');
  const [format, setFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [body, setBody] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);

  const [busy, setBusy] = useState<'save' | 'validate' | 'create' | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);
  const [deployOpen, setDeployOpen] = useState(false);

  const [newName, setNewName] = useState('');
  const [newFormat, setNewFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [copiedVarKey, setCopiedVarKey] = useState<string | null>(null);
  const [copiedFileId, setCopiedFileId] = useState<string | null>(null);

  const [statusLine, setStatusLine] = useState<{ kind: 'ok' | 'err'; text: string }>(() => ({
    kind: 'ok',
    text: t('profiles.readyToEdit'),
  }));

  useEffect(() => {
    if (!activeProfile) return;
    setName(activeProfile.name);
    setFormat(activeProfile.format);
    setBody(activeProfile.body);
    setVarsList(
      applySavedVarsOrder(
        Object.entries(activeProfile.default_vars ?? {}).map(([key, value]) => ({
          key,
          value: typeof value === 'string' ? value : JSON.stringify(value),
        })),
        `profile:${activeProfile.id}`,
      ),
    );
    setStatusLine({
      kind: 'ok',
      text: `${new Date().toLocaleTimeString()} · ${t('profiles.loaded', {
        format: activeProfile.format === 'json' ? 'raddy.json' : 'Raddyfile',
      })}`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProfile]);

  const isDirty = useMemo(() => {
    if (!activeProfile) return false;
    if (name !== activeProfile.name) return true;
    if (format !== activeProfile.format) return true;
    if (body !== activeProfile.body) return true;
    const origVars = Object.entries(activeProfile.default_vars ?? {})
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .sort()
      .join('\n');
    const curVars = varsList
      .filter((r) => r.key.trim())
      .map((r) => `${r.key.trim()}=${r.value}`)
      .sort()
      .join('\n');
    return origVars !== curVars;
  }, [activeProfile, name, format, body, varsList]);

  const attachedNodes = useMemo(
    () => (activeProfile ? nodes.filter((n) => n.template_id === activeProfile.id) : []),
    [nodes, activeProfile],
  );
  const onlineAttachedNode = useMemo(
    () => attachedNodes.find((n) => n.status === 'online') ?? null,
    [attachedNodes],
  );

  // Ordered variable entries: user's saved varsList order first, then any extra {{var}} in body
  const orderedVarEntries = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const row of varsList) {
      const k = row.key.trim();
      if (k) map.set(k, row.value);
    }
    const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      if (!map.has(m[1])) map.set(m[1], null);
    }
    return Array.from(map.entries()).map(([key, value]) => ({ key, value }));
  }, [body, varsList]);

  const detectedVars = useMemo(() => orderedVarEntries.map((e) => e.key), [orderedVarEntries]);

  const missingTemplateVars = useMemo(() => {
    const existing = new Set(varsList.map((r) => r.key.trim()).filter(Boolean));
    return detectedVars.filter((v) => !v.startsWith('node.') && !existing.has(v));
  }, [detectedVars, varsList]);

  const definedVarsCount = varsList.filter((r) => r.key.trim()).length;

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!activeProfile) return false;
    if (format === 'json') {
      try {
        JSON.parse(body);
      } catch (e) {
        const msg = `${new Date().toLocaleTimeString()} · ${t('profiles.jsonError', { msg: (e as Error).message })}`;
        setStatusLine({ kind: 'err', text: msg });
        notify('err', t('profiles.invalidJson'));
        return false;
      }
    }

    setBusy('save');
    try {
      const default_vars: Record<string, string> = {};
      for (const row of varsList) {
        if (row.key.trim()) default_vars[row.key.trim()] = row.value;
      }
      await api.updateTemplate(activeProfile.id, {
        name: name.trim(),
        description: '',
        format,
        body,
        default_vars,
      });
      await onRefresh();
      setStatusLine({
        kind: 'ok',
        text: `${new Date().toLocaleTimeString()} · ${t('profiles.savedStatus')}`,
      });
      notify('ok', t('profiles.savedToast', { name: name.trim() }));
      return true;
    } catch (e) {
      const errMsg = (e as Error).message;
      setStatusLine({ kind: 'err', text: `${new Date().toLocaleTimeString()} · ${errMsg}` });
      notify('err', errMsg);
      return false;
    } finally {
      setBusy(null);
    }
  }, [activeProfile, body, format, name, notify, onRefresh, t, varsList]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && activeProfile) {
        e.preventDefault();
        if (!busy) void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeProfile, busy, handleSave]);

  const handleValidateOnNode = async () => {
    if (!onlineAttachedNode) {
      notify('err', t('profiles.attachOnlineToValidate'));
      return;
    }
    if (isDirty) {
      const saved = await handleSave();
      if (!saved) return;
    }
    setBusy('validate');
    try {
      const res = await api.validateNode(onlineAttachedNode.id);
      if (res.result.ok) {
        const msg = res.result.stdout.trim() || t('profiles.validDefaultMsg');
        setStatusLine({
          kind: 'ok',
          text: `${new Date().toLocaleTimeString()} · [${onlineAttachedNode.name}] ${msg}`,
        });
        notify('ok', t('profiles.validateOkToast', { name: onlineAttachedNode.name }));
      } else {
        const msg =
          [res.result.stderr, res.result.error].filter(Boolean).join(' ').trim() ||
          t('editNode.invalidToast');
        setStatusLine({
          kind: 'err',
          text: `${new Date().toLocaleTimeString()} · [${onlineAttachedNode.name}] ${msg}`,
        });
        notify('err', t('profiles.validateErrToast', { name: onlineAttachedNode.name }));
      }
    } catch (e) {
      const errMsg = (e as Error).message;
      setStatusLine({ kind: 'err', text: `${new Date().toLocaleTimeString()} · ${errMsg}` });
      notify('err', errMsg);
    } finally {
      setBusy(null);
    }
  };

  const handleFormat = () => {
    if (format === 'json') {
      try {
        setBody(JSON.stringify(JSON.parse(body), null, 2) + '\n');
        setStatusLine({
          kind: 'ok',
          text: `${new Date().toLocaleTimeString()} · ${t('profiles.jsonFormatted')}`,
        });
      } catch (e) {
        setStatusLine({
          kind: 'err',
          text: `${new Date().toLocaleTimeString()} · ${t('profiles.formatError', { msg: (e as Error).message })}`,
        });
      }
    } else {
      const cleaned =
        body
          .split('\n')
          .map((line) => line.replace(/[ \t]+$/, ''))
          .join('\n')
          .trimEnd() + '\n';
      setBody(cleaned);
      setStatusLine({
        kind: 'ok',
        text: `${new Date().toLocaleTimeString()} · ${t('profiles.raddyfileFormatted')}`,
      });
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('create');
    try {
      const created = await api.createTemplate({
        name: newName.trim(),
        description: '',
        format: newFormat,
        body: newFormat === 'caddyfile' ? STARTER_BODY : '{\n  "sites": []\n}\n',
        default_vars:
          newFormat === 'caddyfile'
            ? { domain: 'example.com', upstream: 'h2c+unix///dev/shm/xray-xhttp.sock' }
            : {},
      });
      setCreateDrawerOpen(false);
      setNewName('');
      await onRefresh();
      onSelectProfile(created.id);
      notify('ok', t('profiles.createdToast', { name: created.name }));
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const requestSwitchProfile = (nextId: string) => {
    if (activeProfile && nextId === activeProfile.id) return;
    if (isDirty) {
      onConfirm({
        title: t('profiles.switchUnsavedTitle'),
        description: t('profiles.switchUnsavedDesc', { name: name || activeProfile?.name || '' }),
        confirmLabel: t('profiles.switchBtn'),
        danger: true,
        onConfirm: () => onSelectProfile(nextId),
      });
      return;
    }
    onSelectProfile(nextId);
  };

  const requestDeleteProfile = (tpl: TemplateRow) => {
    const count = nodes.filter((n) => n.template_id === tpl.id).length;
    onConfirm({
      title: t('profiles.deleteTitle', { name: tpl.name }),
      description:
        count > 0
          ? t('profiles.deleteWithNodes', { count })
          : t('profiles.deletePermanent'),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteTemplate(tpl.id);
        await onRefresh();
        onSelectProfile(null);
        notify('ok', t('profiles.deletedToast', { name: tpl.name }));
      },
    });
  };

  const editorHeight = '100%';

  return (
    <div
      className={
        fullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-[#111318] p-5'
          : 'animate-page-enter space-y-5'
      }
    >
      {!fullscreen && (
        <PageHeader
          title={t('profiles.title')}
          actions={
            <button
              type="button"
              onClick={() => setCreateDrawerOpen(true)}
              className={btnPrimaryCls}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('profiles.newProfile')}
            </button>
          }
        />
      )}

      {templates.length === 0 ? (
        <EmptyState
          title={t('profiles.emptyTitle')}
          description={t('profiles.emptyDesc')}
          action={
            <button
              type="button"
              onClick={() => setCreateDrawerOpen(true)}
              className={btnPrimaryCls}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('profiles.newProfile')}
            </button>
          }
        />
      ) : (
        /* P1: Sticky Scrollable Profile List Left + Full-Height Editor Center + M2 Right */
        <div
          className={`flex flex-col items-start gap-4 md:flex-row ${fullscreen ? 'min-h-0 flex-1 items-stretch' : ''}`}
        >
          {/* P1 Left Sidebar: Sticky viewport-height scroll container with smooth edge fades */}
          {!fullscreen && (
            <ProfileListSidebar
              templates={templates}
              nodes={nodes}
              activeProfileId={activeProfile?.id ?? null}
              isDirty={isDirty}
              locale={locale}
              onSelect={requestSwitchProfile}
              nodesCountLabel={(count) => t('profiles.nodesCount', { count })}
            />
          )}

          {/* Center + M2 Right Column */}
          {activeProfile && (
            <div className={`flex min-w-0 flex-1 flex-col gap-4 xl:flex-row ${fullscreen ? 'min-h-0 h-full' : 'w-full'}`}>
              {/* Editor Surface */}
              <div
                className={`flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21] ${
                  fullscreen
                    ? 'min-h-0 h-full'
                    : 'h-[540px] md:h-[calc(100vh-176px)] md:min-h-[460px]'
                }`}
              >
                {/* Editor Top Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <ProfileIcon format={format} size="md" />
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm font-medium text-white">
                        {name || activeProfile.name}
                      </span>
                      <span className="rounded-lg bg-white/[0.05] px-2 py-0.5 text-[11px] text-[#98a0b4]">
                        {format === 'json' ? 'JSON' : 'Raddyfile'}
                      </span>
                      <span
                        aria-hidden={!isDirty}
                        data-visible={isDirty ? 'true' : 'false'}
                        className="dirty-pill inline-flex items-center whitespace-nowrap rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200"
                      >
                        {t('profiles.unsaved')}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSettingsDrawerOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.04] px-2.5 py-1.5 text-xs text-[#c8cdd8] transition-colors hover:bg-white/[0.08] hover:text-white"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>{t('common.settings')}</span>
                    </button>
                    <IconBtn
                      size="sm"
                      danger
                      title={t('profiles.deleteProfile')}
                      onClick={() => requestDeleteProfile(activeProfile)}
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                    />
                  </div>
                </div>

                {/* CodeMirror (Monospace strictly here!) */}
                <div className="min-h-0 flex-1 overflow-hidden bg-[#11141b] [&>.cm-theme]:h-full">
                  <CodeEditor
                    value={body}
                    onChange={setBody}
                    format={format}
                    height={editorHeight}
                  />
                </div>

                {/* Calm Validation Status Line */}
                <div className="flex items-center justify-between gap-2 border-t border-white/[0.05] bg-[#14171f] px-5 py-2 text-[11px]">
                  <span
                    className={`inline-flex items-center gap-1.5 truncate ${
                      statusLine.kind === 'ok' ? 'text-emerald-400/90' : 'text-rose-300'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{statusLine.text}</span>
                  </span>
                  <span className="hidden shrink-0 text-[#697084] sm:inline">
                    {t('profiles.varsCount', { count: detectedVars.length })}
                  </span>
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-[#171a21] px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <IconBtn
                      size="sm"
                      title={fullscreen ? t('profiles.exitFullscreen') : t('profiles.fullscreen')}
                      onClick={() => setFullscreen((v) => !v)}
                      icon={
                        fullscreen ? (
                          <Minimize2 className="h-3.5 w-3.5" />
                        ) : (
                          <Maximize2 className="h-3.5 w-3.5" />
                        )
                      }
                    />
                    <button
                      type="button"
                      disabled={busy !== null || !onlineAttachedNode}
                      title={
                        onlineAttachedNode
                          ? t('profiles.validateOnNodeTitle', { name: onlineAttachedNode.name })
                          : t('profiles.attachOnlineHint')
                      }
                      onClick={() => void handleValidateOnNode()}
                      className={btnGhostCls}
                    >
                      {busy === 'validate' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {t('profiles.validate')}
                    </button>
                    <button type="button" onClick={handleFormat} className={btnGhostCls}>
                      <Code2 className="h-3.5 w-3.5" />
                      {t('profiles.format')}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleSave()}
                      className={btnGhostCls}
                    >
                      {busy === 'save' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      {t('common.save')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (isDirty) {
                          const ok = await handleSave();
                          if (!ok) return;
                        }
                        setDeployOpen(true);
                      }}
                      className={btnPrimaryCls}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Deploy ({attachedNodes.length})
                    </button>
                  </div>
                </div>
              </div>

              {/* M2 Side / Bottom Panel: Variables + Attached Nodes + Files */}
              {!fullscreen && (
                <aside className="grid w-full shrink-0 grid-cols-1 gap-4 lg:grid-cols-2 xl:flex xl:w-[272px] xl:flex-col xl:gap-3.5">
                  {/* Variables Card */}
                  <div className="flex flex-col rounded-2xl border border-white/[0.06] bg-[#171a21] p-4">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-[#eceef2]">
                          {t('profiles.templateVars')}
                        </span>
                        <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10.5px] text-[#7e8599] tabular-nums">
                          {orderedVarEntries.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSettingsDrawerOpen(true)}
                        className="rounded-lg bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/15 hover:text-indigo-200"
                      >
                        {t('common.edit')}
                      </button>
                    </div>

                    {orderedVarEntries.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-white/[0.07] px-3.5 py-4 text-center text-[11px] leading-relaxed text-[#697084]">
                        {t('profiles.varsPlaceholderHint')}
                      </div>
                    ) : (
                      <div className="divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.05] bg-[#11141c]">
                        {orderedVarEntries.map(({ key, value }) => {
                          const isCopied = copiedVarKey === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              title={`Copy {{${key}}}`}
                              onClick={() => {
                                void navigator.clipboard.writeText(`{{${key}}}`);
                                setCopiedVarKey(key);
                                setTimeout(() => setCopiedVarKey((cur) => (cur === key ? null : cur)), 1500);
                              }}
                              className="group flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors hover:bg-white/[0.03]"
                            >
                              <span className="min-w-0 truncate font-medium text-indigo-200">
                                <span className="text-[#4f576b]">{'{{'}</span>
                                {key}
                                <span className="text-[#4f576b]">{'}}'}</span>
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                <span
                                  className={`max-w-[110px] truncate text-[11px] tabular-nums ${
                                    value !== null && value !== '' ? 'text-[#98a0b4]' : 'text-[#4b5263]'
                                  }`}
                                >
                                  {value !== null && value !== '' ? value : '—'}
                                </span>
                                {isCopied ? (
                                  <Check className="h-3 w-3 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3 w-3 text-[#5c6378] opacity-0 transition-opacity group-hover:opacity-100" />
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Nodes Card */}
                  <div className="flex flex-col rounded-2xl border border-white/[0.06] bg-[#171a21] p-4">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-[#eceef2]">
                          {t('home.nodesTitle')}
                        </span>
                        <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10.5px] text-[#7e8599] tabular-nums">
                          {attachedNodes.length}
                        </span>
                      </div>
                      {attachedNodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setDeployOpen(true)}
                          className="rounded-lg bg-indigo-500/12 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/20 hover:text-indigo-200"
                        >
                          {t('profiles.deployArrow')}
                        </button>
                      )}
                    </div>

                    {attachedNodes.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-white/[0.07] px-3.5 py-4 text-center text-[11px] text-[#697084]">
                        {t('profiles.noAttachedNodes')}
                      </div>
                    ) : (
                      <div className="divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.05] bg-[#11141c]">
                        {attachedNodes.map((n) => {
                          const flag = regionFlag(n.region);
                          const st = n.last_metrics?.raddy?.stream;
                          const speed =
                            n.status === 'online'
                              ? (st?.bytes_in_per_sec ?? 0) + (st?.bytes_out_per_sec ?? 0)
                              : 0;
                          const shortVer = n.raddy_version?.replace(/^raddy\s+/i, 'v') ?? null;
                          return (
                            <button
                              key={n.id}
                              type="button"
                              onClick={() => onOpenNode(n.id)}
                              className="group flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-xs transition-colors hover:bg-white/[0.03]"
                            >
                              <span className="flex min-w-0 items-center gap-2 font-medium text-[#e5e7eb] group-hover:text-white">
                                <StatusDot status={n.status} glow={n.status === 'online'} />
                                <span className="truncate">
                                  {flag ? `${flag} ` : ''}
                                  {n.name}
                                </span>
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-[#7e8599] tabular-nums">
                                <span>
                                  {speed > 0
                                    ? formatSpeed(speed)
                                    : n.status !== 'online'
                                      ? t('status.offline')
                                      : (shortVer ?? '')}
                                </span>
                                <ChevronRight className="h-3.5 w-3.5 text-[#5c6378] transition-all group-hover:translate-x-0.5 group-hover:text-[#c8cdd8]" />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Files Card */}
                  {files.length > 0 && (
                    <div className="flex flex-col rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 lg:col-span-2 xl:col-span-1">
                      <div className="mb-3 flex items-center gap-2">
                        <span className="text-xs font-medium text-[#eceef2]">{t('nav.files')}</span>
                        <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[10.5px] text-[#7e8599] tabular-nums">
                          {files.length}
                        </span>
                      </div>
                      <div className="divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.05] bg-[#11141c]">
                        {files.slice(0, 5).map((f) => {
                          const fullPath = `managed/${f.rel_path}`;
                          const isCopied = copiedFileId === f.id;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => {
                                void navigator.clipboard.writeText(fullPath);
                                setCopiedFileId(f.id);
                                setTimeout(() => setCopiedFileId((cur) => (cur === f.id ? null : cur)), 1500);
                              }}
                              title={t('profiles.copyPathTitle')}
                              className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-white/[0.03]"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[#d1d5db] group-hover:text-white">
                                  {f.name}
                                </div>
                                <div className="truncate text-[10.5px] text-[#697084]">
                                  {fullPath}
                                </div>
                              </div>
                              {isCopied ? (
                                <Check className="h-3 w-3 shrink-0 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3 shrink-0 text-[#5c6378] opacity-60 transition-opacity group-hover:opacity-100" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </aside>
              )}
            </div>
          )}
        </div>
      )}

      {/* Profile Settings & Default Variables Drawer */}
      <Drawer
        open={settingsDrawerOpen}
        onClose={() => setSettingsDrawerOpen(false)}
        widthClass="max-w-[480px]"
        headerLeading={<ProfileIcon format={format} size="md" />}
        title={t('profiles.settingsTitle')}
        headerExtra={
          <span
            aria-hidden={!isDirty}
            data-visible={isDirty ? 'true' : 'false'}
            className="dirty-pill inline-flex items-center whitespace-nowrap rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200"
          >
            {t('profiles.unsaved')}
          </span>
        }
        subtitle={
          activeProfile
            ? `${activeProfile.name} · ${t('profiles.nodesCount', { count: attachedNodes.length })}`
            : undefined
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setSettingsDrawerOpen(false)}
              className={btnGhostCls}
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                const ok = await handleSave();
                if (ok) setSettingsDrawerOpen(false);
              }}
              className={btnPrimaryCls}
            >
              {busy === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {t('common.save')}
            </button>
          </>
        }
      >
        <div className="animate-page-enter space-y-5 text-xs">
          {/* 1. General Card */}
          <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('profiles.fieldName')}
              </label>
              <input value={name} onChange={(e) => setName(e.target.value)} className={fieldCls} />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('profiles.fieldFormat')}
              </label>
              <FormatPicker value={format} onChange={setFormat} />
            </div>
          </div>

          {/* 2. Default Variables Card */}
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#eceef2]">
                {t('profiles.defaultVars')}{' '}
                <span className="ml-1 text-[11px] font-normal text-[#697084] tabular-nums">
                  {definedVarsCount}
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
              orderKey={activeProfile ? `profile:${activeProfile.id}` : undefined}
              emptyText={t('profiles.defaultVarsEmpty')}
            />

            {missingTemplateVars.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {missingTemplateVars.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setVarsList((prev) => [...prev, { key: v, value: '' }])}
                    className="inline-flex items-center gap-1 rounded-lg border border-dashed border-indigo-400/25 bg-indigo-500/[0.07] px-2 py-1 text-[11px] text-indigo-300 transition-colors hover:border-indigo-400/45 hover:bg-indigo-500/15 hover:text-indigo-200"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    <span>{v}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </Drawer>

      {/* Create New Profile Drawer */}
      <Drawer
        open={createDrawerOpen}
        onClose={() => setCreateDrawerOpen(false)}
        widthClass="max-w-[460px]"
        headerLeading={<ProfileIcon format={newFormat} size="md" />}
        title={t('profiles.createTitle')}
        subtitle={t('profiles.createSubtitle')}
        footer={
          <>
            <button
              type="button"
              onClick={() => setCreateDrawerOpen(false)}
              className={btnGhostCls}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="create-profile-form"
              disabled={busy === 'create'}
              className={btnPrimaryCls}
            >
              {busy === 'create' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('profiles.createBtn')}
            </button>
          </>
        }
      >
        <form id="create-profile-form" onSubmit={handleCreate} className="animate-page-enter space-y-5 text-xs">
          <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('profiles.fieldNameReq')}
              </label>
              <input
                placeholder="xhttp-edge-nginx"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                autoFocus
                className={fieldCls}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('profiles.fieldFormat')}
              </label>
              <FormatPicker value={newFormat} onChange={setNewFormat} />
            </div>
          </div>
        </form>
      </Drawer>

      <ActiveNodesModal
        profile={deployOpen ? activeProfile : null}
        nodes={nodes}
        onClose={() => setDeployOpen(false)}
        onDeployed={onRefresh}
        notify={notify}
      />
    </div>
  );
}

function ProfileListSidebar({
  templates,
  nodes,
  activeProfileId,
  isDirty,
  locale,
  onSelect,
  nodesCountLabel,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  activeProfileId: string | null;
  isDirty: boolean;
  locale: 'ru' | 'en';
  onSelect: (id: string) => void;
  nodesCountLabel: (count: number) => string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);

  const updateFades = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setFadeTop(el.scrollTop > 4);
    setFadeBottom(el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateFades();
    const ro = new ResizeObserver(updateFades);
    ro.observe(el);
    return () => ro.disconnect();
  }, [templates.length, updateFades]);

  return (
    <aside className="relative max-h-[320px] w-full shrink-0 md:sticky md:top-5 md:h-[calc(100vh-176px)] md:max-h-none md:min-h-[460px] md:w-[232px]">
      <div
        ref={scrollRef}
        onScroll={updateFades}
        className="h-full space-y-2 overflow-y-auto overscroll-contain pr-1 pb-3"
      >
        {templates.map((tpl) => {
          const active = tpl.id === activeProfileId;
          const count = nodes.filter((n) => n.template_id === tpl.id).length;
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() => onSelect(tpl.id)}
              className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition-all ${
                active
                  ? 'border-indigo-400/40 bg-[#1a1e29]'
                  : 'border-white/[0.06] bg-[#171a21] hover:border-white/[0.12] hover:bg-[#191d26]'
              }`}
            >
              <ProfileIcon format={tpl.format} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`truncate text-[13px] font-medium ${
                      active ? 'text-white' : 'text-[#d1d5db]'
                    }`}
                  >
                    {tpl.name}
                  </span>
                  {active && isDirty && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                  )}
                </div>
                <div className="mt-0.5 flex items-center justify-between text-[11px] text-[#7e8599] tabular-nums">
                  <span>{nodesCountLabel(count)}</span>
                  <span>{formatRelativeTime(tpl.updated_at, locale)}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Smooth dynamic edge fades so cards never clip harshly */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-8 bg-gradient-to-b from-[#111318] via-[#111318]/75 to-transparent transition-opacity duration-200 ${
          fadeTop ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#111318] via-[#111318]/80 to-transparent transition-opacity duration-200 ${
          fadeBottom ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </aside>
  );
}

function FormatPicker({
  value,
  onChange,
}: {
  value: 'caddyfile' | 'json';
  onChange: (next: 'caddyfile' | 'json') => void;
}) {
  const options: Array<{ id: 'caddyfile' | 'json'; label: string; activeCls: string; checkCls: string }> = [
    {
      id: 'caddyfile',
      label: 'Raddyfile',
      activeCls: 'border-indigo-400/45 bg-indigo-500/[0.11] text-white',
      checkCls: 'text-indigo-300',
    },
    {
      id: 'json',
      label: 'raddy.json',
      activeCls: 'border-sky-400/45 bg-sky-500/[0.10] text-white',
      checkCls: 'text-sky-300',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2.5">
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-all duration-150 ${
              active
                ? opt.activeCls
                : 'border-white/[0.06] bg-[#0e1118] text-[#98a0b4] hover:border-white/[0.12] hover:bg-[#10141d] hover:text-white'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <ProfileIcon format={opt.id} />
              <span className="truncate text-xs font-medium">{opt.label}</span>
            </span>
            {active && <Check className={`h-3.5 w-3.5 shrink-0 ${opt.checkCls}`} />}
          </button>
        );
      })}
    </div>
  );
}
