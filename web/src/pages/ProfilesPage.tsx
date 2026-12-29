import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Code2,
  Copy,
  Globe,
  GripVertical,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  api,
  formatSpeed,
  type GlobalVarRow,
  type ManagedFileRow,
  type NodeGroupRow,
  type NodeRow,
  type TemplateRow,
  type VarLayerSource,
} from '../api';
import {
  SECRET_VAR_MASK,
  SOURCE_BADGE_STYLES,
  extractTemplatePlaceholders,
} from '../cascade';
import { CodeEditor } from '../components/CodeEditor';
import { useSortableList } from '../components/useSortableList';
import {
  DirtyBadge,
  Drawer,
  EmptyState,
  IconBtn,
  PageHeader,
  ProfileIcon,
  SearchInput,
  StatusDot,
  VarsEditor,
  applySavedVarsOrder,
  btnDangerCls,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  inputCls,
  regionFlag,
  useBodyScrollLock,
  useEscapeLayer,
  useLiquidPill,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n } from '../i18n';
import { renderTemplateForFormat } from '../templateFormat';

type StudioTab = 'code' | 'vars' | 'nodes';

type DeployItemResult = {
  node_name: string;
  outcome: { ok: boolean; error?: string; result?: { error?: string } };
};

export const STARTER_BODY = `:80 {
    respond "Hello world from Raddy!"
}
`;

export const STARTER_JSON_BODY = `{
  "sites": [
    {
      "hosts": ["*"],
      "tls": false,
      "responses": [
        {
          "body": "Hello world from Raddy!"
        }
      ]
    }
  ]
}
`;

function substituteJsonVarsForValidation(
  body: string,
  defaultVars: Record<string, string>,
  globalVars: GlobalVarRow[],
  group: NodeGroupRow | null,
): string {
  const globalMap = new Map<string, string>();
  for (const gv of globalVars) {
    globalMap.set(gv.key, gv.is_secret ? 'secret' : gv.value);
  }
  const groupMap = new Map<string, string>();
  if (group) {
    for (const [k, v] of Object.entries(group.vars ?? {})) {
      groupMap.set(k, typeof v === 'string' ? v : String(v));
    }
    for (const sk of group.secret_var_keys ?? []) {
      groupMap.set(sk, 'secret');
    }
  }
  return renderTemplateForFormat(
    'json',
    body,
    'node-1',
    '127.0.0.1',
    'DE',
    defaultVars,
    undefined,
    true,
    {
      globalVars: globalMap,
      groupVars: groupMap,
      nodeGroup: group?.name ?? '',
    },
  ).rendered;
}

export function ProfilesPage({
  templates,
  nodes,
  files,
  globalVars,
  nodeGroups,
  selectedProfileId,
  onSelectProfile,
  onReorderProfiles,
  onOpenNode,
  onOpenGlobalVars,
  onRefresh,
  onConfirm,
  notify,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  files: ManagedFileRow[];
  globalVars: GlobalVarRow[];
  nodeGroups: NodeGroupRow[];
  selectedProfileId: string | null;
  onSelectProfile: (id: string | null) => void;
  onReorderProfiles: (ids: string[]) => Promise<void>;
  onOpenNode: (nodeId: string) => void;
  onOpenGlobalVars?: (varKey?: string | null) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t } = useI18n();
  const activeProfile = useMemo(() => {
    if (selectedProfileId) {
      const found = templates.find((tpl) => tpl.id === selectedProfileId);
      if (found) return found;
    }
    return templates[0] ?? null;
  }, [templates, selectedProfileId]);

  const [studioTab, setStudioTab] = useState<StudioTab>('code');
  const [name, setName] = useState('');
  const [format, setFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [body, setBody] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);

  const [busy, setBusy] = useState<'save' | 'validate' | 'deploy' | 'create' | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useBodyScrollLock(fullscreen);
  useEscapeLayer(fullscreen, () => setFullscreen(false));
  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);
  const [deployResults, setDeployResults] = useState<DeployItemResult[] | null>(null);

  const [newName, setNewName] = useState('');
  const [newFormat, setNewFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [validateGroupId, setValidateGroupId] = useState<string>('');
  const [copiedVarKey, setCopiedVarKey] = useState<string | null>(null);
  const copyVarTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyVarTimerRef.current !== null) window.clearTimeout(copyVarTimerRef.current);
    };
  }, []);

  const openCreateDrawer = () => {
    setNewName('');
    setNewFormat('caddyfile');
    setCreateDrawerOpen(true);
  };

  const [statusLine, setStatusLine] = useState<{ kind: 'ok' | 'err'; text: string }>(() => ({
    kind: 'ok',
    text: t('profiles.readyToEdit'),
  }));
  const [validationDetail, setValidationDetail] = useState<string | null>(null);
  const hydratedProfileIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeProfile) {
      hydratedProfileIdRef.current = null;
      return;
    }
    if (hydratedProfileIdRef.current === activeProfile.id) return;
    hydratedProfileIdRef.current = activeProfile.id;
    setName(activeProfile.name);
    setFormat(activeProfile.format);
    setBody(activeProfile.body);
    setDeployResults(null);
    setValidationDetail(null);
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

  const definedVarsCount = varsList.filter((r) => r.key.trim()).length;

  const selectedValidateGroup = useMemo(
    () => nodeGroups.find((g) => g.id === validateGroupId) ?? null,
    [nodeGroups, validateGroupId],
  );

  const globalByKey = useMemo(
    () => new Map(globalVars.map((gv) => [gv.key.trim(), gv])),
    [globalVars],
  );

  const missingTemplateVars = useMemo(() => {
    const existing = new Set(varsList.map((r) => r.key.trim()).filter(Boolean));
    const groupVars = selectedValidateGroup?.vars ?? {};
    const groupSecrets = new Set(selectedValidateGroup?.secret_var_keys ?? []);
    return detectedVars.filter(
      (v) =>
        !v.startsWith('node.') &&
        !existing.has(v) &&
        !globalByKey.has(v) &&
        !(selectedValidateGroup && (groupSecrets.has(v) || v in groupVars)),
    );
  }, [detectedVars, varsList, globalByKey, selectedValidateGroup]);

  const editorCompletionVars = useMemo(() => {
    const keys = new Set<string>(detectedVars);
    for (const gv of globalVars) keys.add(gv.key.trim());
    for (const row of varsList) {
      if (row.key.trim()) keys.add(row.key.trim());
    }
    for (const grp of nodeGroups) {
      for (const k of Object.keys(grp.vars ?? {})) keys.add(k);
      for (const sk of grp.secret_var_keys ?? []) keys.add(sk);
    }
    return Array.from(keys);
  }, [detectedVars, globalVars, varsList, nodeGroups]);

  const editorCompletionPaths = useMemo(
    () => files.map((f) => `managed/${f.rel_path}`),
    [files],
  );

  const detectedCoverage = useMemo(() => {
    const placeholders = extractTemplatePlaceholders(body);
    const profileByKey = new Map<string, string>();
    for (const row of varsList) {
      if (row.key.trim()) profileByKey.set(row.key.trim(), row.value);
    }
    const groupVars = selectedValidateGroup?.vars ?? {};
    const groupSecretSet = new Set(selectedValidateGroup?.secret_var_keys ?? []);
    const builtins = new Set(['node.name', 'node.host', 'node.region', 'node.group']);

    return placeholders.map((key) => {
      let source: VarLayerSource | 'unresolved' = 'unresolved';
      let isSecret = false;
      let previewValue = '';
      if (builtins.has(key)) {
        source = 'builtin';
        previewValue =
          key === 'node.group' ? (selectedValidateGroup?.name ?? '') : `<${key}>`;
      } else if (selectedValidateGroup && (groupSecretSet.has(key) || key in groupVars)) {
        source = 'group';
        isSecret = groupSecretSet.has(key);
        previewValue = isSecret ? SECRET_VAR_MASK : String(groupVars[key] ?? '');
      } else if (profileByKey.has(key)) {
        source = 'profile';
        previewValue = profileByKey.get(key) ?? '';
      } else if (globalByKey.has(key)) {
        const gv = globalByKey.get(key)!;
        source = 'global';
        isSecret = gv.is_secret;
        previewValue = gv.is_secret ? SECRET_VAR_MASK : gv.value;
      }
      return { key, source, isSecret, previewValue };
    });
  }, [body, globalByKey, varsList, selectedValidateGroup]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!activeProfile) return false;
    if (!name.trim()) {
      notify('err', t('profiles.fieldNameReq'));
      return false;
    }
    const default_vars: Record<string, string> = {};
    for (const row of varsList) {
      if (row.key.trim()) default_vars[row.key.trim()] = row.value;
    }
    if (format === 'json' && body.trim().length > 0) {
      try {
        JSON.parse(
          substituteJsonVarsForValidation(
            body,
            default_vars,
            globalVars,
            selectedValidateGroup,
          ),
        );
      } catch (e) {
        const cleanErr = (e as Error).message;
        const msg = `${new Date().toLocaleTimeString()} · ${t('profiles.jsonError', { msg: cleanErr })}`;
        setStatusLine({ kind: 'err', text: msg });
        setValidationDetail(cleanErr);
        notify('err', t('profiles.invalidJson'));
        return false;
      }
    }

    setBusy('save');
    try {
      await api.updateTemplate(activeProfile.id, {
        name: name.trim(),
        description: activeProfile.description ?? '',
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
  }, [
    activeProfile,
    body,
    format,
    globalVars,
    name,
    notify,
    onRefresh,
    selectedValidateGroup,
    t,
    varsList,
  ]);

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

  const handleValidateLocal = async () => {
    setBusy('validate');
    try {
      const default_vars: Record<string, string> = {};
      for (const row of varsList) {
        if (row.key.trim()) default_vars[row.key.trim()] = row.value;
      }
      const res = await api.validateTemplate({
        format,
        body,
        default_vars,
        group_id: validateGroupId || null,
      });
      const time = new Date().toLocaleTimeString();
      const unresolvedSuffix =
        res.unresolved_vars.length > 0
          ? ` (${t('profiles.validateUnresolved', { vars: res.unresolved_vars.join(', ') })})`
          : '';

      const stripTmpPrefix = (raw: string) =>
        raw
          .replace(/\/(?:private\/)?tmp\/(?:raddy-panel-validate|rpv)-[a-zA-Z0-9-]+\//g, '')
          .trim();

      if (res.ok) {
        const msg = stripTmpPrefix(res.stdout || t('profiles.validDefaultMsg')) + unresolvedSuffix;
        setStatusLine({ kind: 'ok', text: `${time} · ${msg}` });
        setValidationDetail(null);
        notify('ok', t('profiles.validateLocalOk'));
      } else {
        const rawErr = stripTmpPrefix(
          [res.error, res.stderr].filter(Boolean)[0] || t('editNode.invalidToast'),
        );
        const msg = rawErr + unresolvedSuffix;
        setStatusLine({ kind: 'err', text: `${time} · ${msg}` });
        setValidationDetail(msg);
        notify('err', t('profiles.validateLocalErr'));
      }
    } catch (e) {
      const errMsg = (e as Error).message;
      setStatusLine({ kind: 'err', text: `${new Date().toLocaleTimeString()} · ${errMsg}` });
      setValidationDetail(errMsg);
      notify('err', errMsg);
    } finally {
      setBusy(null);
    }
  };

  const handleDeployAll = async () => {
    if (!activeProfile || attachedNodes.length === 0) return;
    if (isDirty) {
      const saved = await handleSave();
      if (!saved) return;
    }
    setBusy('deploy');
    setDeployResults(null);
    try {
      const res = await api.deployTemplate(activeProfile.id);
      setDeployResults(res.results);
      const failed = res.results.filter((r) => !r.outcome.ok).length;
      notify(
        failed === 0 ? 'ok' : 'err',
        t('deployProfile.deployedToast', {
          count: res.deployed,
          failed: failed ? t('deployProfile.failedSuffix', { count: failed }) : '',
        }),
      );
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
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
        body: newFormat === 'caddyfile' ? STARTER_BODY : STARTER_JSON_BODY,
        default_vars: {},
      });
      setCreateDrawerOpen(false);
      setNewName('');
      await onRefresh();
      onSelectProfile(created.id);
      setStudioTab('code');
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
        count > 0 ? t('profiles.deleteWithNodes', { count }) : t('profiles.deletePermanent'),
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
              onClick={openCreateDrawer}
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
              onClick={openCreateDrawer}
              className={btnPrimaryCls}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('profiles.newProfile')}
            </button>
          }
        />
      ) : (
        /* Command Studio: 2-Column Layout (Compact Borderless Rail + Unified Studio Canvas) */
        <div
          className={`flex flex-col items-start gap-4 md:flex-row ${fullscreen ? 'min-h-0 flex-1 items-stretch' : ''}`}
        >
          {!fullscreen && (
            <ProfileListSidebar
              templates={templates}
              nodes={nodes}
              activeProfileId={activeProfile?.id ?? null}
              isDirty={isDirty}
              onSelect={requestSwitchProfile}
              onReorder={(ids) => void onReorderProfiles(ids)}
            />
          )}

          {activeProfile && (
            <div
              className={`flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21] ${
                fullscreen
                  ? 'min-h-0 h-full w-full'
                  : 'h-[560px] w-full md:h-[calc(100vh-176px)] md:min-h-[480px]'
              }`}
            >
              {/* Unified Studio Header */}
              <div className="flex min-h-[56px] flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <ProfileIcon format={format} size="md" />
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-white">
                      {name || activeProfile.name}
                    </span>
                    <span className="rounded-lg bg-white/[0.05] px-2 py-0.5 text-[11px] text-[#98a0b4]">
                      {format === 'json' ? 'JSON' : 'Raddyfile'}
                    </span>
                    <DirtyBadge visible={isDirty} label={t('profiles.unsaved')} />
                  </div>
                </div>

                {/* Center A2 Liquid Tab Switcher */}
                <StudioTabSwitcher
                  value={studioTab}
                  onChange={setStudioTab}
                  varsCount={definedVarsCount}
                  nodesCount={attachedNodes.length}
                />

                {/* Right Primary Actions */}
                <div className="flex items-center gap-2">
                  {nodeGroups.length > 0 && (
                    <div className="hidden items-center gap-1.5 lg:flex">
                      <Layers className="h-3.5 w-3.5 text-[#7e8599]" />
                      <select
                        aria-label={t('cascade.validateWithGroup')}
                        value={validateGroupId}
                        onChange={(e) => setValidateGroupId(e.target.value)}
                        className="h-8 max-w-[190px] rounded-xl border border-white/[0.08] bg-[#11141c] px-2.5 text-[11.5px] text-[#d8dce6] focus:border-indigo-400/50 focus:outline-none"
                      >
                        <option value="">{t('cascade.noGroupPreview')}</option>
                        {nodeGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleValidateLocal()}
                    title={t('profiles.validateLocalTitle')}
                    className={`${btnGhostCls} !h-8 !px-3`}
                  >
                    {busy === 'validate' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>{t('profiles.validate')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null || !isDirty || !name.trim()}
                    onClick={() => void handleSave()}
                    className={`${btnPrimaryCls} !h-8 !px-3.5`}
                  >
                    {busy === 'save' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    <span>{t('common.save')}</span>
                  </button>
                </div>
              </div>

              {/* Live Detected {{placeholders}} Cascade Coverage Bar */}
              {(studioTab === 'code' || studioTab === 'vars') &&
                (detectedCoverage.length > 0 || nodeGroups.length > 0) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#14171f] px-5 py-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-[#6f7688]">
                        {t('cascade.detectedBarTitle')}:
                      </span>
                      {detectedCoverage.length === 0 ? (
                        <span className="text-[#5c6378]">{t('cascade.noPlaceholders')}</span>
                      ) : (
                        detectedCoverage.map(({ key, source, isSecret, previewValue }) => {
                          const copied = copiedVarKey === key;
                          const badgeLabel =
                            source === 'unresolved'
                              ? t('cascade.needsNodeOrGroup')
                              : source === 'global'
                                ? t('cascade.source.global')
                                : source === 'profile'
                                  ? t('cascade.source.profile')
                                  : source === 'group'
                                    ? t('cascade.source.group')
                                    : t('cascade.source.builtin');
                          return (
                            <button
                              key={key}
                              type="button"
                              title={
                                source === 'unresolved'
                                  ? `{{${key}}} — ${badgeLabel}`
                                  : `{{${key}}} = ${previewValue}`
                              }
                              onClick={() => {
                                if (source === 'unresolved' && onOpenGlobalVars) {
                                  onOpenGlobalVars(key);
                                  return;
                                }
                                if (copyText(`{{${key}}}`)) {
                                  setCopiedVarKey(key);
                                  if (copyVarTimerRef.current !== null) {
                                    window.clearTimeout(copyVarTimerRef.current);
                                  }
                                  copyVarTimerRef.current = window.setTimeout(() => {
                                    copyVarTimerRef.current = null;
                                    setCopiedVarKey((cur) => (cur === key ? null : cur));
                                  }, 1400);
                                }
                              }}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 transition-opacity hover:opacity-90 ${SOURCE_BADGE_STYLES[source]}`}
                            >
                              <span className="code-font font-medium">{`{{${key}}}`}</span>
                              {isSecret && <Lock className="h-2.5 w-2.5 opacity-85" />}
                              <span className="opacity-75">· {badgeLabel}</span>
                              {copied && <Check className="h-2.5 w-2.5 text-emerald-300" />}
                            </button>
                          );
                        })
                      )}
                    </div>

                    {nodeGroups.length > 0 && (
                      <div className="flex items-center gap-1.5 lg:hidden">
                        <span className="text-[#6f7688]">{t('cascade.validateWithGroup')}</span>
                        <select
                          value={validateGroupId}
                          onChange={(e) => setValidateGroupId(e.target.value)}
                          className="h-7 rounded-lg border border-white/[0.08] bg-[#11141c] px-2 text-[11px] text-[#d8dce6]"
                        >
                          <option value="">{t('cascade.noGroupPreview')}</option>
                          {nodeGroups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}

              {/* TAB 1: CODE — Line 1 starts flush right beneath the unified header */}
              {studioTab === 'code' && (
                <>
                  <div className="min-h-0 flex-1 bg-[#11141b]">
                    <CodeEditor
                      value={body}
                      onChange={(next) => {
                        setBody(next);
                        if (validationDetail) setValidationDetail(null);
                      }}
                      format={format}
                      height="100%"
                      completionVars={editorCompletionVars}
                      completionPaths={editorCompletionPaths}
                      diagnosticError={validationDetail}
                    />
                  </div>

                  {validationDetail && (
                    <div className="flex items-start justify-between gap-3 border-t border-rose-400/25 bg-rose-500/[0.08] px-5 py-2.5 text-[11px] text-rose-200">
                      <pre className="code-font max-h-28 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words leading-relaxed">
                        {validationDetail}
                      </pre>
                      <button
                        type="button"
                        onClick={() => setValidationDetail(null)}
                        title={t('common.close')}
                        className="shrink-0 rounded-lg p-1 text-rose-200/70 transition-colors hover:bg-white/[0.06] hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Clean Bottom Footer Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-[#14171f] px-5 py-2.5 text-[11.5px]">
                    <span
                      className={`min-w-0 truncate tabular-nums ${
                        statusLine.kind === 'err' ? 'text-rose-300' : 'text-[#7e8599]'
                      }`}
                    >
                      {statusLine.text}
                    </span>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleFormat}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-[#838a9c] transition-colors hover:bg-white/[0.06] hover:text-white"
                      >
                        <Code2 className="h-3 w-3" />
                        <span>{t('profiles.format')}</span>
                      </button>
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
                    </div>
                  </div>
                </>
              )}

              {/* TAB 2: VARIABLES & PROFILE SETTINGS */}
              {studioTab === 'vars' && (
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                  {/* Default Variables Card */}
                  <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                    <div className="flex items-center justify-between gap-2">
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
                        <span>{t('common.add')}</span>
                      </button>
                    </div>

                    <VarsEditor
                      rows={varsList}
                      onChange={setVarsList}
                      orderKey={`profile:${activeProfile.id}`}
                    />

                    {/* Auto-detected missing {{vars}} */}
                    {missingTemplateVars.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.05] pt-3">
                        <span className="text-[11px] text-[#697084]">
                          {t('profiles.templateVars')}:
                        </span>
                        {missingTemplateVars.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() =>
                              setVarsList((prev) => [...prev, { key: v, value: '' }])
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/25 bg-indigo-500/10 px-2 py-0.5 text-[11px] text-indigo-200 transition-colors hover:bg-indigo-500/20"
                          >
                            <Plus className="h-2.5 w-2.5" />
                            <span>{v}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Quick copy placeholders */}
                    {orderedVarEntries.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.05] pt-3">
                        <span className="mr-1 text-[11px] text-[#697084]">
                          {t('profiles.quickCopyVars')}:
                        </span>
                        {orderedVarEntries.map(({ key }) => {
                          const copied = copiedVarKey === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => {
                                if (copyText(`{{${key}}}`)) {
                                  setCopiedVarKey(key);
                                  if (copyVarTimerRef.current !== null) {
                                    window.clearTimeout(copyVarTimerRef.current);
                                  }
                                  copyVarTimerRef.current = window.setTimeout(() => {
                                    copyVarTimerRef.current = null;
                                    setCopiedVarKey((cur) => (cur === key ? null : cur));
                                  }, 1400);
                                }
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.06] bg-[#0f1218] px-2.5 py-1 text-[11px] text-[#c8cdd8] transition-colors hover:border-indigo-400/35 hover:text-white"
                            >
                              <span>{key}</span>
                              {copied ? (
                                <Check className="h-3 w-3 text-emerald-300" />
                              ) : (
                                <Copy className="h-3 w-3 text-[#697084]" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Cluster Global Variables Card */}
                  <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#eceef2]">
                        <Globe className="h-3.5 w-3.5 text-sky-300" />
                        <span>{t('nav.globalVars')}</span>
                        <span className="ml-0.5 text-[11px] font-normal text-[#697084] tabular-nums">
                          {globalVars.length}
                        </span>
                      </span>
                      {onOpenGlobalVars && (
                        <button
                          type="button"
                          onClick={() => onOpenGlobalVars(null)}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-500/12 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/20 hover:text-sky-100"
                        >
                          <span>{t('gvars.manageBtn')}</span>
                        </button>
                      )}
                    </div>

                    {globalVars.length === 0 ? (
                      <p className="text-[11px] text-[#697084]">{t('gvars.empty')}</p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {globalVars.map((gv) => {
                          const key = gv.key.trim();
                          const used = detectedVars.includes(key);
                          const copied = copiedVarKey === `global:${key}`;
                          return (
                            <button
                              key={gv.key}
                              type="button"
                              title={
                                gv.is_secret
                                  ? `{{${key}}} = ${SECRET_VAR_MASK}`
                                  : `{{${key}}} = ${gv.value || '""'}`
                              }
                              onClick={() => {
                                if (copyText(`{{${key}}}`)) {
                                  setCopiedVarKey(`global:${key}`);
                                  if (copyVarTimerRef.current !== null) {
                                    window.clearTimeout(copyVarTimerRef.current);
                                  }
                                  copyVarTimerRef.current = window.setTimeout(() => {
                                    copyVarTimerRef.current = null;
                                    setCopiedVarKey((cur) =>
                                      cur === `global:${key}` ? null : cur,
                                    );
                                  }, 1400);
                                }
                              }}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] transition-colors ${
                                used
                                  ? SOURCE_BADGE_STYLES.global
                                  : 'border-white/[0.07] bg-[#0f1218] text-[#98a0b4] hover:border-sky-400/30 hover:text-sky-200'
                              }`}
                            >
                              <span className="code-font font-medium">{`{{${key}}}`}</span>
                              {gv.is_secret ? (
                                <Lock className="h-2.5 w-2.5 opacity-80" />
                              ) : (
                                <span className="max-w-[140px] truncate opacity-75">
                                  = {gv.value || '""'}
                                </span>
                              )}
                              {copied && <Check className="h-2.5 w-2.5 text-emerald-300" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Profile Identity & Format Card */}
                  <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[#eceef2]">
                        {t('profiles.identityCard')}
                      </span>
                      <button
                        type="button"
                        onClick={() => requestDeleteProfile(activeProfile)}
                        className={`${btnDangerCls} !h-8 !px-3`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{t('common.delete')}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                          {t('profiles.fieldName')}
                        </label>
                        <input
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          spellCheck={false}
                          className="h-[46px] w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3.5 text-[13px] font-medium text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                          {t('profiles.fieldFormat')}
                        </label>
                        <FormatPicker value={format} onChange={setFormat} />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: ATTACHED NODES & INLINE DEPLOY */}
              {studioTab === 'nodes' && (
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
                  <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                    <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-[#eceef2]">
                          {t('deployProfile.targetNodes', { count: attachedNodes.length })}
                        </span>
                        <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-[#8c93a6] tabular-nums">
                          {attachedNodes.length}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={busy !== null || attachedNodes.length === 0}
                        onClick={() => void handleDeployAll()}
                        className={`${btnPrimaryCls} !h-8 !px-3.5`}
                      >
                        {busy === 'deploy' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {busy === 'deploy'
                            ? t('deployProfile.deploying')
                            : t('profiles.deployAll', { count: attachedNodes.length })}
                        </span>
                      </button>
                    </div>

                    {attachedNodes.length === 0 ? (
                      <div className="rounded-xl border border-white/[0.05] bg-[#0f1218] px-4 py-8 text-center text-xs text-[#6f7688]">
                        {t('deployProfile.empty')}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {attachedNodes.map((n) => {
                          const flag = regionFlag(n.region);
                          const res = deployResults?.find((r) => r.node_name === n.name);
                          const errDetail =
                            res && !res.outcome.ok
                              ? (res.outcome.result?.error ?? res.outcome.error)
                              : null;
                          const bpsIn =
                            (n.last_metrics?.raddy?.stream?.bytes_in_per_sec ?? 0) +
                            (n.last_metrics?.rates?.http_rx_bps ?? 0);
                          const bpsOut =
                            (n.last_metrics?.raddy?.stream?.bytes_out_per_sec ?? 0) +
                            (n.last_metrics?.rates?.http_tx_bps ?? 0);

                          return (
                            <div key={n.id} className="space-y-1.5">
                              <button
                                type="button"
                                onClick={() => onOpenNode(n.id)}
                                className={`group flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                                  res
                                    ? res.outcome.ok
                                      ? 'border-emerald-400/20 bg-emerald-500/[0.06]'
                                      : 'border-rose-400/25 bg-rose-500/[0.06]'
                                    : 'border-white/[0.05] bg-[#0f1218] hover:border-white/[0.12] hover:bg-white/[0.03]'
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <StatusDot status={n.status} />
                                  {flag && <span className="text-sm leading-none">{flag}</span>}
                                  <div className="min-w-0">
                                    <div className="truncate font-medium text-[#f3f4f6]">
                                      {n.name}
                                    </div>
                                    <div className="truncate text-[11px] text-[#697084] tabular-nums">
                                      {n.host}:{n.agent_port}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-3">
                                  {n.status === 'online' && !res && (
                                    <span className="hidden text-[11px] text-[#7e8599] tabular-nums sm:inline">
                                      <span className="text-emerald-400/80">↓</span>
                                      {formatSpeed(bpsIn)}{' '}
                                      <span className="text-indigo-400/80">↑</span>
                                      {formatSpeed(bpsOut)}
                                    </span>
                                  )}

                                  {busy === 'deploy' && !res ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
                                  ) : res ? (
                                    res.outcome.ok ? (
                                      <span className="inline-flex items-center gap-1 text-emerald-300">
                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                        <span>{t('status.applied')}</span>
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 text-rose-300">
                                        <XCircle className="h-3.5 w-3.5" />
                                        <span>{t('status.failed')}</span>
                                      </span>
                                    )
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 text-[#5c6378] transition-transform group-hover:translate-x-0.5 group-hover:text-white" />
                                  )}
                                </div>
                              </button>

                              {errDetail && (
                                <div className="rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-3 py-1.5 text-[11px] text-rose-200/90 break-words">
                                  {errDetail}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {attachedNodes.length > 0 && (
                    <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] px-4 py-3 text-[11px] leading-relaxed text-[#7e8599]">
                      {t('deployProfile.validateNotePre')}{' '}
                      <span className="text-[#d1d5db]">raddy validate</span>{' '}
                      {t('deployProfile.validateNotePost')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Create Profile Drawer */}
      <Drawer
        open={createDrawerOpen}
        onClose={() => setCreateDrawerOpen(false)}
        size="sm"
        title={t('profiles.newProfile')}
        subtitle={newFormat === 'json' ? 'raddy.json' : 'Raddyfile'}
        headerLeading={<ProfileIcon format={newFormat} size="md" />}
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
        <form
          id="create-profile-form"
          onSubmit={handleCreate}
          className="animate-page-enter space-y-5 text-xs"
        >
          <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('profiles.fieldNameReq')}
              </label>
              <input
                placeholder="hello-world"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                autoFocus
                spellCheck={false}
                className={inputCls}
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
    </div>
  );
}

function StudioTabSwitcher({
  value,
  onChange,
  varsCount,
  nodesCount,
}: {
  value: StudioTab;
  onChange: (next: StudioTab) => void;
  varsCount: number;
  nodesCount: number;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<StudioTab>(value);

  const tabs: Array<{ id: StudioTab; label: string; count?: number }> = [
    { id: 'code', label: t('profiles.tabCode') },
    { id: 'vars', label: t('profiles.tabVars'), count: varsCount },
    { id: 'nodes', label: t('profiles.tabNodes'), count: nodesCount },
  ];

  return (
    <div
      ref={containerRef}
      className="relative inline-flex h-8 items-center gap-0.5 rounded-xl border border-white/[0.06] bg-[#10131a] p-0.5"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-[9px] bg-white/[0.11] opacity-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] will-change-transform"
      />
      {tabs.map((tab) => {
        const active = value === tab.id;
        return (
          <button
            key={tab.id}
            ref={registerItem(tab.id)}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`relative z-10 inline-flex h-full items-center gap-1.5 rounded-[9px] px-3 text-xs font-medium transition-colors duration-200 ${
              active ? 'text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && tab.count > 0 && (
              <span className="text-[10.5px] opacity-65 tabular-nums">{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function ProfileListSidebar({
  templates,
  nodes,
  activeProfileId,
  isDirty,
  onSelect,
  onReorder,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  activeProfileId: string | null;
  isDirty: boolean;
  onSelect: (id: string) => void;
  onReorder: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);

  const canReorder = query.trim().length === 0 && templates.length > 1;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((tpl) => tpl.name.toLowerCase().includes(q));
  }, [templates, query]);

  const { displayItems, draggingId, dragOffsetY, registerRow, getRowHandlers, getHandleProps } =
    useSortableList({
      items: filtered,
      enabled: canReorder,
      scrollRef,
      onCommit: onReorder,
    });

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
  }, [filtered.length, updateFades]);

  return (
    <aside className="flex max-h-[280px] w-full shrink-0 flex-col md:sticky md:top-5 md:h-[calc(100vh-176px)] md:max-h-none md:min-h-[480px] md:w-[244px]">
      {templates.length > 5 && (
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t('profiles.filterPlaceholder', { count: templates.length })}
          variant="subtle"
          className="mb-2.5 shrink-0"
        />
      )}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={updateFades}
          className="relative h-full space-y-1 overflow-y-auto overscroll-contain pr-1 pb-4"
        >
          {displayItems.map((tpl, index) => {
            const active = tpl.id === activeProfileId;
            const isDragging = draggingId === tpl.id;
            const count = nodes.filter((n) => n.template_id === tpl.id).length;
            const handlers = getRowHandlers(tpl.id, index, () => onSelect(tpl.id));
            return (
              <button
                key={tpl.id}
                ref={registerRow(tpl.id)}
                type="button"
                {...handlers}
                style={
                  isDragging
                    ? { transform: `translateY(${dragOffsetY}px)` }
                    : undefined
                }
                className={`group flex h-10 w-full select-none items-center gap-2.5 rounded-xl border px-2.5 text-left ${
                  isDragging
                    ? 'relative z-20 cursor-grabbing border-indigo-400/50 bg-[#1c202b] text-white shadow-[0_10px_28px_rgba(0,0,0,0.5)]'
                    : active
                      ? 'border-indigo-400/35 bg-[#171a21] text-white shadow-sm transition-colors'
                      : 'border-transparent bg-transparent text-[#a8afbf] transition-colors hover:bg-white/[0.035] hover:text-white'
                }`}
              >
                <ProfileIcon format={tpl.format} size="sm" />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                  {tpl.name}
                </span>
                {active && isDirty && (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                )}
                {count > 0 && (
                  <span className="shrink-0 rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-300 tabular-nums">
                    {count}
                  </span>
                )}
                {canReorder && (
                  <span
                    {...getHandleProps(tpl.id)}
                    aria-hidden="true"
                    className="-mr-1 inline-flex h-7 w-6 shrink-0 touch-none items-center justify-center rounded-md"
                  >
                    <GripVertical
                      className={`h-3.5 w-3.5 transition-opacity ${
                        isDragging
                          ? 'text-indigo-300 opacity-100'
                          : 'text-[#52586a] opacity-65 md:opacity-0 md:group-hover:opacity-80'
                      }`}
                    />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Smooth dynamic edge fades */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 top-0 h-7 bg-gradient-to-b from-[#111318] via-[#111318]/75 to-transparent transition-opacity duration-200 ${
            fadeTop ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#111318] via-[#111318]/80 to-transparent transition-opacity duration-200 ${
            fadeBottom ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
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
  const options: Array<{
    id: 'caddyfile' | 'json';
    label: string;
    activeCls: string;
    checkCls: string;
  }> = [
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
            className={`flex h-[46px] items-center justify-between gap-2 rounded-xl border px-3 text-left transition-all duration-150 ${
              active
                ? opt.activeCls
                : 'border-white/[0.06] bg-[#0e1118] text-[#98a0b4] hover:border-white/[0.12] hover:bg-[#10141d] hover:text-white'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <ProfileIcon format={opt.id} size="sm" />
              <span className="truncate text-xs font-medium">{opt.label}</span>
            </span>
            {active && <Check className={`h-3.5 w-3.5 shrink-0 ${opt.checkCls}`} />}
          </button>
        );
      })}
    </div>
  );
}
