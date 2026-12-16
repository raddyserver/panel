import { useState } from 'react';
import { FileCode2, Pencil, Plus, Server, Trash2 } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../api';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  EmptyState,
  Modal,
  OverlayHeader,
  PageHeader,
  btnGhostCls,
  btnPrimaryCls,
  btnSoftCls,
  formatRelativeTime,
  inputCls,
} from '../components/ui';

const STARTER_BODY = `{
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
  onOpenEditor,
  onRefresh,
  notify,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  onOpenEditor: (id: string) => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [activeNodesProfile, setActiveNodesProfile] = useState<TemplateRow | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [format, setFormat] = useState<'caddyfile' | 'json'>('caddyfile');
  const [busy, setBusy] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await api.createTemplate({
        name: name.trim(),
        description: desc.trim(),
        format,
        body: format === 'caddyfile' ? STARTER_BODY : '{\n  "sites": []\n}\n',
        default_vars:
          format === 'caddyfile'
            ? { domain: 'example.com', upstream: 'h2c+unix//run/xray/xhttp.sock' }
            : {},
      });
      setCreateOpen(false);
      setName('');
      setDesc('');
      await onRefresh();
      notify('ok', `Profile "${created.name}" created`);
      onOpenEditor(created.id);
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        icon={<FileCode2 className="h-4 w-4" />}
        title="Config Profiles"
        description={`${templates.length} reusable Raddy configuration template(s)`}
        actions={
          <button onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            Create Profile
          </button>
        }
      />

      {templates.length === 0 ? (
        <EmptyState
          icon={<FileCode2 className="h-5 w-5" />}
          title="No config profiles"
          description="Create a reusable Raddyfile or JSON profile and assign it to your nodes."
          action={
            <button onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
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
                onClick={() => onOpenEditor(t.id)}
                className="group flex cursor-pointer flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#121824] p-4 transition hover:border-sky-500/35 hover:bg-[#151c2a]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-slate-100 group-hover:text-sky-300">
                        {t.name}
                      </h3>
                      {t.description ? (
                        <p className="mt-1 line-clamp-2 text-xs text-slate-400">{t.description}</p>
                      ) : (
                        <p className="mt-1 font-mono text-[11px] text-slate-600">
                          {t.id.slice(0, 8)}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 rounded-md bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                      {t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'}
                    </span>
                  </div>

                  <div className="mt-4 flex items-center gap-2.5 text-[11px]">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveNodesProfile(t);
                      }}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                        attachedCount > 0
                          ? 'bg-emerald-500/12 text-emerald-300 ring-1 ring-inset ring-emerald-500/25 hover:bg-emerald-500/20'
                          : 'bg-white/[0.04] text-slate-400 hover:bg-white/[0.08]'
                      }`}
                    >
                      <Server className="h-3 w-3" />
                      {attachedCount} {attachedCount === 1 ? 'node' : 'nodes'}
                    </button>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-400">{varCount} vars</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-500">{formatRelativeTime(t.updated_at)}</span>
                  </div>
                </div>

                <div
                  className="mt-4 flex items-center gap-2 border-t border-white/[0.05] pt-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onOpenEditor(t.id)}
                    className={`${btnGhostCls} flex-1 py-1.5 text-[11px]`}
                  >
                    <Pencil className="h-3 w-3" />
                    Edit Config
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveNodesProfile(t)}
                    className={`${btnSoftCls} flex-1 py-1.5 text-[11px]`}
                  >
                    <Server className="h-3 w-3" />
                    Active Nodes
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!confirm(`Delete config profile "${t.name}"?`)) return;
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

      {/* Compact Create Profile Modal -> redirects straight into full-page Editor (like Remnawave) */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="sm"
        header={
          <OverlayHeader
            icon={<FileCode2 className="h-4 w-4" />}
            tone="sky"
            title="Create Config Profile"
            subtitle="Choose a name and format, then edit full configuration"
          />
        }
        footer={
          <>
            <button type="button" onClick={() => setCreateOpen(false)} className={btnGhostCls}>
              Cancel
            </button>
            <button
              type="submit"
              form="create-profile-form"
              disabled={busy}
              className={btnPrimaryCls}
            >
              {busy ? 'Creating...' : 'Create & Open Editor'}
            </button>
          </>
        }
      >
        <form id="create-profile-form" onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Profile Name <span className="text-rose-400">*</span>
            </label>
            <input
              placeholder="edge-xhttp-de"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Description</label>
            <input
              placeholder="Optional description"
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
        </form>
      </Modal>

      {/* Active Nodes & Rolling Deploy Modal */}
      <ActiveNodesModal
        profile={activeNodesProfile}
        nodes={nodes}
        onClose={() => setActiveNodesProfile(null)}
        onDeployed={onRefresh}
        notify={notify}
      />
    </div>
  );
}
