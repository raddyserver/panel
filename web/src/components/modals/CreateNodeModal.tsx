import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Cpu,
  FileCode2,
  Loader2,
  Plus,
  Server,
  X,
} from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import {
  CopyBox,
  Modal,
  OverlayHeader,
  StatusBadge,
  btnGhostCls,
  btnPrimaryCls,
  inputCls,
} from '../ui';

export function CreateNodeModal({
  open,
  onClose,
  templates,
  onCreated,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  templates: TemplateRow[];
  onCreated: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [templateId, setTemplateId] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [busy, setBusy] = useState(false);

  const [createdNode, setCreatedNode] = useState<NodeRow | null>(null);
  const [issuedEnv, setIssuedEnv] = useState<string>('');

  // Reset when reopened
  useEffect(() => {
    if (open) {
      setStep(0);
      setName('');
      setRegion('');
      setHost('');
      setPort(2222);
      setTemplateId(templates[0]?.id ?? '');
      setVarsList([]);
      setCreatedNode(null);
      setIssuedEnv('');
    }
  }, [open, templates]);

  // Step 3: poll node connection status every 3s until online
  useEffect(() => {
    if (!open || step !== 2 || !createdNode) return;
    if (createdNode.status === 'online') return;

    const timer = setInterval(async () => {
      try {
        const updated = await api.pollNode(createdNode.id);
        setCreatedNode(updated);
        if (updated.status === 'online') {
          await onCreated();
        }
      } catch {
        // Agent might not be started yet
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [open, step, createdNode, onCreated]);

  const handleCreate = async () => {
    setBusy(true);
    try {
      const vars: Record<string, string> = {};
      for (const row of varsList) {
        if (row.key.trim()) vars[row.key.trim()] = row.value;
      }
      const res = await api.createNode({
        name: name.trim(),
        host: host.trim(),
        agent_port: Number(port),
        region: region.trim(),
        template_id: templateId || null,
        vars,
      });
      setCreatedNode(res.node);
      setIssuedEnv(res.agent_env_snippet);
      setStep(2);
      await onCreated();
      notify('ok', `Node "${res.node.name}" created`);
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const step1Valid = name.trim().length > 0 && host.trim().length > 0 && port > 0 && port <= 65535;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      header={
        <OverlayHeader
          icon={<Cpu className="h-4 w-4" />}
          tone="sky"
          title="Create Node"
          subtitle={
            step === 0
              ? 'Step 1 of 3 · Connection settings'
              : step === 1
                ? 'Step 2 of 3 · Config profile & variables'
                : 'Step 3 of 3 · Install agent & verify connection'
          }
        />
      }
      footer={
        step === 0 ? (
          <>
            <button type="button" onClick={onClose} className={btnGhostCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={!step1Valid}
              onClick={() => setStep(1)}
              className={btnPrimaryCls}
            >
              Next: Config Profile
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </>
        ) : step === 1 ? (
          <>
            <button type="button" onClick={() => setStep(0)} className={btnGhostCls}>
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <button type="button" disabled={busy} onClick={handleCreate} className={btnPrimaryCls}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Server className="h-3.5 w-3.5" />}
              {busy ? 'Creating...' : 'Create & Issue Certificate'}
            </button>
          </>
        ) : (
          <>
            <span className="text-[11px] text-slate-500">
              You can close this window at any time.
            </span>
            <button type="button" onClick={onClose} className={btnPrimaryCls}>
              Done
            </button>
          </>
        )
      }
    >
      {/* 3-segment progress bar (Remnawave style) */}
      <div className="mb-5 grid grid-cols-3 gap-2">
        {[0, 1, 2].map((idx) => (
          <div
            key={idx}
            className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                step >= idx ? 'w-full bg-sky-400' : 'w-0'
              }`}
            />
          </div>
        ))}
      </div>

      {/* STEP 1: CONNECTION */}
      {step === 0 && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Node Name <span className="text-rose-400">*</span>
              </label>
              <input
                placeholder="de-fra-01"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Country / Region
              </label>
              <input
                placeholder="DE, NL, FI..."
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                IP Address or Domain <span className="text-rose-400">*</span>
              </label>
              <input
                placeholder="203.0.113.10"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">Agent Port</label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.06] bg-[#0c1018] p-3 text-xs text-slate-400">
            The panel connects outbound to <code className="text-sky-300">https://{host || '<host>'}:{port}</code>{' '}
            using a dedicated TLS 1.3 mutual-TLS client & server certificate pair.
          </div>
        </div>
      )}

      {/* STEP 2: CONFIG PROFILE */}
      {step === 1 && (
        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Config Profile</label>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setTemplateId('')}
                className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs transition ${
                  templateId === ''
                    ? 'border-sky-500/45 bg-sky-500/10 text-sky-200'
                    : 'border-white/[0.07] bg-[#0c1018] text-slate-400 hover:border-white/[0.14]'
                }`}
              >
                <span>No profile (assign later)</span>
              </button>
              {templates.map((t) => {
                const selected = templateId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setTemplateId(t.id);
                      const defaults = Object.entries(t.default_vars ?? {}).map(([k, v]) => ({
                        key: k,
                        value: typeof v === 'string' ? v : JSON.stringify(v),
                      }));
                      if (varsList.length === 0 && defaults.length > 0) {
                        setVarsList(defaults);
                      }
                    }}
                    className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition ${
                      selected
                        ? 'border-sky-500/45 bg-sky-500/10'
                        : 'border-white/[0.07] bg-[#0c1018] hover:border-white/[0.14]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <FileCode2
                        className={`h-4 w-4 ${selected ? 'text-sky-400' : 'text-slate-500'}`}
                      />
                      <div>
                        <div className="text-xs font-medium text-slate-100">{t.name}</div>
                        {t.description && (
                          <div className="text-[11px] text-slate-500">{t.description}</div>
                        )}
                      </div>
                    </div>
                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-400">
                      {t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300">
                Node Variables <span className="text-slate-500">(optional)</span>
              </label>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:text-sky-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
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
                      className={`${inputCls} max-w-[180px] font-mono text-xs`}
                    />
                    <input
                      placeholder="value"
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
      )}

      {/* STEP 3: SETUP & LIVE STATUS */}
      {step === 2 && createdNode && (
        <div className="space-y-4">
          {/* Live status indicator */}
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-3 ${
              createdNode.status === 'online'
                ? 'border-emerald-500/30 bg-emerald-500/10'
                : 'border-white/[0.08] bg-[#0c1018]'
            }`}
          >
            <div className="flex items-center gap-2.5 text-xs">
              {createdNode.status === 'online' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
              )}
              <div>
                <div className="font-medium text-slate-100">
                  {createdNode.status === 'online'
                    ? `Connected · ${createdNode.raddy_version ?? 'raddy'}`
                    : 'Waiting for raddy-agent connection...'}
                </div>
                <div className="font-mono text-[11px] text-slate-500">
                  {createdNode.host}:{createdNode.agent_port}
                </div>
              </div>
            </div>
            <StatusBadge status={createdNode.status} />
          </div>

          <CopyBox
            label="/etc/raddy/agent.env (shown once)"
            value={issuedEnv}
            onCopy={() => notify('ok', 'Copied agent.env')}
          />

          <div className="rounded-xl border border-white/[0.06] bg-[#0c1018] p-3 text-[11px] text-slate-400">
            Save the snippet above to <code className="text-slate-200">/etc/raddy/agent.env</code>{' '}
            (<code className="text-slate-200">chmod 600</code>) and start{' '}
            <code className="text-sky-300">systemctl enable --now raddy-agent</code>.
          </div>
        </div>
      )}
    </Modal>
  );
}
