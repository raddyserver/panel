import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Code2,
  Copy,
  FileCode2,
  FolderKey,
  Link2,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  Server,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { api, type ManagedFileRow, type NodeRow, type TemplateRow } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  Drawer,
  IconSquareBtn,
  OverlayHeader,
  PageHeader,
  btnGhostCls,
  btnPrimaryCls,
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
  const [fullscreen, setFullscreen] = useState(false);
  const [filesDrawerOpen, setFilesDrawerOpen] = useState(false);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [activeNodesOpen, setActiveNodesOpen] = useState(false);
  const [statusLine, setStatusLine] = useState<{ kind: 'ok' | 'err'; text: string }>({
    kind: 'ok',
    text: `${new Date().toLocaleTimeString()} | Ready (${profile.format === 'json' ? 'raddy.json' : 'Raddyfile'}).`,
  });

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
    if (format === 'json') {
      try {
        JSON.parse(body);
      } catch (e) {
        const msg = `${new Date().toLocaleTimeString()} | Invalid JSON: ${(e as Error).message}`;
        setStatusLine({ kind: 'err', text: msg });
        notify('err', 'Invalid JSON syntax');
        return;
      }
    }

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
      setStatusLine({
        kind: 'ok',
        text: `${new Date().toLocaleTimeString()} | Config profile saved.`,
      });
      notify('ok', `Profile "${name.trim()}" saved`);
    } catch (e) {
      const errMsg = (e as Error).message;
      setStatusLine({
        kind: 'err',
        text: `${new Date().toLocaleTimeString()} | ${errMsg}`,
      });
      notify('err', errMsg);
    } finally {
      setBusy(false);
    }
  };

  const handleFormat = () => {
    if (format === 'json') {
      try {
        setBody(JSON.stringify(JSON.parse(body), null, 2) + '\n');
        setStatusLine({
          kind: 'ok',
          text: `${new Date().toLocaleTimeString()} | JSON formatted.`,
        });
      } catch (e) {
        setStatusLine({
          kind: 'err',
          text: `${new Date().toLocaleTimeString()} | Format failed: ${(e as Error).message}`,
        });
      }
    } else {
      // Clean trailing spaces and normalize indentation
      const cleaned =
        body
          .split('\n')
          .map((line) => line.replace(/[ \t]+$/, ''))
          .join('\n')
          .trimEnd() + '\n';
      setBody(cleaned);
      setStatusLine({
        kind: 'ok',
        text: `${new Date().toLocaleTimeString()} | Raddyfile whitespace cleaned.`,
      });
    }
  };

  const editorHeight = fullscreen ? 'calc(100vh - 210px)' : '560px';

  return (
    <div className={fullscreen ? 'fixed inset-0 z-50 bg-[#111418] p-4' : 'space-y-3.5'}>
      <div className="space-y-3.5">
        {/* Exact Screenshot 3 Header */}
        <PageHeader
          icon={<FileCode2 className="h-4 w-4" />}
          tone="teal"
          title={name || profile.name}
          description={profile.id}
          actions={
            <>
              <IconSquareBtn
                tone="gray"
                title="Copy profile UUID"
                onClick={() => {
                  void navigator.clipboard.writeText(profile.id);
                  notify('ok', 'Copied profile UUID');
                }}
                icon={<Link2 className="h-4 w-4" />}
              />
              <IconSquareBtn
                tone="amber"
                title="Profile Settings & Default Variables"
                onClick={() => setSettingsDrawerOpen(true)}
                icon={<SlidersHorizontal className="h-4 w-4" />}
              />
              <IconSquareBtn
                tone="teal"
                title="Managed Files & Snippets"
                onClick={() => setFilesDrawerOpen(true)}
                icon={<Code2 className="h-4 w-4" />}
              />
              <IconSquareBtn
                tone="gray"
                title="Back to Config Profiles"
                onClick={() => {
                  setFullscreen(false);
                  onBack();
                }}
                icon={<ArrowLeft className="h-4 w-4" />}
              />
            </>
          }
        />

        {/* Full-Width Code Editor Container (Screenshot 3!) */}
        <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#181c23]">
          <div className="border-b border-white/[0.06] bg-[#12151b]">
            <CodeEditor
              value={body}
              onChange={setBody}
              format={format}
              height={editorHeight}
            />
          </div>

          {/* Validation Status Bar (Screenshot 3 signature!) */}
          <div
            className={`border-b px-4 py-2 font-mono text-xs ${
              statusLine.kind === 'ok'
                ? 'border-teal-500/20 bg-teal-500/[0.06] text-teal-300'
                : 'border-rose-500/25 bg-rose-500/[0.08] text-rose-300'
            }`}
          >
            {statusLine.text}
          </div>

          {/* Bottom Action Bar (Screenshot 3 signature!) */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#161a21] px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <IconSquareBtn
                size="sm"
                tone="gray"
                title={fullscreen ? 'Exit fullscreen' : 'Fullscreen editor'}
                onClick={() => setFullscreen((v) => !v)}
                icon={
                  fullscreen ? (
                    <Minimize2 className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" />
                  )
                }
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSave()}
                className={btnGhostCls}
              >
                <Save className="h-3.5 w-3.5 text-teal-400" />
                {busy ? 'Saving...' : 'Save'}
              </button>
              <button type="button" onClick={handleFormat} className={btnGhostCls}>
                <Sparkles className="h-3.5 w-3.5 text-zinc-400" />
                Format
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden font-mono text-[11px] text-zinc-500 sm:inline">
                {'{{var}}'} panel · {'{client_ip}'} raddy
              </span>
              <button
                type="button"
                onClick={() => setActiveNodesOpen(true)}
                className={btnPrimaryCls}
              >
                <Server className="h-3.5 w-3.5" />
                Deploy to Nodes ({attachedCount})
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Right Slide-Over Drawer: Profile Settings & Default Variables (Screenshot 4 style!) */}
      <Drawer
        open={settingsDrawerOpen}
        onClose={() => setSettingsDrawerOpen(false)}
        header={
          <OverlayHeader
            icon={<SlidersHorizontal className="h-4 w-4" />}
            tone="amber"
            title="Profile Settings"
            subtitle={profile.id}
          />
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setSettingsDrawerOpen(false)}
              className={btnGhostCls}
            >
              Close
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                await handleSave();
                setSettingsDrawerOpen(false);
              }}
              className={btnPrimaryCls}
            >
              <Save className="h-3.5 w-3.5" />
              Save Profile
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Name *</label>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Description</label>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="Optional note"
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
          </div>

          <div className="space-y-3 rounded-xl border border-white/[0.07] bg-[#1a1e26] p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">Default Variables</span>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#20242c] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-[#272c36]"
              >
                <Plus className="h-3 w-3" />
                Add
              </button>
            </div>
            {varsList.length === 0 ? (
              <p className="text-xs text-zinc-500">No default variables set.</p>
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
                      className={`${inputCls} w-2/5 font-mono`}
                    />
                    <input
                      placeholder="value"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} flex-1 font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Drawer>

      {/* Right Slide-Over Drawer: Managed Files (like Snippets drawer in Remnawave!) */}
      <Drawer
        open={filesDrawerOpen}
        onClose={() => setFilesDrawerOpen(false)}
        header={
          <OverlayHeader
            icon={<FolderKey className="h-4 w-4" />}
            tone="teal"
            title="Managed Files"
            subtitle="Copy relative paths into your Raddyfile"
          />
        }
      >
        {files.length === 0 ? (
          <p className="text-xs text-zinc-500">
            No managed files yet. Add CIDR lists, WAF rules, or TLS files in the Files tab.
          </p>
        ) : (
          <div className="space-y-2.5">
            {files.map((f) => {
              const fullPath = `managed/${f.rel_path}`;
              return (
                <div
                  key={f.id}
                  className="rounded-xl border border-white/[0.07] bg-[#1a1e26] p-3.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-zinc-100">{f.name}</span>
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                      {f.kind}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#12151b] px-2.5 py-1.5">
                    <code className="truncate text-[11px] text-teal-300">{fullPath}</code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(fullPath);
                        notify('ok', `Copied ${fullPath}`);
                      }}
                      className="shrink-0 text-zinc-400 hover:text-zinc-100"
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
