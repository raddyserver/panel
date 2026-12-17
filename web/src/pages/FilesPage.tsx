import { useEffect, useMemo, useRef, useState } from 'react';
import { CloudUpload, Copy, FolderOpen, Loader2, Lock, Plus, Save, Trash2 } from 'lucide-react';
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
  formatRelativeTime,
  inputCls,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n, type TranslationKey } from '../i18n';

const KIND_KEYS: Record<ManagedFileRow['kind'], TranslationKey> = {
  cidr_list: 'files.kind.cidr_list',
  waf_rules: 'files.kind.waf_rules',
  tls_cert: 'files.kind.tls_cert',
  tls_key: 'files.kind.tls_key',
  snippet: 'files.kind.snippet',
};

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
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedFileRow | null>(null);
  const [name, setName] = useState('');
  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<ManagedFileRow['kind']>('cidr_list');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  const filtered = useMemo(() => {
    if (kindFilter === 'all') return files;
    return files.filter((f) => f.kind === kindFilter);
  }, [files, kindFilter]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setRelPath('');
    setKind('cidr_list');
    setContent('');
    setIsSecret(false);
    setDrawerOpen(true);
  };

  const handleLocalFile = async (file: File) => {
    const text = await file.text();
    const lower = file.name.toLowerCase();
    let inferredKind: ManagedFileRow['kind'] = 'snippet';
    let inferredSecret = false;
    if (lower.endsWith('.cidr') || lower.includes('ip') || lower.endsWith('.txt')) {
      inferredKind = 'cidr_list';
    } else if (lower.endsWith('.key')) {
      inferredKind = 'tls_key';
      inferredSecret = true;
    } else if (lower.endsWith('.pem') || lower.endsWith('.crt')) {
      inferredKind = 'tls_cert';
    } else if (lower.includes('waf') || lower.endsWith('.conf')) {
      inferredKind = 'waf_rules';
    }
    setEditing(null);
    setName(file.name);
    setRelPath(file.name);
    setKind(inferredKind);
    setIsSecret(inferredSecret);
    setContent(text);
    setDrawerOpen(true);
  };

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
        rel_path: relPath.trim(),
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

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title={t('files.title')}
        actions={
          <button type="button" onClick={openCreate} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            {t('files.addFile')}
          </button>
        }
      />

      {/* Calm Drag & Drop / File Picker Strip */}
      <div
        onClick={() => fileInputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) void handleLocalFile(f);
        }}
        className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-dashed border-white/[0.1] bg-[#151821]/70 px-5 py-4 text-xs transition-all hover:border-indigo-400/40 hover:bg-[#171b26]"
      >
        <div className="flex items-center gap-3 text-[#98a0b4]">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-300">
            <CloudUpload className="h-4 w-4" />
          </span>
          <div>
            <div className="font-medium text-[#eceef2]">{t('files.dropTitle')}</div>
            <div className="mt-0.5 text-[11px] text-[#6f7688]">{t('files.dropSub')}</div>
          </div>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleLocalFile(f);
            e.target.value = '';
          }}
        />
      </div>

      {files.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'cidr_list', 'waf_rules', 'tls_cert', 'tls_key', 'snippet'] as const).map(
            (k) => {
              const count = k === 'all' ? files.length : files.filter((f) => f.kind === k).length;
              if (k !== 'all' && count === 0) return null;
              const active = kindFilter === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter(k)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors ${
                    active
                      ? 'border-indigo-400/35 bg-indigo-500/15 font-medium text-white'
                      : 'border-white/[0.06] bg-[#171a21] text-[#8b93a7] hover:text-white'
                  }`}
                >
                  <span>{k === 'all' ? t('common.all') : t(KIND_KEYS[k])}</span>
                  <span className="text-[11px] opacity-70 tabular-nums">{count}</span>
                </button>
              );
            },
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title={t('files.emptyTitle')}
          description={t('files.emptyDesc')}
          action={
            <button type="button" onClick={openCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              {t('files.addFile')}
            </button>
          }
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
              {filtered.map((f) => (
                <tr
                  key={f.id}
                  onClick={() => openEdit(f)}
                  className="cursor-pointer transition-colors hover:bg-white/[0.025]"
                >
                  <td className="px-4 py-3.5">
                    <div className="flex items-center gap-2.5">
                      {f.is_secret ? (
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                      ) : (
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-300/80" />
                      )}
                      <div>
                        <div className="font-medium text-[#f3f4f6]">{f.name}</div>
                        <div className="mt-0.5 text-[11px] text-[#697084]">
                          {KIND_KEYS[f.kind] ? t(KIND_KEYS[f.kind]) : f.kind}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3.5 text-[#98a0b4]">managed/{f.rel_path}</td>
                  <td className="px-4 py-3.5 text-right text-[#c8cdd8]">
                    {f.is_secret ? t('files.hidden') : formatBytes(new Blob([f.content]).size)}
                  </td>
                  <td className="px-4 py-3.5 text-right text-[#7e8599]">
                    {f.is_secret ? '0600' : '0644'}
                  </td>
                  <td className="px-4 py-3.5 text-right text-[#7e8599]">
                    {formatRelativeTime(f.updated_at, locale)}
                  </td>
                  <td className="px-4 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-1">
                      <IconBtn
                        size="sm"
                        title={t('files.copyPath')}
                        onClick={() => {
                          void navigator.clipboard.writeText(`managed/${f.rel_path}`);
                          notify('ok', t('profiles.copiedPath', { path: `managed/${f.rel_path}` }));
                        }}
                        icon={<Copy className="h-3.5 w-3.5" />}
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
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        widthClass="max-w-[540px]"
        title={editing ? editing.name : t('files.newFileTitle')}
        subtitle={editing ? `managed/${editing.rel_path}` : t('files.newFileSub')}
        footer={
          <>
            <button type="button" onClick={() => setDrawerOpen(false)} className={btnGhostCls}>
              {t('common.cancel')}
            </button>
            <div className="flex items-center gap-2">
              {editing && (
                <IconBtn
                  size="sm"
                  danger
                  title={t('files.deleteFile')}
                  onClick={() => requestDelete(editing)}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                />
              )}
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
            </div>
          </>
        }
      >
        <form id="file-drawer-form" onSubmit={save} className="space-y-4">
          <div className="flex items-center justify-between rounded-2xl border border-white/[0.06] bg-[#12151c] px-4 py-3">
            <div>
              <div className="text-xs font-medium text-[#eceef2]">{t('files.secretTitle')}</div>
              <div className="text-[11px] text-[#6f7688]">{t('files.secretDesc')}</div>
            </div>
            <ToggleSwitch checked={isSecret} onChange={setIsSecret} />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#838a9c]">
              {t('profiles.fieldNameReq')}
            </label>
            <input
              placeholder="ru-mobile.cidr"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-[11px] text-[#838a9c]">
                {t('files.relPathLabel')}
              </label>
              <input
                placeholder="cidrs/ru-mobile.cidr"
                value={relPath}
                onChange={(e) => setRelPath(e.target.value)}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">
                {t('files.typeLabel')}
              </label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ManagedFileRow['kind'])}
                className={inputCls}
              >
                <option value="cidr_list">{t('files.kind.cidr_list')}</option>
                <option value="waf_rules">{t('files.kind.waf_rules')}</option>
                <option value="tls_cert">{t('files.kind.tls_cert')}</option>
                <option value="tls_key">{t('files.kind.tls_key')}</option>
                <option value="snippet">{t('files.kind.snippet')}</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#838a9c]">
              {t('files.contentLabel')} {editing?.is_secret && t('files.secretReplaceHint')}
            </label>
            <div className="overflow-hidden rounded-xl border border-white/[0.06]">
              <CodeEditor
                value={content}
                onChange={setContent}
                format={relPath.endsWith('.json') ? 'json' : 'caddyfile'}
                height="280px"
              />
            </div>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
