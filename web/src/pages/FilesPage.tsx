import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  FileBadge2,
  FileText,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  Save,
  Search,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes, type ManagedFileRow } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import {
  Drawer,
  EmptyState,
  IconBtn,
  PageHeader,
  ToggleSwitch,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  useLiquidPill,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n, type TranslationKey } from '../i18n';

type FileKind = ManagedFileRow['kind'];
type KindFilter = 'all' | FileKind;

const KIND_ORDER: FileKind[] = ['cidr_list', 'waf_rules', 'tls_cert', 'tls_key', 'snippet'];

const KIND_KEYS: Record<FileKind, TranslationKey> = {
  cidr_list: 'files.kind.cidr_list',
  waf_rules: 'files.kind.waf_rules',
  tls_cert: 'files.kind.tls_cert',
  tls_key: 'files.kind.tls_key',
  snippet: 'files.kind.snippet',
};

const fieldCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none';

export function FilesPage({
  files,
  externalOpenFileId,
  onClearExternalFile,
  onRefresh,
  onConfirm,
  notify,
}: {
  files: ManagedFileRow[];
  externalOpenFileId: string | null;
  onClearExternalFile: () => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [draggingOver, setDraggingOver] = useState(false);
  const dragDepthRef = useRef(0);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedFileRow | null>(null);
  const [name, setName] = useState('');
  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<FileKind>('cidr_list');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedDrawerPath, setCopiedDrawerPath] = useState(false);

  const pageFileInputRef = useRef<HTMLInputElement | null>(null);
  const drawerFileInputRef = useRef<HTMLInputElement | null>(null);

  const openEdit = (f: ManagedFileRow) => {
    setEditing(f);
    setName(f.name);
    setRelPath(f.rel_path);
    setKind(f.kind);
    setContent(f.is_secret ? '' : f.content);
    setIsSecret(f.is_secret);
    setDrawerOpen(true);
  };

  useEffect(() => {
    if (externalOpenFileId) {
      const target = files.find((f) => f.id === externalOpenFileId);
      if (target) openEdit(target);
      onClearExternalFile();
    }
  }, [externalOpenFileId, files, onClearExternalFile]);

  const availableKinds = useMemo<KindFilter[]>(() => {
    const present = KIND_ORDER.filter((k) => files.some((f) => f.kind === k));
    return ['all', ...present];
  }, [files]);

  // Reset kind filter if the active category becomes empty after deletion
  useEffect(() => {
    if (kindFilter !== 'all' && !availableKinds.includes(kindFilter)) {
      setKindFilter('all');
    }
  }, [availableKinds, kindFilter]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter((f) => {
      if (kindFilter !== 'all' && f.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.rel_path.toLowerCase().includes(q) ||
        t(KIND_KEYS[f.kind]).toLowerCase().includes(q)
      );
    });
  }, [files, kindFilter, query, t]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setRelPath('');
    setKind('cidr_list');
    setContent('');
    setIsSecret(false);
    setDrawerOpen(true);
  };

  const inferFromFile = (fileName: string): { kind: FileKind; relPath: string; secret: boolean } => {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.cidr') || lower.includes('ip') || lower.endsWith('.txt')) {
      return { kind: 'cidr_list', relPath: `cidrs/${fileName}`, secret: false };
    }
    if (lower.endsWith('.key')) {
      return { kind: 'tls_key', relPath: `tls/${fileName}`, secret: true };
    }
    if (lower.endsWith('.pem') || lower.endsWith('.crt')) {
      return { kind: 'tls_cert', relPath: `tls/${fileName}`, secret: false };
    }
    if (lower.includes('waf') || lower.endsWith('.conf')) {
      return { kind: 'waf_rules', relPath: `waf/${fileName}`, secret: false };
    }
    return { kind: 'snippet', relPath: fileName, secret: false };
  };

  const MAX_FILE_BYTES = 2 * 1024 * 1024;

  const handleLocalFile = async (file: File, keepEditing = false) => {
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
    const inferred = inferFromFile(file.name);
    if (!keepEditing) {
      setEditing(null);
      setName(file.name);
      setRelPath(inferred.relPath);
      setKind(inferred.kind);
      setIsSecret(inferred.secret);
    } else {
      if (!name.trim()) setName(file.name);
      if (!relPath.trim()) setRelPath(inferred.relPath);
    }
    setContent(text);
    setDrawerOpen(true);
  };

  const isDirty = useMemo(() => {
    if (!editing) {
      return Boolean(name.trim() || relPath.trim() || content.trim());
    }
    if (name.trim() !== editing.name) return true;
    if (relPath.trim() !== editing.rel_path) return true;
    if (kind !== editing.kind) return true;
    if (isSecret !== editing.is_secret) return true;
    if (editing.is_secret) return content.length > 0;
    return content !== editing.content;
  }, [editing, name, relPath, kind, isSecret, content]);

  const contentBytes = useMemo(() => new Blob([content]).size, [content]);
  const contentLines = useMemo(() => (content ? content.split('\n').length : 0), [content]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) {
      notify('err', t('files.emptyContentErr'));
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        rel_path: relPath.trim().replace(/^\/+/, ''),
        kind,
        content,
        is_secret: isSecret,
      };
      if (editing) {
        await api.updateFile(editing.id, payload);
        notify('ok', t('files.updatedToast', { name: payload.name }));
      } else {
        await api.createFile(payload);
        notify('ok', t('files.createdToast', { name: payload.name }));
      }
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const requestCloseDrawer = () => {
    if (isDirty) {
      onConfirm({
        title: t('files.discardTitle'),
        description: t('files.discardDesc', { name: name.trim() || editing?.name || t('files.newFileTitle') }),
        confirmLabel: t('editNode.discardBtn'),
        danger: true,
        onConfirm: () => setDrawerOpen(false),
      });
      return;
    }
    setDrawerOpen(false);
  };

  const requestDelete = (f: ManagedFileRow) => {
    onConfirm({
      title: t('files.deleteTitle', { name: f.name }),
      description: t('files.deleteDesc', { path: f.rel_path }),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteFile(f.id);
        setDrawerOpen(false);
        await onRefresh();
        notify('ok', t('files.deletedToast', { name: f.name }));
      },
    });
  };

  const handleCopyPath = (id: string, rel: string) => {
    const full = `managed/${rel}`;
    if (!copyText(full)) return;
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
  };

  return (
    <div
      className="animate-page-enter relative space-y-5"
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
      <input
        ref={pageFileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleLocalFile(f, false);
          e.target.value = '';
        }}
      />

      {/* Full-page drag-over Mist Glass overlay (when files already exist) */}
      {draggingOver && files.length > 0 && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#090b10]/70 p-6 backdrop-blur-sm">
          <div className="animate-toast-enter flex flex-col items-center gap-3 rounded-3xl border border-dashed border-indigo-400/55 bg-[#161a24]/95 px-10 py-8 text-center shadow-2xl shadow-black/70">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-400/30 bg-indigo-500/15 text-indigo-300">
              <CloudUpload className="h-6 w-6" />
            </span>
            <div>
              <div className="text-sm font-medium text-white">{t('files.dropOverlayTitle')}</div>
              <div className="mt-1 text-xs text-[#7e8599]">{t('files.dropOverlaySub')}</div>
            </div>
          </div>
        </div>
      )}

      <PageHeader
        title={t('files.title')}
        actions={
          <>
            <button
              type="button"
              onClick={() => pageFileInputRef.current?.click()}
              className={btnGhostCls}
            >
              <Upload className="h-3.5 w-3.5" />
              {t('files.upload')}
            </button>
            <button type="button" onClick={openCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              {t('files.addFile')}
            </button>
          </>
        }
      />

      {files.length === 0 ? (
        /* Single unified Mist Glass Empty + Dropzone Card */
        <div
          onClick={() => pageFileInputRef.current?.click()}
          className={`group flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-16 text-center transition-all duration-200 ${
            draggingOver
              ? 'border-indigo-400/60 bg-indigo-500/[0.08]'
              : 'border-white/[0.1] bg-[#151821]/75 hover:border-indigo-400/35 hover:bg-[#171b25]'
          }`}
        >
          <span
            className={`flex h-12 w-12 items-center justify-center rounded-2xl border transition-all duration-200 ${
              draggingOver
                ? 'scale-105 border-indigo-400/40 bg-indigo-500/20 text-indigo-200'
                : 'border-indigo-400/20 bg-indigo-500/12 text-indigo-300 group-hover:border-indigo-400/35 group-hover:bg-indigo-500/18'
            }`}
          >
            <CloudUpload className="h-5 w-5" />
          </span>
          <h3 className="mt-4 text-sm font-medium text-[#f3f4f6]">{t('files.dropTitle')}</h3>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-[#7e8599]">
            {t('files.dropSub')}
          </p>
          <div
            className="mt-5 flex flex-wrap items-center justify-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => pageFileInputRef.current?.click()}
              className={btnGhostCls}
            >
              <Upload className="h-3.5 w-3.5" />
              {t('files.upload')}
            </button>
            <button type="button" onClick={openCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              {t('files.addFile')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Search + A2 Liquid Stretch Category Filter Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[200px] max-w-xs flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#697084]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('files.searchPlaceholder')}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                className="w-full rounded-xl border border-white/[0.07] bg-[#171a21] py-2 pl-9 pr-8 text-xs text-[#eceef2] placeholder:text-[#697084] transition-colors focus:border-indigo-400/45 focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#697084] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {availableKinds.length > 2 && (
              <KindFilterBar
                kinds={availableKinds}
                files={files}
                value={kindFilter}
                onChange={setKindFilter}
              />
            )}
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              title={t('files.notFoundTitle')}
              description={t('files.notFoundDesc')}
            />
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-white/[0.06] bg-[#171a21]">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-white/[0.06] text-[10.5px] uppercase tracking-wider text-[#6f768a]">
                    <th className="px-4 py-3 font-medium">{t('files.colFile')}</th>
                    <th className="px-4 py-3 font-medium">{t('files.colPath')}</th>
                    <th className="px-4 py-3 text-right font-medium">{t('files.colSize')}</th>
                    <th className="px-4 py-3 text-right font-medium">{t('files.colMode')}</th>
                    <th className="px-4 py-3 text-right font-medium">{t('files.colUpdated')}</th>
                    <th className="px-4 py-3 text-right font-medium" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-xs tabular-nums">
                  {filtered.map((f) => {
                    const isCopied = copiedId === f.id;
                    return (
                      <tr
                        key={f.id}
                        tabIndex={0}
                        onClick={() => openEdit(f)}
                        onKeyDown={(e) => {
                          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            openEdit(f);
                          }
                        }}
                        className="group cursor-pointer transition-colors hover:bg-white/[0.025] focus:outline-none focus-visible:bg-indigo-500/[0.08]"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <FileKindIcon kind={f.kind} secret={f.is_secret} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium text-[#f3f4f6]">
                                <span className="truncate">{f.name}</span>
                                {f.is_secret && (
                                  <Lock className="h-3 w-3 shrink-0 text-amber-300/90" />
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#697084]">
                                {KIND_KEYS[f.kind] ? t(KIND_KEYS[f.kind]) : f.kind}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            title={t('files.copyPath')}
                            onClick={() => handleCopyPath(f.id, f.rel_path)}
                            className="group/path inline-flex items-center gap-1.5 rounded-lg px-2 py-1 -ml-2 text-[#98a0b4] transition-colors hover:bg-white/[0.05] hover:text-white"
                          >
                            <span>managed/{f.rel_path}</span>
                            {isCopied ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3 text-[#5c6378] opacity-0 transition-opacity group-hover/path:opacity-100" />
                            )}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right text-[#c8cdd8]">
                          {f.is_secret ? (
                            <span className="text-[#697084]">{t('files.hidden')}</span>
                          ) : (
                            formatBytes(new Blob([f.content]).size)
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span
                            className={`inline-block rounded-md px-1.5 py-0.5 text-[11px] ${
                              f.is_secret
                                ? 'bg-amber-500/12 text-amber-300'
                                : 'bg-white/[0.04] text-[#7e8599]'
                            }`}
                          >
                            {f.is_secret ? '0600' : '0644'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-[#7e8599]">
                          {formatRelativeTime(f.updated_at, locale)}
                        </td>
                        <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <IconBtn
                              size="sm"
                              title={t('files.copyPath')}
                              onClick={() => handleCopyPath(f.id, f.rel_path)}
                              icon={
                                isCopied ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )
                              }
                            />
                            <IconBtn
                              size="sm"
                              danger
                              title={t('files.deleteFile')}
                              onClick={() => requestDelete(f)}
                              icon={<Trash2 className="h-3.5 w-3.5" />}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* Mist Glass File Create / Edit Drawer */}
      <Drawer
        open={drawerOpen}
        onClose={requestCloseDrawer}
        widthClass="max-w-[560px]"
        headerLeading={<FileKindIcon kind={kind} secret={isSecret} size="md" />}
        title={editing ? editing.name : t('files.newFileTitle')}
        headerExtra={
          <span
            aria-hidden={!isDirty}
            data-visible={isDirty ? 'true' : 'false'}
            className="dirty-pill inline-flex items-center whitespace-nowrap rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200"
          >
            {t('profiles.unsaved')}
          </span>
        }
        subtitleNode={
          relPath.trim() ? (
            <button
              type="button"
              onClick={() => {
                if (!copyText(`managed/${relPath.trim()}`)) return;
                setCopiedDrawerPath(true);
                setTimeout(() => setCopiedDrawerPath(false), 1500);
              }}
              title={t('files.copyPath')}
              className="group inline-flex items-center gap-1.5 text-xs text-[#7e8599] transition-colors hover:text-white"
            >
              <span>managed/{relPath.trim()}</span>
              {copiedDrawerPath ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-75" />
              )}
            </button>
          ) : (
            <span className="text-xs text-[#7e8599]">{t('files.newFileSub')}</span>
          )
        }
        headerActions={
          editing && (
            <IconBtn
              size="sm"
              danger
              title={t('files.deleteFile')}
              onClick={() => requestDelete(editing)}
              icon={<Trash2 className="h-4 w-4" />}
            />
          )
        }
        footer={
          <>
            <button type="button" onClick={requestCloseDrawer} className={btnGhostCls}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="file-drawer-form"
              disabled={busy}
              className={btnPrimaryCls}
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {t('common.save')}
            </button>
          </>
        }
      >
        <form id="file-drawer-form" onSubmit={save} className="animate-page-enter space-y-5 text-xs">
          <input
            ref={drawerFileInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLocalFile(f, true);
              e.target.value = '';
            }}
          />

          {/* 1. Metadata Card */}
          <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('profiles.fieldNameReq')}
                </label>
                <input
                  placeholder="ru-mobile.cidr"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  spellCheck={false}
                  className={fieldCls}
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('files.relPathLabel')}
                </label>
                <div className="flex items-center overflow-hidden rounded-xl border border-white/[0.07] bg-[#0f1218] transition-all duration-150 hover:border-white/[0.12] focus-within:border-indigo-400/55 focus-within:ring-2 focus-within:ring-indigo-500/15">
                  <span className="shrink-0 select-none border-r border-white/[0.05] bg-white/[0.02] px-2.5 py-2 text-[11px] text-[#697084]">
                    managed/
                  </span>
                  <input
                    placeholder="cidrs/ru-mobile.cidr"
                    value={relPath}
                    onChange={(e) => setRelPath(e.target.value)}
                    required
                    spellCheck={false}
                    className="w-full min-w-0 bg-transparent px-2.5 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('files.typeLabel')}
              </label>
              <FileKindPicker
                value={kind}
                onChange={(next) => {
                  setKind(next);
                  if (next === 'tls_key') setIsSecret(true);
                }}
              />
            </div>

            <div
              className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                isSecret
                  ? 'border-amber-400/25 bg-amber-500/[0.06]'
                  : 'border-white/[0.05] bg-[#0e1118]'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Lock
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isSecret ? 'text-amber-300' : 'text-[#697084]'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#eceef2]">{t('files.secretTitle')}</div>
                  <div className="truncate text-[11px] text-[#6f7688]">{t('files.secretDesc')}</div>
                </div>
              </div>
              <ToggleSwitch checked={isSecret} onChange={setIsSecret} />
            </div>
          </div>

          {/* 2. Content Card */}
          <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#11141c]">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-xs font-medium text-[#eceef2]">
                  {t('files.contentLabel')}
                </span>
                {editing?.is_secret ? (
                  <span className="truncate text-[11px] text-amber-300/80">
                    {t('files.secretReplaceHint')}
                  </span>
                ) : (
                  content.length > 0 && (
                    <span className="text-[11px] text-[#697084] tabular-nums">
                      {formatBytes(contentBytes)} · {t('files.linesCount', { count: contentLines })}
                    </span>
                  )
                )}
              </div>
              <button
                type="button"
                onClick={() => drawerFileInputRef.current?.click()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-[#c8cdd8] transition-colors hover:bg-white/[0.09] hover:text-white"
              >
                <Upload className="h-3 w-3" />
                {t('files.loadFromDisk')}
              </button>
            </div>
            <CodeEditor
              value={content}
              onChange={setContent}
              format={relPath.endsWith('.json') ? 'json' : 'caddyfile'}
              height="300px"
            />
          </div>
        </form>
      </Drawer>
    </div>
  );
}

function FileKindIcon({
  kind,
  secret = false,
  size = 'sm',
}: {
  kind: FileKind;
  secret?: boolean;
  size?: 'sm' | 'md';
}) {
  const box = size === 'md' ? 'h-8 w-8 rounded-xl' : 'h-7 w-7 rounded-lg';
  const ic = size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5';

  if (kind === 'tls_key' || (secret && kind === 'snippet')) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-amber-400/20 bg-amber-500/12 text-amber-300 ${box}`}
      >
        <KeyRound className={ic} />
      </span>
    );
  }
  if (kind === 'tls_cert') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-emerald-400/20 bg-emerald-500/12 text-emerald-300 ${box}`}
      >
        <FileBadge2 className={ic} />
      </span>
    );
  }
  if (kind === 'waf_rules') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-violet-400/20 bg-violet-500/12 text-violet-300 ${box}`}
      >
        <Shield className={ic} />
      </span>
    );
  }
  if (kind === 'snippet') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-sky-400/20 bg-sky-500/12 text-sky-300 ${box}`}
      >
        <FileText className={ic} />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center border border-indigo-400/20 bg-indigo-500/14 text-indigo-300 ${box}`}
    >
      <Globe className={ic} />
    </span>
  );
}

function FileKindPicker({
  value,
  onChange,
}: {
  value: FileKind;
  onChange: (next: FileKind) => void;
}) {
  const { t } = useI18n();
  const activeStyles: Record<FileKind, string> = {
    cidr_list: 'border-indigo-400/45 bg-indigo-500/[0.12] text-white',
    waf_rules: 'border-violet-400/45 bg-violet-500/[0.12] text-white',
    tls_cert: 'border-emerald-400/45 bg-emerald-500/[0.11] text-white',
    tls_key: 'border-amber-400/45 bg-amber-500/[0.11] text-white',
    snippet: 'border-sky-400/45 bg-sky-500/[0.11] text-white',
  };

  return (
    <div className="flex flex-wrap gap-1.5">
      {KIND_ORDER.map((k) => {
        const active = value === k;
        return (
          <button
            key={k}
            type="button"
            onClick={() => onChange(k)}
            className={`inline-flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-all duration-150 ${
              active
                ? activeStyles[k]
                : 'border-white/[0.06] bg-[#0e1118] text-[#8b93a7] hover:border-white/[0.12] hover:text-white'
            }`}
          >
            <FileKindIcon kind={k} />
            <span>{t(KIND_KEYS[k])}</span>
          </button>
        );
      })}
    </div>
  );
}

function KindFilterBar({
  kinds,
  files,
  value,
  onChange,
}: {
  kinds: KindFilter[];
  files: ManagedFileRow[];
  value: KindFilter;
  onChange: (next: KindFilter) => void;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<KindFilter>(value);

  return (
    <div
      ref={containerRef}
      className="relative inline-flex flex-wrap items-center gap-0.5 rounded-xl border border-white/[0.06] bg-[#171a21] p-1"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-lg bg-white/[0.09] opacity-0 will-change-transform"
      />
      {kinds.map((k) => {
        const count = k === 'all' ? files.length : files.filter((f) => f.kind === k).length;
        const active = value === k;
        return (
          <button
            key={k}
            ref={registerItem(k)}
            type="button"
            onClick={() => onChange(k)}
            className={`relative z-10 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors duration-200 ${
              active ? 'font-medium text-white' : 'text-[#7e8599] hover:text-[#d1d5db]'
            }`}
          >
            <span>{k === 'all' ? t('common.all') : t(KIND_KEYS[k])}</span>
            <span className="text-[10.5px] opacity-65 tabular-nums">{count}</span>
          </button>
        );
      })}
    </div>
  );
}
