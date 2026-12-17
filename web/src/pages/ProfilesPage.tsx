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
  SlidersHorizontal,
  Trash2,
  Upload,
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
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  inputCls,
  regionFlag,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n } from '../i18n';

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
  const [desc, setDesc] = useState('');
  const [format, setFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [body, setBody] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);

  const [busy, setBusy] = useState<'save' | 'validate' | 'create' | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);
  const [deployOpen, setDeployOpen] = useState(false);

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newFormat, setNewFormat] = useState<'caddyfile' | 'json'>('caddyfile');

  const [statusLine, setStatusLine] = useState<{ kind: 'ok' | 'err'; text: string }>(() => ({
    kind: 'ok',
    text: t('profiles.readyToEdit'),
  }));

  useEffect(() => {
    if (!activeProfile) return;
    setName(activeProfile.name);
    setDesc(activeProfile.description);
    setFormat(activeProfile.format);
    setBody(activeProfile.body);
    setVarsList(
      Object.entries(activeProfile.default_vars ?? {}).map(([key, value]) => ({
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })),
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
    if (desc !== activeProfile.description) return true;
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
  }, [activeProfile, name, desc, format, body, varsList]);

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
        description: desc.trim(),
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
  }, [activeProfile, body, desc, format, name, notify, onRefresh, t, varsList]);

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
        description: newDesc.trim(),
        format: newFormat,
        body: newFormat === 'caddyfile' ? STARTER_BODY : '{\n  "sites": []\n}\n',
        default_vars:
          newFormat === 'caddyfile'
            ? { domain: 'example.com', upstream: 'h2c+unix///dev/shm/xray-xhttp.sock' }
            : {},
      });
      setCreateDrawerOpen(false);
      setNewName('');
      setNewDesc('');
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

  const editorHeight = fullscreen ? 'calc(100vh - 200px)' : '500px';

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
        /* P1: Slim Profile List Left + Wide Code Editor Center + M2: Variables & Nodes Right */
        <div className={`flex flex-col items-stretch gap-4 md:flex-row ${fullscreen ? 'flex-1 min-h-0' : ''}`}>
          {/* P1 Left Sidebar: Profile List */}
          {!fullscreen && (
            <aside className="w-full shrink-0 space-y-2 md:w-[224px]">
              {templates.map((tpl) => {
                const active = tpl.id === activeProfile?.id;
                const count = nodes.filter((n) => n.template_id === tpl.id).length;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => requestSwitchProfile(tpl.id)}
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
                        <span>{t('profiles.nodesCount', { count })}</span>
                        <span>{formatRelativeTime(tpl.updated_at, locale)}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </aside>
          )}

          {/* Center + M2 Right Column */}
          {activeProfile && (
            <div className="flex min-w-0 flex-1 flex-col gap-4 xl:flex-row">
              {/* Editor Surface */}
              <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                {/* Editor Top Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <ProfileIcon format={format} size="md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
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
                      <div className="mt-0.5 truncate text-[11px] text-[#7e8599]">
                        {desc ||
                          t('profiles.updatedMeta', {
                            count: attachedNodes.length,
                            time: formatRelativeTime(activeProfile.updated_at, locale),
                          })}
                      </div>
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
                <div className="flex-1 bg-[#11141b]">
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
        widthClass="max-w-[460px]"
        title={t('profiles.settingsTitle')}
        subtitle={activeProfile?.name}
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
              {t('common.save')}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">
                {t('profiles.fieldName')}
              </label>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">
                {t('profiles.fieldDesc')}
              </label>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder={t('profiles.fieldDescPlaceholder')}
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">
                {t('profiles.fieldFormat')}
              </label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'caddyfile' | 'json')}
                className={inputCls}
              >
                <option value="caddyfile">Raddyfile</option>
                <option value="json">raddy.json</option>
              </select>
            </div>
          </div>

          <div className="space-y-2.5 border-t border-white/[0.06] pt-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#d1d5db]">
                {t('profiles.defaultVars')}
              </span>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-xs text-indigo-300 hover:text-indigo-200"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('common.add')}
              </button>
            </div>
            <VarsEditor
              rows={varsList}
              onChange={setVarsList}
              emptyText={t('profiles.defaultVarsEmpty')}
            />
          </div>
        </div>
      </Drawer>

      {/* Create New Profile Drawer */}
      <Drawer
        open={createDrawerOpen}
        onClose={() => setCreateDrawerOpen(false)}
        widthClass="max-w-[440px]"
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
        <form id="create-profile-form" onSubmit={handleCreate} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] text-[#838a9c]">
              {t('profiles.fieldNameReq')}
            </label>
            <input
              placeholder="xhttp-edge-nginx"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              autoFocus
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[#838a9c]">
              {t('profiles.fieldDesc')}
            </label>
            <input
              placeholder={t('profiles.newDescPlaceholder')}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[#838a9c]">
              {t('profiles.fieldFormat')}
            </label>
            <select
              value={newFormat}
              onChange={(e) => setNewFormat(e.target.value as 'caddyfile' | 'json')}
              className={inputCls}
            >
              <option value="caddyfile">Raddyfile</option>
              <option value="json">raddy.json</option>
            </select>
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
