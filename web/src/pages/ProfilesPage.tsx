import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Loader2,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, type ManagedFileRow, type NodeRow, type TemplateRow } from '../api';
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
  const [listQuery, setListQuery] = useState('');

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

  // Extract {{var}} placeholders live from editor content + defined default vars
  const detectedVars = useMemo(() => {
    const set = new Set<string>();
    const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
      set.add(m[1]);
    }
    for (const row of varsList) {
      if (row.key.trim()) set.add(row.key.trim());
    }
    return Array.from(set);
  }, [body, varsList]);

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

  const filteredTemplates = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((tpl) => tpl.name.toLowerCase().includes(q));
  }, [templates, listQuery]);

  const editorHeight = fullscreen ? '100%' : '100%';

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
          {/* P1 Left Sidebar: Fixed-viewport sticky Mist Glass card with internal scroll */}
          {!fullscreen && (
            <aside className="flex max-h-[320px] w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21] md:sticky md:top-5 md:h-[calc(100vh-176px)] md:max-h-none md:min-h-[460px] md:w-[236px]">
              {templates.length > 5 && (
                <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.05] px-3 py-2.5">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#697084]" />
                  <input
                    value={listQuery}
                    onChange={(e) => setListQuery(e.target.value)}
                    placeholder={t('profiles.searchPlaceholder')}
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="off"
                    autoComplete="off"
                    className="w-full min-w-0 bg-transparent text-xs text-[#eceef2] placeholder:text-[#62697d] focus:outline-none"
                  />
                  {listQuery && (
                    <button
                      type="button"
                      onClick={() => setListQuery('')}
                      className="shrink-0 text-[#697084] transition-colors hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-1.5">
                {filteredTemplates.length === 0 ? (
                  <div className="px-3 py-8 text-center text-xs text-[#697084]">
                    {t('common.notFound')}
                  </div>
                ) : (
                  filteredTemplates.map((tpl) => {
                    const active = tpl.id === activeProfile?.id;
                    const count = nodes.filter((n) => n.template_id === tpl.id).length;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => requestSwitchProfile(tpl.id)}
                        className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-all ${
                          active
                            ? 'border-indigo-400/35 bg-indigo-500/[0.12]'
                            : 'border-transparent hover:bg-white/[0.04]'
                        }`}
                      >
                        <ProfileIcon format={tpl.format} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className={`truncate text-[12.5px] font-medium ${
                                active ? 'text-white' : 'text-[#d1d5db]'
                              }`}
                            >
                              {tpl.name}
                            </span>
                            {active && isDirty && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between text-[10.5px] text-[#7e8599] tabular-nums">
                            <span>{t('profiles.nodesCount', { count })}</span>
                            <span>{formatRelativeTime(tpl.updated_at, locale)}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>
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

              {/* M2 Right Side Panel: Template Variables + Attached Nodes + Files */}
              {!fullscreen && (
                <aside className="w-full shrink-0 space-y-3.5 xl:w-[256px]">
                  <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#171a21] p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                        {t('profiles.templateVars')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSettingsDrawerOpen(true)}
                        className="text-[11px] text-indigo-300 hover:text-indigo-200"
                      >
                        {t('common.edit')}
                      </button>
                    </div>
                    {detectedVars.length === 0 ? (
                      <p className="text-[11px] text-[#697084]">
                        {t('profiles.varsPlaceholderHint')}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {detectedVars.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(`{{${v}}}`);
                              notify('ok', t('profiles.copiedVar', { name: v }));
                            }}
                            className="rounded-lg border border-indigo-400/20 bg-indigo-500/12 px-2 py-1 text-[11px] text-indigo-200 transition-colors hover:bg-indigo-500/20"
                          >
                            {`{{${v}}}`}
                          </button>
                        ))}
                      </div>
                    )}
                    <p className="text-[11px] leading-relaxed text-[#697084]">
                      {t('profiles.varsDefaultsNote')}
                    </p>
                  </div>

                  <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#171a21] p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                        {t('profiles.nodesCardTitle', { count: attachedNodes.length })}
                      </span>
                      {attachedNodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setDeployOpen(true)}
                          className="text-[11px] text-indigo-300 hover:text-indigo-200"
                        >
                          {t('profiles.deployArrow')}
                        </button>
                      )}
                    </div>
                    {attachedNodes.length === 0 ? (
                      <div className="text-xs text-[#697084]">{t('profiles.noAttachedNodes')}</div>
                    ) : (
                      <div className="space-y-1.5">
                        {attachedNodes.map((n) => {
                          const flag = regionFlag(n.region);
                          return (
                            <button
                              key={n.id}
                              type="button"
                              onClick={() => onOpenNode(n.id)}
                              className="flex w-full items-center justify-between rounded-xl border border-white/[0.04] bg-[#12151c] px-3 py-2 text-left text-xs transition-colors hover:border-indigo-400/30 hover:text-white"
                            >
                              <span className="flex min-w-0 items-center gap-2 text-[#e5e7eb]">
                                <StatusDot status={n.status} />
                                <span className="truncate">
                                  {flag ? `${flag} ` : ''}
                                  {n.name}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {files.length > 0 && (
                    <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#171a21] p-4">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
                        {t('profiles.filesCardTitle', { count: files.length })}
                      </div>
                      <div className="space-y-1.5">
                        {files.slice(0, 5).map((f) => {
                          const fullPath = `managed/${f.rel_path}`;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => {
                                void navigator.clipboard.writeText(fullPath);
                                notify('ok', t('profiles.copiedPath', { path: fullPath }));
                              }}
                              title={t('profiles.copyPathTitle')}
                              className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.04] bg-[#12151c] px-3 py-2 text-left text-xs transition-colors hover:border-white/[0.1]"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[#d1d5db]">{f.name}</div>
                                <div className="truncate text-[10.5px] text-[#697084]">
                                  {fullPath}
                                </div>
                              </div>
                              <Copy className="h-3 w-3 shrink-0 text-[#697084]" />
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
