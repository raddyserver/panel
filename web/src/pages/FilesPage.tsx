import { useMemo, useState } from 'react';
import { Copy, FolderKey, Lock, Plus, Save, Trash2 } from 'lucide-react';
import { api, type ManagedFileRow } from '../api';
import {
  Drawer,
  EmptyState,
  IconSquareBtn,
  OverlayHeader,
  PageHeader,
  ToggleSwitch,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  inputCls,
} from '../components/ui';

const KIND_LABELS: Record<ManagedFileRow['kind'], string> = {
  cidr_list: 'CIDR List',
  waf_rules: 'WAF Rules',
  tls_cert: 'TLS Cert',
  tls_key: 'TLS Key',
  snippet: 'Snippet',
};

export function FilesPage({
  files,
  onRefresh,
  notify,
}: {
  files: ManagedFileRow[];
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedFileRow | null>(null);
  const [name, setName] = useState('');
  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<ManagedFileRow['kind']>('cidr_list');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [busy, setBusy] = useState(false);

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

  const openEdit = (f: ManagedFileRow) => {
    setEditing(f);
    setName(f.name);
    setRelPath(f.rel_path);
    setKind(f.kind);
    setContent(f.is_secret ? '' : f.content);
    setIsSecret(f.is_secret);
    setDrawerOpen(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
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
        notify('ok', `File "${payload.name}" updated`);
      } else {
        await api.createFile(payload);
        notify('ok', `File "${payload.name}" created`);
      }
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (f: ManagedFileRow) => {
    if (!confirm(`Delete file "${f.name}"?`)) return;
    await api.deleteFile(f.id);
    setDrawerOpen(false);
    await onRefresh();
    notify('ok', `File "${f.name}" deleted`);
  };

  return (
    <div className="space-y-3.5">
      <PageHeader
        icon={<FolderKey className="h-4 w-4" />}
        tone="teal"
        title="Files"
        description="Synced into managed/<path> next to Raddyfile"
        actions={
          <IconSquareBtn
            tone="teal"
            title="Add Managed File"
            onClick={openCreate}
            icon={<Plus className="h-4 w-4" />}
          />
        }
      />

      {/* Category filter pills (like Hosts filter bar on Screenshot 4!) */}
      {files.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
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
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'border-teal-500/35 bg-teal-500/12 text-teal-300'
                      : 'border-white/[0.07] bg-[#181c23] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span>{k === 'all' ? 'All' : KIND_LABELS[k]}</span>
                  <span className="rounded bg-white/[0.07] px-1.5 py-0.2 font-mono text-[10px]">
                    {count}
                  </span>
                </button>
              );
            },
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={<FolderKey className="h-5 w-5" />}
          title="No managed files"
          description="Store CIDR lists, WAF rule files, TLS certificates, or snippets and sync them cleanly to nodes."
          action={
            <button onClick={openCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              Add File
            </button>
          }
        />
      ) : (
        <div className="space-y-2">
          {filtered.map((f) => (
            <div
              key={f.id}
              onClick={() => openEdit(f)}
              className="group flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-[#181c23] px-4 py-3 transition hover:border-teal-500/35 hover:bg-[#1b2028]"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#12151b] text-teal-400">
                  {f.is_secret ? <Lock className="h-3.5 w-3.5 text-amber-400" /> : <FolderKey className="h-3.5 w-3.5" />}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-zinc-100 group-hover:text-teal-300">
                      {f.name}
                    </span>
                    <span className="font-mono text-xs text-zinc-400">managed/{f.rel_path}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-zinc-500">
                    <span>{KIND_LABELS[f.kind] ?? f.kind}</span>
                    <span>·</span>
                    <span>{f.sha256.slice(0, 10)}</span>
                    <span>·</span>
                    <span>{formatRelativeTime(f.updated_at)}</span>
                  </div>
                </div>
              </div>
              <span className="rounded border border-white/[0.08] bg-[#12151b] px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                {f.is_secret ? '0600' : '0644'}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Exact Screenshot 4 Slide-Over Drawer for Create / Edit File */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        header={
          <OverlayHeader
            icon={<FolderKey className="h-4 w-4" />}
            tone="teal"
            title={editing ? editing.name : 'New Managed File'}
            subtitle={editing ? editing.id : 'Synced to managed/<path> on deploy'}
          />
        }
        footer={
          <>
            <button type="submit" form="file-drawer-form" disabled={busy} className={btnGhostCls}>
              <Save className="h-3.5 w-3.5 text-teal-400" />
              {busy ? 'Saving...' : 'Save'}
            </button>
            {editing && (
              <div className="flex items-center gap-1.5">
                <IconSquareBtn
                  size="sm"
                  tone="sky"
                  title="Copy managed path"
                  onClick={() => {
                    void navigator.clipboard.writeText(`managed/${editing.rel_path}`);
                    notify('ok', `Copied managed/${editing.rel_path}`);
                  }}
                  icon={<Copy className="h-3.5 w-3.5" />}
                />
                <IconSquareBtn
                  size="sm"
                  tone="rose"
                  title="Delete file"
                  onClick={() => void handleDelete(editing)}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                />
              </div>
            )}
          </>
        }
      >
        <form id="file-drawer-form" onSubmit={save} className="space-y-4">
          {/* Toggle Card (matching Screenshot 4 "Host visibility" switch block!) */}
          <div className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-[#1a1e26] px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-teal-500/25 bg-teal-500/12 text-teal-400">
                <Lock className="h-4 w-4" />
              </span>
              <div>
                <div className="text-xs font-semibold text-zinc-100">Secret file (mode 0600)</div>
                <div className="text-[11px] text-teal-400">
                  {isSecret ? 'Masked in UI & restricted permissions' : 'Standard readable file'}
                </div>
              </div>
            </div>
            <ToggleSwitch checked={isSecret} onChange={setIsSecret} />
          </div>

          <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Name <span className="text-rose-400">*</span>
              </label>
              <input
                placeholder="Mobile CIDRs"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className={inputCls}
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2">
                <label className="mb-1 block text-xs text-zinc-400">
                  Relative Path <span className="text-rose-400">*</span>
                </label>
                <input
                  placeholder="cidrs/mobile.txt"
                  value={relPath}
                  onChange={(e) => setRelPath(e.target.value)}
                  required
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Type</label>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as ManagedFileRow['kind'])}
                  className={inputCls}
                >
                  <option value="cidr_list">CIDR</option>
                  <option value="waf_rules">WAF</option>
                  <option value="tls_cert">Cert</option>
                  <option value="tls_key">Key</option>
                  <option value="snippet">Snippet</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Content {editing?.is_secret && '(enter new value to replace)'}
              </label>
              <textarea
                rows={12}
                placeholder="Paste file contents..."
                value={content}
                onChange={(e) => setContent(e.target.value)}
                required
                spellCheck={false}
                className={`${inputCls} font-mono text-xs leading-relaxed`}
              />
            </div>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
