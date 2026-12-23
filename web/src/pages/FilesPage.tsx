import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileText,
  GripVertical,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes, type ManagedFileRow } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import { useSortableList } from '../components/useSortableList';
import {
  DirtyBadge,
  EmptyState,
  IconBtn,
  PageHeader,
  SearchInput,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n } from '../i18n';
import { inferManagedFileKind } from '../templateFormat';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const FILE_KINDS: ReadonlyArray<ManagedFileRow['kind']> = [
  'snippet',
  'cidr_list',
  'waf_rules',
  'tls_cert',
  'tls_key',
];

export function FilesPage({
  files,
  externalOpenFileId,
  onClearExternalFile,
  onReorderFiles,
  onRefresh,
  onConfirm,
  notify,
}: {
  files: ManagedFileRow[];
  externalOpenFileId: string | null;
  onClearExternalFile: () => void;
  onReorderFiles: (ids: string[]) => Promise<void>;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<ManagedFileRow['kind']>('snippet');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);

  const kindTouchedRef = useRef(false);
  const dragDepthRef = useRef(0);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const activeFile = useMemo(() => {
    if (creating) return null;
    if (selectedId) {
      const found = files.find((f) => f.id === selectedId);
      if (found) return found;
    }
    return files[0] ?? null;
  }, [creating, selectedId, files]);

  // Hydrate editor whenever activeFile changes
  useEffect(() => {
    if (creating) return;
    if (!activeFile) {
      setRelPath('');
      setKind('snippet');
      setContent('');
      setIsSecret(false);
      kindTouchedRef.current = false;
      return;
    }
    setRelPath(activeFile.rel_path);
    setKind(activeFile.kind);
    setContent(activeFile.is_secret ? '' : activeFile.content);
    setIsSecret(activeFile.is_secret);
    kindTouchedRef.current = true;
  }, [activeFile, creating]);

  // Support external navigation from Command Palette (⌘K)
  useEffect(() => {
    if (!externalOpenFileId) return;
    const target = files.find((f) => f.id === externalOpenFileId);
    if (target) {
      setCreating(false);
      setSelectedId(target.id);
    }
    onClearExternalFile();
  }, [externalOpenFileId, files, onClearExternalFile]);

  // Escape exits fullscreen
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const isDirty = useMemo(() => {
    if (creating) {
      return Boolean(relPath.trim() || content.length > 0);
    }
    if (!activeFile) return false;
    if (relPath.trim().replace(/^\/+/, '') !== activeFile.rel_path) return true;
    if (kind !== activeFile.kind) return true;
    if (isSecret !== activeFile.is_secret) return true;
    if (activeFile.is_secret) return content.length > 0;
    return content !== activeFile.content;
  }, [creating, activeFile, relPath, kind, isSecret, content]);

  const cleanRelPath = relPath.trim().replace(/^\/+/, '');
  const isSecretDowngradeWithoutContent =
    !creating && Boolean(activeFile?.is_secret) && !isSecret && content.trim().length === 0;
  const contentBytes = useMemo(() => new Blob([content]).size, [content]);
  const contentLines = useMemo(() => (content ? content.split('\n').length : 0), [content]);

  const guardDirty = (action: () => void) => {
    if (!isDirty) {
      action();
      return;
    }
    onConfirm({
      title: t('files.discardTitle'),
      description: t('files.discardDesc', {
        name: cleanRelPath || activeFile?.rel_path || t('files.newFileTitle'),
      }),
      confirmLabel: t('editNode.discardBtn'),
      danger: true,
      onConfirm: action,
    });
  };

  const startCreate = (prefill?: {
    relPath: string;
    kind?: ManagedFileRow['kind'];
    content: string;
    isSecret: boolean;
  }) => {
    const run = () => {
      setCreating(true);
      setSelectedId(null);
      setRelPath(prefill?.relPath ?? '');
      setKind(prefill?.kind ?? 'snippet');
      setContent(prefill?.content ?? '');
      setIsSecret(prefill?.isSecret ?? false);
      kindTouchedRef.current = Boolean(prefill?.kind);
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        pathInputRef.current?.focus();
      }, 20);
    };
    guardDirty(run);
  };

  const selectFile = (id: string) => {
    if (!creating && activeFile?.id === id) return;
    guardDirty(() => {
      setCreating(false);
      setSelectedId(id);
    });
  };

  const handleLocalFile = async (file: File, replaceCurrent: boolean) => {
    if (file.size > MAX_FILE_BYTES) {
      notify('err', t('files.fileTooLargeErr'));
      return;
    }
    const buf = await file.arrayBuffer();
    const sample = new Uint8Array(buf.slice(0, 8192));
    if (sample.includes(0)) {
      notify('err', t('files.binaryFileErr'));
      return;
    }
    const text = new TextDecoder('utf-8').decode(buf);
    const inferredKind = inferManagedFileKind(file.name, text);
    const looksSecret = inferredKind === 'tls_key';

    if (replaceCurrent && (activeFile || creating)) {
      if (!relPath.trim()) setRelPath(file.name);
      if (creating && !kindTouchedRef.current) setKind(inferredKind);
      setContent(text);
      return;
    }
    startCreate({
      relPath: file.name,
      kind: inferredKind,
      content: text,
      isSecret: looksSecret,
    });
  };

  const handleSave = useCallback(async () => {
    if (!cleanRelPath) {
      notify('err', t('files.pathRequiredErr'));
      pathInputRef.current?.focus();
      return;
    }
    if (isSecretDowngradeWithoutContent) {
      notify('err', t('files.secretDowngradeWarn'));
      return;
    }
    const isEditingExistingSecret = !creating && Boolean(activeFile?.is_secret);
    const hasNewContent = content.trim().length > 0;
    if (!hasNewContent && !isEditingExistingSecret) {
      notify('err', t('files.emptyContentErr'));
      return;
    }
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        name:
          creating
            ? cleanRelPath
            : activeFile && cleanRelPath === activeFile.rel_path
              ? activeFile.name
              : cleanRelPath,
        rel_path: cleanRelPath,
        kind,
        is_secret: isSecret,
      };
      if (creating || !activeFile || hasNewContent) {
        payload.content = content;
      }
      if (creating || !activeFile) {
        const created = await api.createFile(payload);
        setCreating(false);
        setSelectedId(created.id);
        notify('ok', t('files.createdToast', { name: created.rel_path }));
      } else {
        await api.updateFile(activeFile.id, payload);
        notify('ok', t('files.updatedToast', { name: cleanRelPath }));
      }
      await onRefresh();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [
    activeFile,
    cleanRelPath,
    content,
    creating,
    isSecret,
    isSecretDowngradeWithoutContent,
    kind,
    notify,
    onRefresh,
    t,
  ]);

  // ⌘S / Ctrl+S shortcut
  useEffect(() => {
    if (!activeFile && !creating) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!busy && isDirty) void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeFile, creating, busy, isDirty, handleSave]);

  const requestDelete = (f: ManagedFileRow) => {
    onConfirm({
      title: t('files.deleteTitle', { name: f.rel_path }),
      description: t('files.deleteDesc', { path: f.rel_path }),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteFile(f.id);
        if (selectedId === f.id) setSelectedId(null);
        await onRefresh();
        notify('ok', t('files.deletedToast', { name: f.rel_path }));
      },
    });
  };

  const handleCopyPath = () => {
    if (!cleanRelPath) return;
    if (!copyText(`managed/${cleanRelPath}`)) return;
    setCopiedPath(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedPath(false);
    }, 1400);
  };

  const editorFormat: 'caddyfile' | 'json' = cleanRelPath.toLowerCase().endsWith('.json')
    ? 'json'
    : 'caddyfile';

  const hasWorkspace = files.length > 0 || creating;

  return (
    <>
    <div
      className={
        fullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-[#111318] p-5'
          : 'animate-page-enter relative space-y-5'
      }
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDraggingOver(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDraggingOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDraggingOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void handleLocalFile(f, false);
      }}
    >
      {!fullscreen && (
        <PageHeader
          title={t('files.title')}
          actions={
            <>
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className={btnGhostCls}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t('files.upload')}</span>
              </button>
              <button type="button" onClick={() => startCreate()} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                <span>{t('files.addFile')}</span>
              </button>
            </>
          }
        />
      )}

      {!hasWorkspace ? (
        <EmptyState
          variant="dropzone"
          active={draggingOver}
          title={t('files.emptyTitle')}
          description={t('files.dropSub')}
          action={
            <>
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className={btnGhostCls}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{t('files.upload')}</span>
              </button>
              <button type="button" onClick={() => startCreate()} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                <span>{t('files.addFile')}</span>
              </button>
            </>
          }
        />
      ) : (
        <div
          className={`flex flex-col items-start gap-4 md:flex-row ${fullscreen ? 'min-h-0 flex-1 items-stretch' : ''}`}
        >
          {!fullscreen && (
            <FileListSidebar
              files={files}
              activeFileId={activeFile?.id ?? null}
              creating={creating}
              draftPath={cleanRelPath}
              isDirty={isDirty}
              onSelect={selectFile}
              onReorder={(ids) => void onReorderFiles(ids)}
            />
          )}

          {/* Unified Editor Surface */}
          <div
            className={`flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-[#171a21] transition-colors ${
              draggingOver ? 'border-indigo-400/50' : 'border-white/[0.06]'
            } ${
              fullscreen
                ? 'min-h-0 h-full w-full'
                : 'h-[560px] w-full md:h-[calc(100vh-176px)] md:min-h-[480px]'
            }`}
          >
            {/* Clean Single Header (matches Profiles studio header height & padding) */}
            <div className="flex min-h-[56px] flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-2.5">
              {/* Inline editable managed/<path> */}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className="flex h-8 min-w-0 max-w-md flex-1 items-center rounded-xl border border-white/[0.06] bg-[#11141b] px-3 transition-colors focus-within:border-indigo-400/45">
                  <span className="shrink-0 select-none text-xs text-[#697084]">managed/</span>
                  <input
                    ref={pathInputRef}
                    value={relPath}
                    onChange={(e) => {
                      const nextPath = e.target.value;
                      setRelPath(nextPath);
                      if (creating && !kindTouchedRef.current) {
                        const detected = inferManagedFileKind(nextPath, content);
                        setKind(detected);
                        if (detected === 'tls_key') setIsSecret(true);
                      }
                    }}
                    placeholder="cloudflare-ips.txt"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="off"
                    autoComplete="off"
                    className="min-w-0 flex-1 bg-transparent text-xs font-medium text-[#f3f4f6] placeholder:text-[#52586a] focus:outline-none"
                  />
                </div>

                <DirtyBadge visible={isDirty} label={t('profiles.unsaved')} />
              </div>

              {/* Quiet Actions */}
              <div className="flex shrink-0 items-center gap-1.5">
                <select
                  aria-label={t('files.typeLabel')}
                  title={t('files.typeLabel')}
                  value={kind}
                  onChange={(e) => {
                    const nextKind = e.target.value as ManagedFileRow['kind'];
                    kindTouchedRef.current = true;
                    setKind(nextKind);
                    if (creating && nextKind === 'tls_key') setIsSecret(true);
                  }}
                  className="h-8 rounded-xl border border-white/[0.06] bg-[#11141b] px-2.5 text-xs font-medium text-[#d8dce6] transition-colors hover:border-white/[0.12] focus:border-indigo-400/45 focus:outline-none"
                >
                  {FILE_KINDS.map((k) => (
                    <option key={k} value={k} className="bg-[#161922] text-[#f3f4f6]">
                      {t(`files.kind.${k}`)}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setIsSecret((v) => !v)}
                  title={t('files.secretDesc')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium tabular-nums transition-colors ${
                    isSecret
                      ? 'border-amber-400/25 bg-amber-500/10 text-amber-300'
                      : 'border-white/[0.06] bg-white/[0.025] text-[#838a9c] hover:border-white/[0.12] hover:text-[#d8dce6]'
                  }`}
                >
                  <Lock className="h-3 w-3" />
                  <span>{isSecret ? '0600' : '0644'}</span>
                </button>

                <IconBtn
                  size="sm"
                  title={t('files.copyPath')}
                  disabled={!cleanRelPath}
                  onClick={handleCopyPath}
                  icon={
                    copiedPath ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )
                  }
                />

                {creating ? (
                  <IconBtn
                    size="sm"
                    title={t('common.cancel')}
                    onClick={() =>
                      guardDirty(() => {
                        setCreating(false);
                      })
                    }
                    icon={<X className="h-3.5 w-3.5" />}
                  />
                ) : (
                  activeFile && (
                    <IconBtn
                      size="sm"
                      danger
                      title={t('files.deleteFile')}
                      onClick={() => requestDelete(activeFile)}
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                    />
                  )
                )}

                <button
                  type="button"
                  disabled={busy || !isDirty || !cleanRelPath || isSecretDowngradeWithoutContent}
                  onClick={() => void handleSave()}
                  className={`${btnPrimaryCls} !h-8 !px-3.5`}
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  <span>{t('common.save')}</span>
                </button>
              </div>
            </div>

            {/* Quiet notice when viewing a masked secret file or attempting a 0600 -> 0644 downgrade */}
            {!creating && activeFile?.is_secret && !isSecret && !content.trim() ? (
              <div className="flex items-center justify-between gap-3 border-b border-rose-400/25 bg-rose-500/[0.08] px-5 py-2 text-[11.5px] text-rose-200">
                <span className="flex items-center gap-2">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-rose-300" />
                  <span>{t('files.secretDowngradeWarn')}</span>
                </span>
              </div>
            ) : (
              !creating &&
              activeFile?.is_secret &&
              !content && (
                <div className="flex items-center justify-between gap-3 border-b border-amber-400/15 bg-amber-500/[0.06] px-5 py-2 text-[11.5px] text-amber-200/85">
                  <span className="flex items-center gap-2">
                    <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300/80" />
                    <span>{t('files.secretHiddenNotice')}</span>
                  </span>
                </div>
              )
            )}

            {/* Seamless Full-Height Code Editor */}
            <div className="min-h-0 flex-1 bg-[#11141b]">
              <CodeEditor
                value={content}
                onChange={(next) => {
                  setContent(next);
                  if (creating && !kindTouchedRef.current) {
                    const detected = inferManagedFileKind(relPath, next);
                    setKind(detected);
                    if (detected === 'tls_key') setIsSecret(true);
                  }
                }}
                format={editorFormat}
                height="100%"
              />
            </div>

            {/* Minimal Footer Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-[#14171f] px-5 py-2.5 text-[11.5px] text-[#7e8599] tabular-nums">
              <div className="flex items-center gap-2">
                {!creating && activeFile?.is_secret && !content ? (
                  <span>{t('files.hidden')} · 0600</span>
                ) : (
                  <span>
                    {formatBytes(contentBytes)} · {t('files.linesCount', { count: contentLines })}
                  </span>
                )}
                {activeFile && !creating && (
                  <>
                    <span className="text-[#3e4454]">·</span>
                    <span>{formatRelativeTime(activeFile.updated_at, locale)}</span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => replaceInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] text-[#838a9c] transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <Upload className="h-3 w-3" />
                  <span>{t('files.loadFromDisk')}</span>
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
          </div>
        </div>
      )}
    </div>

      <input
        ref={uploadInputRef}
        type="file"
        hidden
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleLocalFile(f, false);
          e.target.value = '';
        }}
      />
      <input
        ref={replaceInputRef}
        type="file"
        hidden
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleLocalFile(f, true);
          e.target.value = '';
        }}
      />
    </>
  );
}

function FileListSidebar({
  files,
  activeFileId,
  creating,
  draftPath,
  isDirty,
  onSelect,
  onReorder,
}: {
  files: ManagedFileRow[];
  activeFileId: string | null;
  creating: boolean;
  draftPath: string;
  isDirty: boolean;
  onSelect: (id: string) => void;
  onReorder: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);

  const canReorder = !creating && query.trim().length === 0 && files.length > 1;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) => f.rel_path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q),
    );
  }, [files, query]);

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
  }, [filtered.length, creating, updateFades]);

  return (
    <aside className="flex max-h-[280px] w-full shrink-0 flex-col md:sticky md:top-5 md:h-[calc(100vh-176px)] md:max-h-none md:min-h-[480px] md:w-[244px]">
      {files.length > 5 && (
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t('files.searchPlaceholder')}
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
          {creating && (
            <div className="flex h-10 w-full items-center gap-2.5 rounded-xl border border-indigo-400/35 bg-[#171a21] px-2.5 text-left text-white">
              <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                {draftPath || t('files.newFileTitle')}
              </span>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
            </div>
          )}

          {displayItems.map((f, index) => {
            const active = !creating && f.id === activeFileId;
            const isDragging = draggingId === f.id;
            const handlers = getRowHandlers(f.id, index, () => onSelect(f.id));
            return (
              <button
                key={f.id}
                ref={registerRow(f.id)}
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
                {f.is_secret ? (
                  <Lock
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-amber-300' : 'text-amber-300/70'
                    }`}
                  />
                ) : (
                  <FileText
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-[#c8cdd8]' : 'text-[#5c6378]'
                    }`}
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                  {f.rel_path}
                </span>
                {active && isDirty && (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                )}
                {canReorder && (
                  <span
                    {...getHandleProps(f.id)}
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

        {/* Dynamic scroll fades */}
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
