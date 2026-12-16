import { useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, Lock, Plus, Save, Trash2 } from 'lucide-react';
import { api, type ManagedFileRow } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import {
  Drawer,
  EmptyState,
  IconBtn,
  PageHeader,
  ToggleSwitch,
  btnPrimaryCls,
  formatRelativeTime,
  inputCls,
  type ConfirmOptions,
} from '../components/ui';

const KIND_LABELS: Record<ManagedFileRow['kind'], string> = {
  cidr_list: 'CIDR',
  waf_rules: 'WAF',
  tls_cert: 'Cert',
  tls_key: 'Key',
  snippet: 'Snippet',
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
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedFileRow | null>(null);
  const [name, setName] = useState('');
  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<ManagedFileRow['kind']>('cidr_list');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [busy, setBusy] = useState(false);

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

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) {
      notify('err', 'File content cannot be empty');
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
        notify('ok', `Updated "${payload.name}"`);
      } else {
        await api.createFile(payload);
        notify('ok', `Created "${payload.name}"`);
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
      title: `Delete file "${f.name}"?`,
      description: `managed/${f.rel_path} will be removed from the panel and detached from nodes.`,
      confirmLabel: 'Delete File',
      danger: true,
      onConfirm: async () => {
        await api.deleteFile(f.id);
        setDrawerOpen(false);
        await onRefresh();
        notify('ok', `Deleted "${f.name}"`);
      },
    });
  };

  return (
    <div className="animate-page-enter space-y-4">
      <PageHeader
        title="Files"
        description="Synced into managed/<path> next to Raddyfile"
        actions={
          <button onClick={openCreate} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            Add File
          </button>
        }
      />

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
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? 'border-zinc-400 bg-[#1e222b] text-zinc-100'
                      : 'border-[#222630] bg-[#15181f] text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  <span>{k === 'all' ? 'All' : KIND_LABELS[k]}</span>
                  <span className="font-mono text-[10px] opacity-70">{count}</span>
                </button>
              );
            },
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title="No managed files"
          description="Store CIDR lists, WAF rule files, TLS certificates, or snippets and sync them to nodes."
          action={
            <button onClick={openCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              Add File
            </button>
          }
        />
      ) : (
        <div className="divide-y divide-[#1f232c] overflow-hidden rounded-lg border border-[#222630] bg-[#15181f]">
          {filtered.map((f) => (
            <div
              key={f.id}
              onClick={() => openEdit(f)}
              className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 text-xs transition-colors hover:bg-[#1a1e27]"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {f.is_secret && <Lock className="h-3 w-3 text-amber-400" />}
                  <span className="font-medium text-zinc-100">{f.name}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void navigator.clipboard.writeText(`managed/${f.rel_path}`);
                      notify('ok', `Copied managed/${f.rel_path}`);
                    }}
                    className="font-mono text-zinc-500 hover:text-zinc-200"
                    title="Click to copy path"
                  >
                    managed/{f.rel_path}
                  </button>
                </div>
                <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-zinc-500">
                  <span>{KIND_LABELS[f.kind] ?? f.kind}</span>
                  <span>·</span>
                  <span>{f.sha256.slice(0, 10)}</span>
                  <span>·</span>
                  <span>{formatRelativeTime(f.updated_at)}</span>
                </div>
              </div>
              <span className="font-mono text-[11px] text-zinc-500">
                {f.is_secret ? '0600' : '0644'}
              </span>
            </div>
          ))}
        </div>
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? editing.name : 'Add File'}
        subtitle={editing ? `managed/${editing.rel_path}` : 'Synced into managed/<path>'}
        footer={
          <>
            <button type="submit" form="file-drawer-form" disabled={busy} className={btnPrimaryCls}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {busy ? 'Saving...' : 'Save'}
            </button>
            {editing && (
              <div className="flex items-center gap-1.5">
                <IconBtn
                  size="sm"
                  title="Copy path"
                  onClick={() => {
                    void navigator.clipboard.writeText(`managed/${editing.rel_path}`);
                    notify('ok', `Copied managed/${editing.rel_path}`);
                  }}
                  icon={<Copy className="h-3.5 w-3.5" />}
                />
                <IconBtn
                  size="sm"
                  danger
                  title="Delete file"
                  onClick={() => requestDelete(editing)}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                />
              </div>
            )}
          </>
        }
      >
        <form id="file-drawer-form" onSubmit={save} className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border border-[#242832] bg-[#101217] px-3.5 py-2.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">Secret file (0600)</div>
              <div className="text-[11px] text-zinc-500">Restrict permissions and mask in UI</div>
            </div>
            <ToggleSwitch checked={isSecret} onChange={setIsSecret} />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Name *</label>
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
              <label className="mb-1 block text-[11px] text-zinc-400">Relative Path *</label>
              <input
                placeholder="cidrs/mobile.txt"
                value={relPath}
                onChange={(e) => setRelPath(e.target.value)}
                required
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Type</label>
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
            <label className="mb-1 block text-[11px] text-zinc-400">
              Content {editing?.is_secret && '(enter new value to replace)'}
            </label>
            <div className="overflow-hidden rounded-lg border border-[#262b36]">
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
