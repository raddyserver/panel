import { useState } from 'react';
import { FileCode2, Pencil, Plus, Save, Server, Trash2, Upload, X } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../api';
import {
  EmptyState,
  Modal,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  inputCls,
} from '../components/ui';

const DEFAULT_BODY = `{
    metrics_addr 127.0.0.1:9100
    tls_alpn_mode nginx
    h2_keepalive_interval off
    tcp_keepalive 300s 30s 4
}

https://{{domain}} {
    reverse_proxy {{upstream}}
}
`;

export function ProfilesPage({
  templates,
  nodes,
  onRefresh,
  notify,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<TemplateRow | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [format, setFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [body, setBody] = useState(DEFAULT_BODY);
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [busy, setBusy] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDesc('');
    setFormat('caddyfile');
    setBody(DEFAULT_BODY);
    setVarsList([{ key: 'upstream', value: 'h2c+unix//run/xray/xhttp.sock' }]);
    setModalOpen(true);
  };

  const openEdit = (t: TemplateRow) => {
    setEditing(t);
    setName(t.name);
    setDesc(t.description);
    setFormat(t.format);
    setBody(t.body);
    setVarsList(
      Object.entries(t.default_vars ?? {}).map(([key, value]) => ({
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })),
    );
    setModalOpen(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const default_vars: Record<string, string> = {};
      for (const row of varsList) {
        const k = row.key.trim();
        if (k) default_vars[k] = row.value;
      }
      const payload = {
        name: name.trim(),
        description: desc.trim(),
        format,
        body,
        default_vars,
      };
      if (editing) {
        await api.updateTemplate(editing.id, payload);
        notify('ok', `Profile "${payload.name}" updated`);
      } else {
        await api.createTemplate(payload);
        notify('ok', `Profile "${payload.name}" created`);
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
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-slate-400">
          Reusable Raddy configurations with <code className="text-sky-300">{'{{variable}}'}</code>{' '}
          placeholders.
        </p>
        <button onClick={openCreate} className={btnPrimaryCls}>
          <Plus className="h-3.5 w-3.5" />
          Create Profile
        </button>
      </div>

      {templates.length === 0 ? (
        <EmptyState
          icon={<FileCode2 className="h-5 w-5" />}
          title="No config profiles"
          description="Create a shared Raddyfile or JSON profile and attach it to one or more nodes."
          action={
            <button onClick={openCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              Create Profile
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => {
            const attachedCount = nodes.filter((n) => n.template_id === t.id).length;
            const varCount = Object.keys(t.default_vars ?? {}).length;
            return (
              <div
                key={t.id}
                className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#121824] p-4 transition hover:border-white/[0.12]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-slate-100">{t.name}</h3>
                      {t.description && (
                        <p className="mt-1 line-clamp-2 text-xs text-slate-400">{t.description}</p>
                      )}
                    </div>
                    <span className="shrink-0 rounded-md bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                      {t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'}
                    </span>
                  </div>

                  <div className="mt-4 flex items-center gap-3 text-[11px] text-slate-500">
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Server className="h-3 w-3 text-sky-400" />
                      {attachedCount} {attachedCount === 1 ? 'node' : 'nodes'}
                    </span>
                    <span>·</span>
                    <span>{varCount} vars</span>
                    <span>·</span>
                    <span>{formatRelativeTime(t.updated_at)}</span>
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-white/[0.05] pt-3">
                  <button
                    onClick={() => openEdit(t)}
                    className={`${btnGhostCls} flex-1 py-1.5 text-[11px]`}
                  >
                    <Pencil className="h-3 w-3" />
                    Edit
                  </button>
                  <button
                    disabled={attachedCount === 0}
                    onClick={async () => {
                      if (!confirm(`Deploy "${t.name}" to ${attachedCount} attached node(s)?`))
                        return;
                      try {
                        const res = await api.deployTemplate(t.id);
                        const failed = res.results.filter((r) => !r.outcome.ok).length;
                        notify(
                          failed === 0 ? 'ok' : 'err',
                          `Deployed to ${res.deployed} node(s)${failed ? `, ${failed} failed` : ''}`,
                        );
                        await onRefresh();
                      } catch (e) {
                        notify('err', (e as Error).message);
                      }
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-500/12 px-2.5 py-1.5 text-[11px] font-medium text-sky-300 ring-1 ring-inset ring-sky-500/25 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Upload className="h-3 w-3" />
                    Deploy All
                  </button>
                  <button
                    onClick={async () => {
                      if (!confirm(`Delete profile "${t.name}"?`)) return;
                      await api.deleteTemplate(t.id);
                      await onRefresh();
                      notify('ok', `Profile "${t.name}" deleted`);
                    }}
                    title="Delete profile"
                    className="rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-500/10 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Profile Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        size="lg"
        title={editing ? `Edit Profile · ${editing.name}` : 'Create Config Profile'}
        subtitle="Use {{var}} for panel variables. Single-brace placeholders like {client_ip} are passed directly to Raddy."
      >
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Name</label>
              <input
                placeholder="edge-xhttp"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Description</label>
              <input
                placeholder="Optional note"
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Format</label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'caddyfile' | 'json')}
                className={inputCls}
              >
                <option value="caddyfile">Raddyfile (Caddyfile)</option>
                <option value="json">raddy.json</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Configuration</label>
            <textarea
              rows={13}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
              spellCheck={false}
              className={`${inputCls} font-mono text-xs leading-relaxed`}
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300">Default Variables</label>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:text-sky-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Variable
              </button>
            </div>
            {varsList.length > 0 && (
              <div className="space-y-2">
                {varsList.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      placeholder="key"
                      value={row.key}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} max-w-[200px] font-mono text-xs`}
                    />
                    <input
                      placeholder="default value"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} font-mono text-xs`}
                    />
                    <button
                      type="button"
                      onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-2 text-slate-500 hover:bg-white/[0.06] hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-white/[0.06] pt-4">
            <button type="button" onClick={() => setModalOpen(false)} className={btnGhostCls}>
              Cancel
            </button>
            <button disabled={busy} className={btnPrimaryCls}>
              <Save className="h-3.5 w-3.5" />
              {busy ? 'Saving...' : editing ? 'Save Changes' : 'Create Profile'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
