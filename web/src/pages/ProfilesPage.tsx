import { useState } from 'react';
import { FileCode2, Pencil, Plus, Server, Sparkles, Trash2 } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../api';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  EmptyState,
  IconSquareBtn,
  Modal,
  OverlayHeader,
  PageHeader,
  btnGhostCls,
  btnPrimaryCls,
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
    <div className="space-y-3.5">
      <PageHeader
        icon={<Sparkles className="h-4 w-4" />}
        tone="teal"
        title="Config Profiles"
        description={`${templates.length} profile(s)`}
        actions={
          <IconSquareBtn
            tone="teal"
            title="Create Config Profile"
            onClick={() => setCreateOpen(true)}
            icon={<Plus className="h-4 w-4" />}
          />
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
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {templates.map((t) => {
            const attachedCount = nodes.filter((n) => n.template_id === t.id).length;
            const varCount = Object.keys(t.default_vars ?? {}).length;
            return (
              <div
                key={t.id}
                onClick={() => onOpenEditor(t.id)}
                className="group flex cursor-pointer flex-col justify-between rounded-xl border border-white/[0.07] bg-[#181c23] p-4 transition hover:border-teal-500/35 hover:bg-[#1b2028]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-teal-500/25 bg-teal-500/12 text-teal-400">
                        <FileCode2 className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-zinc-100 group-hover:text-teal-300">
                          {t.name}
                        </h3>
                        <p className="truncate font-mono text-[10px] text-zinc-500">{t.id}</p>
                      </div>
                    </div>
                    <span className="shrink-0 rounded border border-white/[0.08] bg-[#12151b] px-2 py-0.5 font-mono text-[10px] uppercase text-zinc-400">
                      {t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'}
                    </span>
                  </div>

                  {t.description && (
                    <p className="mt-2.5 line-clamp-2 text-xs text-zinc-400">{t.description}</p>
                  )}

                  <div className="mt-3.5 flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveNodesProfile(t);
                      }}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition ${
                        attachedCount > 0
                          ? 'border-teal-500/25 bg-teal-500/10 text-teal-300 hover:bg-teal-500/20'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.07]'
                      }`}
                    >
                      <Server className="h-3 w-3" />
                      {attachedCount}
                    </button>
                    <span className="rounded-md border border-white/[0.07] bg-white/[0.03] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                      {varCount} vars
                    </span>
                    <span className="ml-auto text-zinc-500">
                      {formatRelativeTime(t.updated_at)}
                    </span>
                  </div>
                </div>

                <div
                  className="mt-3.5 flex items-center justify-end gap-1.5 border-t border-white/[0.06] pt-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <IconSquareBtn
                    size="sm"
                    tone="gray"
                    title="Edit Config"
                    onClick={() => onOpenEditor(t.id)}
                    icon={<Pencil className="h-3.5 w-3.5" />}
                  />
                  <IconSquareBtn
                    size="sm"
                    tone="teal"
                    title="Active Nodes & Deploy"
                    onClick={() => setActiveNodesProfile(t)}
                    icon={<Server className="h-3.5 w-3.5" />}
                  />
                  <IconSquareBtn
                    size="sm"
                    tone="rose"
                    title="Delete Profile"
                    onClick={async () => {
                      if (!confirm(`Delete config profile "${t.name}"?`)) return;
                      await api.deleteTemplate(t.id);
                      await onRefresh();
                      notify('ok', `Profile "${t.name}" deleted`);
                    }}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="sm"
        header={
          <OverlayHeader
            icon={<FileCode2 className="h-4 w-4" />}
            tone="teal"
            title="Create Config Profile"
            subtitle="Configure basic metadata and open full editor"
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
              {busy ? 'Creating...' : 'Create & Open'}
            </button>
          </>
        }
      >
        <form id="create-profile-form" onSubmit={handleCreate} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              Profile Name <span className="text-rose-400">*</span>
            </label>
            <input
              placeholder="DE-EDGE-1"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Description</label>
            <input
              placeholder="Optional note"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Format</label>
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
