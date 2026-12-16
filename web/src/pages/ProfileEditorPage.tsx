import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Copy,
  FileCode2,
  FolderKey,
  Plus,
  Save,
  Server,
  X,
} from 'lucide-react';
import { api, type ManagedFileRow, type NodeRow, type TemplateRow } from '../api';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  Drawer,
  OverlayHeader,
  PageHeader,
  btnGhostCls,
  btnPrimaryCls,
  btnSoftCls,
  inputCls,
} from '../components/ui';

export function ProfileEditorPage({
  profile,
  nodes,
  files,
  onBack,
  onRefresh,
  notify,
}: {
  profile: TemplateRow;
  nodes: NodeRow[];
  files: ManagedFileRow[];
  onBack: () => void;
  onRefresh: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [name, setName] = useState(profile.name);
  const [desc, setDesc] = useState(profile.description);
  const [format, setFormat] = useState<'caddyfile' | 'json'>(profile.format);
  const [body, setBody] = useState(profile.body);
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>(() =>
    Object.entries(profile.default_vars ?? {}).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    })),
  );
  const [busy, setBusy] = useState(false);
  const [filesDrawerOpen, setFilesDrawerOpen] = useState(false);
  const [activeNodesOpen, setActiveNodesOpen] = useState(false);

  useEffect(() => {
    setName(profile.name);
    setDesc(profile.description);
    setFormat(profile.format);
    setBody(profile.body);
    setVarsList(
      Object.entries(profile.default_vars ?? {}).map(([key, value]) => ({
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })),
    );
  }, [profile]);

  const attachedCount = nodes.filter((n) => n.template_id === profile.id).length;

  const handleSave = async () => {
    setBusy(true);
    try {
      const default_vars: Record<string, string> = {};
      for (const row of varsList) {
        if (row.key.trim()) default_vars[row.key.trim()] = row.value;
      }
      await api.updateTemplate(profile.id, {
        name: name.trim(),
        description: desc.trim(),
        format,
        body,
        default_vars,
      });
      await onRefresh();
      notify('ok', `Profile "${name.trim()}" saved`);
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Full-page Editor Header (like ConfigProfileByUuidPageComponent in Remnawave) */}
      <PageHeader
        icon={<FileCode2 className="h-4 w-4" />}
        title={name || profile.name}
        description={profile.id}
        actions={
          <>
            <button
              type="button"
              onClick={() => setFilesDrawerOpen(true)}
              className={btnGhostCls}
              title="Browse Managed Files"
            >
              <FolderKey className="h-3.5 w-3.5 text-sky-400" />
              Files ({files.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveNodesOpen(true)}
              className={btnSoftCls}
            >
              <Server className="h-3.5 w-3.5" />
              Active Nodes ({attachedCount})
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleSave}
              className={btnPrimaryCls}
            >
              <Save className="h-3.5 w-3.5" />
              {busy ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              onClick={onBack}
              className={`${btnGhostCls} px-2.5`}
              title="Back to Config Profiles"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
          </>
        }
      />

      {/* Main Editor + Side Metadata & Default Variables */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Code Editor */}
        <div className="flex flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121824] lg:col-span-8">
          <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-4 py-2.5 text-xs">
            <span className="font-medium text-slate-300">
              {format === 'caddyfile' ? 'Raddyfile' : 'raddy.json'}
            </span>
            <span className="text-[11px] text-slate-500">
              Panel vars: <code className="text-sky-300">{'{{var}}'}</code> · Raddy placeholders:{' '}
              <code className="text-slate-300">{'{client_ip}'}</code>
            </span>
          </div>
          <textarea
            rows={24}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            spellCheck={false}
            className="w-full flex-1 resize-y bg-[#0a0e16] p-4 font-mono text-xs leading-relaxed text-slate-200 focus:outline-none"
          />
        </div>

        {/* Right Sidebar: Profile Settings + Default Variables */}
        <div className="space-y-4 lg:col-span-4">
          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#121824] p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Profile Settings
            </h2>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Description</label>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="Optional note"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Format</label>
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

          <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#121824] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Default Variables
              </h2>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:text-sky-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
            {varsList.length === 0 ? (
              <p className="text-xs text-slate-500">No default variables defined.</p>
            ) : (
              <div className="space-y-2">
                {varsList.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <input
                      placeholder="key"
                      value={row.key}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} w-2/5 px-2.5 py-1.5 font-mono text-xs`}
                    />
                    <input
                      placeholder="default"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} flex-1 px-2.5 py-1.5 font-mono text-xs`}
                    />
                    <button
                      type="button"
                      onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-white/[0.06] hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Slide-over Managed Files Drawer (like Snippets Drawer in Remnawave) */}
      <Drawer
        open={filesDrawerOpen}
        onClose={() => setFilesDrawerOpen(false)}
        header={
          <OverlayHeader
            icon={<FolderKey className="h-4 w-4" />}
            tone="sky"
            title="Managed Files"
            subtitle="Copy relative paths to reference in this profile"
          />
        }
      >
        {files.length === 0 ? (
          <p className="text-xs text-slate-500">
            No managed files yet. Create them in Configuration → Managed Files.
          </p>
        ) : (
          <div className="space-y-2.5">
            {files.map((f) => {
              const fullPath = `managed/${f.rel_path}`;
              return (
                <div
                  key={f.id}
                  className="rounded-xl border border-white/[0.07] bg-[#0c1018] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-100">{f.name}</span>
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-slate-400">
                      {f.kind}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-black/30 px-2.5 py-1.5">
                    <code className="truncate text-[11px] text-sky-300">{fullPath}</code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(fullPath);
                        notify('ok', `Copied ${fullPath}`);
                      }}
                      className="shrink-0 text-slate-400 hover:text-slate-100"
                      title="Copy path"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Drawer>

      {/* Active Nodes & Rolling Deploy Modal */}
      <ActiveNodesModal
        profile={activeNodesOpen ? profile : null}
        nodes={nodes}
        onClose={() => setActiveNodesOpen(false)}
        onDeployed={onRefresh}
        notify={notify}
      />
    </div>
  );
}
