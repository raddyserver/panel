import { useState } from 'react';
import { ArrowRight, Loader2, Plus, Server, Trash2 } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../api';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  EmptyState,
  IconBtn,
  Modal,
  PageHeader,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  inputCls,
  type ConfirmOptions,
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
  onConfirm,
  notify,
}: {
  templates: TemplateRow[];
  nodes: NodeRow[];
  onOpenEditor: (id: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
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
    <div className="animate-page-enter space-y-4">
      <PageHeader
        title="Config Profiles"
        description={`${templates.length} profile(s) · Click a profile to open editor`}
        actions={
          <button onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
            <Plus className="h-3.5 w-3.5" />
            New Profile
          </button>
        }
      />

      {templates.length === 0 ? (
        <EmptyState
          title="No config profiles"
          description="Create a reusable Raddyfile or JSON profile and assign it to nodes."
          action={
            <button onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              New Profile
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
                className="group flex cursor-pointer flex-col justify-between rounded-lg border border-[#222630] bg-[#15181f] p-4 transition-colors duration-150 hover:border-[#343b49] hover:bg-[#191d26]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <h3 className="truncate text-sm font-medium text-zinc-100 group-hover:text-white">
                        {t.name}
                      </h3>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-600 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-zinc-300" />
                    </div>
                    <span className="shrink-0 rounded border border-[#262b36] bg-[#101217] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'}
                    </span>
                  </div>
                  {t.description && (
                    <p className="mt-1 line-clamp-2 text-xs text-zinc-500">{t.description}</p>
                  )}
                </div>

                <div
                  className="mt-4 flex items-center justify-between border-t border-[#20242d] pt-3 text-xs"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500">
                    <button
                      type="button"
                      onClick={() => setActiveNodesProfile(t)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 transition-colors hover:bg-[#222630] hover:text-white"
                      title="View attached nodes & deploy"
                    >
                      <Server className="h-3 w-3 text-zinc-500" />
                      {attachedCount} {attachedCount === 1 ? 'node' : 'nodes'}
                    </button>
                    <span>{varCount} vars</span>
                    <span>{formatRelativeTime(t.updated_at)}</span>
                  </div>
                  <IconBtn
                    size="sm"
                    danger
                    title="Delete profile"
                    onClick={() =>
                      onConfirm({
                        title: `Delete profile "${t.name}"?`,
                        description:
                          attachedCount > 0
                            ? `${attachedCount} node(s) currently use this profile and will be detached.`
                            : 'This config profile will be permanently removed.',
                        confirmLabel: 'Delete Profile',
                        danger: true,
                        onConfirm: async () => {
                          await api.deleteTemplate(t.id);
                          await onRefresh();
                          notify('ok', `Deleted "${t.name}"`);
                        },
                      })
                    }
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
        title="New Config Profile"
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
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? 'Creating...' : 'Create & Open'}
            </button>
          </>
        }
      >
        <form id="create-profile-form" onSubmit={handleCreate} className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Name *</label>
            <input
              placeholder="edge-default"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Description</label>
            <input
              placeholder="Optional note"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Format</label>
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as 'caddyfile' | 'json')}
              className={inputCls}
            >
              <option value="caddyfile">Raddyfile</option>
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
