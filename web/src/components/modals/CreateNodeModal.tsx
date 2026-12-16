import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Plus, RefreshCw, X } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import { CopyBox, Modal, StatusBadge, btnGhostCls, btnPrimaryCls, inputCls } from '../ui';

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
  const [checking, setChecking] = useState(false);

  const [createdNode, setCreatedNode] = useState<NodeRow | null>(null);
  const [issuedEnv, setIssuedEnv] = useState<string>('');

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

  const checkNow = async (nodeId: string) => {
    setChecking(true);
    try {
      const updated = await api.pollNode(nodeId);
      setCreatedNode(updated);
      if (updated.status === 'online') await onCreated();
    } catch {
      // Agent not ready yet
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!open || step !== 2 || !createdNode) return;
    if (createdNode.status === 'online') return;
    const timer = setInterval(() => void checkNow(createdNode.id), 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, createdNode?.id, createdNode?.status]);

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
  const stepLabels = ['Connection', 'Config Profile', 'Agent Setup'];

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title="Add Node"
      subtitle={`Step ${step + 1} of 3 · ${stepLabels[step]}`}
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
              Next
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
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? 'Creating...' : 'Create & Issue Cert'}
            </button>
          </>
        ) : (
          <>
            {createdNode && createdNode.status !== 'online' ? (
              <button
                type="button"
                disabled={checking}
                onClick={() => void checkNow(createdNode.id)}
                className={btnGhostCls}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
                Check now
              </button>
            ) : (
              <span className="text-[11px] text-emerald-400">Agent connected</span>
            )}
            <button type="button" onClick={onClose} className={btnPrimaryCls}>
              Done
            </button>
          </>
        )
      }
    >
      <div className="mb-5 grid grid-cols-3 gap-1.5">
        {[0, 1, 2].map((idx) => (
          <div key={idx} className="h-1 overflow-hidden rounded-full bg-[#242832]">
            <div
              className={`h-full transition-[width] duration-300 ease-out ${
                step >= idx ? 'w-full bg-zinc-200' : 'w-0'
              }`}
            />
          </div>
        ))}
      </div>

      {step === 0 && (
        <div className="animate-page-enter space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Name *</label>
              <input
                placeholder="de-fra-01"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Region</label>
              <input
                placeholder="DE"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] text-zinc-400">Address *</label>
              <input
                placeholder="203.0.113.10"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className={`${inputCls} font-mono`}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Agent Port</label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="animate-page-enter space-y-4">
          <div className="space-y-1.5">
            <label className="block text-[11px] text-zinc-400">Config Profile</label>
            <button
              type="button"
              onClick={() => setTemplateId('')}
              className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                templateId === ''
                  ? 'border-zinc-400 bg-[#1e222b] text-zinc-100'
                  : 'border-[#242832] bg-[#101217] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span>None (assign later)</span>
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
                    if (varsList.length === 0 && defaults.length > 0) setVarsList(defaults);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                    selected
                      ? 'border-zinc-400 bg-[#1e222b] text-zinc-100'
                      : 'border-[#242832] bg-[#101217] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <span className="font-medium">{t.name}</span>
                  <span className="font-mono text-[10px] text-zinc-500">
                    {t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'}
                  </span>
                </button>
              );
            })}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-[11px] text-zinc-400">Variables (optional)</label>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white"
              >
                <Plus className="h-3 w-3" />
                Add
              </button>
            </div>
            {varsList.length > 0 && (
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
                      className={`${inputCls} max-w-[160px] font-mono`}
                    />
                    <input
                      placeholder="value"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} font-mono`}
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
      )}

      {step === 2 && createdNode && (
        <div className="animate-page-enter space-y-3.5">
          <div className="flex items-center justify-between rounded-lg border border-[#242832] bg-[#101217] px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              {createdNode.status === 'online' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />
              )}
              <span className="text-zinc-200">
                {createdNode.status === 'online'
                  ? `Connected (${createdNode.raddy_version ?? 'raddy'})`
                  : 'Waiting for raddy-agent...'}
              </span>
            </div>
            <StatusBadge status={createdNode.status} />
          </div>

          <CopyBox
            label="/etc/raddy/agent.env (shown once)"
            value={issuedEnv}
            onCopy={() => notify('ok', 'Copied agent.env')}
          />

          <p className="text-[11px] text-zinc-500">
            Save to <code className="text-zinc-300">/etc/raddy/agent.env</code> (mode 0600) and run{' '}
            <code className="text-zinc-300">systemctl enable --now raddy-agent</code>.
          </p>
        </div>
      )}
    </Modal>
  );
}
