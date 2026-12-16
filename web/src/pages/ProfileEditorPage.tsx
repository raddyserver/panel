import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Code2,
  Copy,
  Maximize2,
  Minimize2,
  Plus,
  Save,
  Server,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { api, type ManagedFileRow, type NodeRow, type TemplateRow } from '../api';
import { CodeEditor } from '../components/CodeEditor';
import { ActiveNodesModal } from '../components/modals/ActiveNodesModal';
import {
  Drawer,
  IconBtn,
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
    text: `${new Date().toLocaleTimeString()} | Ready (${profile.format === 'json' ? 'raddy.json' : 'Raddyfile'})`,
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
        text: `${new Date().toLocaleTimeString()} | Saved.`,
      });
      notify('ok', `Profile "${name.trim()}" saved`);
    } catch (e) {
      const errMsg = (e as Error).message;
      setStatusLine({ kind: 'err', text: `${new Date().toLocaleTimeString()} | ${errMsg}` });
      notify('err', errMsg);
    } finally {
      setBusy(false);
    }
  };

  const handleFormat = () => {
    if (format === 'json') {
      try {
        setBody(JSON.stringify(JSON.parse(body), null, 2) + '\n');
        setStatusLine({ kind: 'ok', text: `${new Date().toLocaleTimeString()} | Formatted JSON.` });
      } catch (e) {
        setStatusLine({
          kind: 'err',
          text: `${new Date().toLocaleTimeString()} | Format failed: ${(e as Error).message}`,
        });
      }
    } else {
      const cleaned =
        body
          .split('\n')
          .map((line) => line.replace(/[ \t]+$/, ''))
          .join('\n')
          .trimEnd() + '\n';
      setBody(cleaned);
      setStatusLine({ kind: 'ok', text: `${new Date().toLocaleTimeString()} | Cleaned whitespace.` });
    }
  };

  const editorHeight = fullscreen ? 'calc(100vh - 190px)' : '560px';

  return (
    <div className={fullscreen ? 'fixed inset-0 z-50 bg-[#0f1115] p-4' : 'space-y-4'}>
      <PageHeader
        title={name || profile.name}
        description={profile.id}
        actions={
          <>
            <button
              type="button"
              onClick={() => setSettingsDrawerOpen(true)}
              className={btnGhostCls}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Settings
            </button>
            <button type="button" onClick={() => setFilesDrawerOpen(true)} className={btnGhostCls}>
              <Code2 className="h-3.5 w-3.5" />
              Files ({files.length})
            </button>
            <IconBtn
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

      <div className="overflow-hidden rounded-lg border border-[#222630] bg-[#15181f]">
        <div className="border-b border-[#20242d] bg-[#101217]">
          <CodeEditor value={body} onChange={setBody} format={format} height={editorHeight} />
        </div>

        <div
          className={`border-b border-[#20242d] px-4 py-1.5 font-mono text-[11px] ${
            statusLine.kind === 'ok' ? 'text-emerald-400' : 'text-rose-400'
          }`}
        >
          {statusLine.text}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#13161c] px-3 py-2">
          <div className="flex items-center gap-2">
            <IconBtn
              size="sm"
              title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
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
              className={btnPrimaryCls}
            >
              <Save className="h-3.5 w-3.5" />
              {busy ? 'Saving...' : 'Save'}
            </button>
            <button type="button" onClick={handleFormat} className={btnGhostCls}>
              Format
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-[11px] text-zinc-500 sm:inline">
              {'{{var}}'} panel · {'{client_ip}'} raddy
            </span>
            <button
              type="button"
              onClick={() => setActiveNodesOpen(true)}
              className={btnGhostCls}
            >
              <Server className="h-3.5 w-3.5" />
              Deploy ({attachedCount})
            </button>
          </div>
        </div>
      </div>

      <Drawer
        open={settingsDrawerOpen}
        onClose={() => setSettingsDrawerOpen(false)}
        title="Profile Settings"
        subtitle={profile.id}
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
              Save
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Description</label>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="Optional note"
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
          </div>

          <div className="space-y-2 border-t border-[#222630] pt-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300">Default Variables</span>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-xs text-zinc-300 hover:text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
            {varsList.length === 0 ? (
              <p className="text-xs text-zinc-500">None defined.</p>
            ) : (
              <div className="space-y-1.5">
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
                      className="rounded p-1 text-zinc-500 hover:text-rose-400"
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

      <Drawer
        open={filesDrawerOpen}
        onClose={() => setFilesDrawerOpen(false)}
        title="Managed Files"
        subtitle="Click to copy path"
      >
        {files.length === 0 ? (
          <p className="text-xs text-zinc-500">No managed files yet.</p>
        ) : (
          <div className="space-y-2">
            {files.map((f) => {
              const fullPath = `managed/${f.rel_path}`;
              return (
                <div
                  key={f.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#242832] bg-[#101217] px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-zinc-200">{f.name}</div>
                    <div className="truncate font-mono text-[11px] text-zinc-500">{fullPath}</div>
                  </div>
                  <IconBtn
                    size="sm"
                    title="Copy path"
                    onClick={() => {
                      void navigator.clipboard.writeText(fullPath);
                      notify('ok', `Copied ${fullPath}`);
                    }}
                    icon={<Copy className="h-3.5 w-3.5" />}
                  />
                </div>
              );
            })}
          </div>
        )}
      </Drawer>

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
