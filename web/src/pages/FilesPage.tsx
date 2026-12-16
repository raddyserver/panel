import { useState } from 'react';
import { FolderKey, Lock, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { api, type ManagedFileRow } from '../api';
import {
  EmptyState,
  Modal,
  OverlayHeader,
  PageHeader,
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
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedFileRow | null>(null);
  const [name, setName] = useState('');
  const [relPath, setRelPath] = useState('');
  const [kind, setKind] = useState<ManagedFileRow['kind']>('cidr_list');
  const [content, setContent] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [busy, setBusy] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setRelPath('');
    setKind('cidr_list');
    setContent('');
    setIsSecret(false);
    setModalOpen(true);
  };

  const openEdit = (f: ManagedFileRow) => {
    setEditing(f);
    setName(f.name);
    setRelPath(f.rel_path);
    setKind(f.kind);
    setContent(f.is_secret ? '' : f.content);
    setIsSecret(f.is_secret);
    setModalOpen(true);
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
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        icon={<FolderKey className="h-4 w-4" />}
        title="Managed Files"
        description="Synced atomically into managed/<path> next to Raddyfile"
        actions={
          <button onClick={openCreate} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            Add File
          </button>
        }
      />

      {files.length === 0 ? (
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
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121824]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-white/[0.02] text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Path on Node</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 font-medium">Hash</th>
                <th className="px-4 py-3 font-medium">Updated</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {files.map((f) => (
                <tr key={f.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-medium text-slate-100">
                    <span className="inline-flex items-center gap-1.5">
                      {f.is_secret && <Lock className="h-3 w-3 text-amber-400" />}
                      {f.name}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-sky-300">managed/{f.rel_path}</td>
                  <td className="px-4 py-3">
                    <span className="rounded-md bg-white/[0.05] px-2 py-0.5 text-[11px] text-slate-300">
                      {KIND_LABELS[f.kind] ?? f.kind}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-400">{f.sha256.slice(0, 10)}</td>
                  <td className="px-4 py-3 text-slate-500">{formatRelativeTime(f.updated_at)}</td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        onClick={() => openEdit(f)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
                        title="Edit file"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={async () => {
                          if (!confirm(`Delete file "${f.name}"?`)) return;
                          await api.deleteFile(f.id);
                          await onRefresh();
                          notify('ok', `File "${f.name}" deleted`);
                        }}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-300"
                        title="Delete file"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        size="lg"
        header={
          <OverlayHeader
            icon={<FolderKey className="h-4 w-4" />}
            tone="sky"
            title={editing ? `Edit File · ${editing.name}` : 'Add Managed File'}
            subtitle="Files are atomically written to attached nodes on deploy"
          />
        }
        footer={
          <>
            <button type="button" onClick={() => setModalOpen(false)} className={btnGhostCls}>
              Cancel
            </button>
            <button type="submit" form="file-form" disabled={busy} className={btnPrimaryCls}>
              <Save className="h-3.5 w-3.5" />
              {busy ? 'Saving...' : editing ? 'Save Changes' : 'Save File'}
            </button>
          </>
        }
      >
        <form id="file-form" onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Name</label>
              <input
                placeholder="Mobile CIDRs"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Relative Path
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
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Type</label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ManagedFileRow['kind'])}
                className={inputCls}
              >
                <option value="cidr_list">CIDR list (remote_ip_file)</option>
                <option value="waf_rules">WAF rules (.conf)</option>
                <option value="tls_cert">TLS Certificate (PEM)</option>
                <option value="tls_key">TLS Private Key (PEM)</option>
                <option value="snippet">Caddyfile Snippet</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Content {editing?.is_secret && '(enter new secret content to replace)'}
            </label>
            <textarea
              rows={10}
              placeholder="Paste file contents..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
              required
              spellCheck={false}
              className={`${inputCls} font-mono text-xs leading-relaxed`}
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={isSecret}
              onChange={(e) => setIsSecret(e.target.checked)}
              className="rounded border-white/20 bg-[#0c1018] accent-sky-500"
            />
            Secret file (written with mode 0600 on nodes & masked in UI)
          </label>
        </form>
      </Modal>
    </div>
  );
}
