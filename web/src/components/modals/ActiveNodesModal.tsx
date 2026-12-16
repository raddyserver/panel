import { useRef, useState } from 'react';
import { CheckCircle2, Loader2, Upload, XCircle } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import { Modal, StatusBadge, btnGhostCls, btnPrimaryCls } from '../ui';

export function ActiveNodesModal({
  profile,
  nodes,
  onClose,
  onDeployed,
  notify,
}: {
  profile: TemplateRow | null;
  nodes: NodeRow[];
  onClose: () => void;
  onDeployed: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const lastProfileRef = useRef<TemplateRow | null>(null);
  if (profile) lastProfileRef.current = profile;
  const active = profile ?? lastProfileRef.current;

  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<
    Array<{ node_name: string; outcome: { ok: boolean; error?: string } }> | null
  >(null);

  const attached = active ? nodes.filter((n) => n.template_id === active.id) : [];

  const deployAll = async () => {
    if (!active) return;
    setBusy(true);
    setResults(null);
    try {
      const res = await api.deployTemplate(active.id);
      setResults(res.results);
      const failed = res.results.filter((r) => !r.outcome.ok).length;
      notify(
        failed === 0 ? 'ok' : 'err',
        `Deployed to ${res.deployed} node(s)${failed ? `, ${failed} failed` : ''}`,
      );
      await onDeployed();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    if (busy) return;
    setResults(null);
    onClose();
  };

  return (
    <Modal
      open={Boolean(profile)}
      onClose={handleClose}
      size="md"
      title={active ? `Deploy · ${active.name}` : 'Deploy'}
      subtitle={`${attached.length} attached node(s)`}
      footer={
        <>
          <button type="button" disabled={busy} onClick={handleClose} className={btnGhostCls}>
            Close
          </button>
          <button
            type="button"
            disabled={busy || attached.length === 0}
            onClick={() => void deployAll()}
            className={btnPrimaryCls}
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {busy ? 'Deploying...' : `Deploy All (${attached.length})`}
          </button>
        </>
      }
    >
      {attached.length === 0 ? (
        <div className="py-8 text-center text-xs text-zinc-500">
          No nodes are assigned to this profile yet. Assign it from the Nodes tab.
        </div>
      ) : (
        <div className="space-y-1.5">
          {attached.map((n) => {
            const res = results?.find((r) => r.node_name === n.name);
            return (
              <div
                key={n.id}
                className="flex items-center justify-between rounded-lg border border-[#242832] bg-[#101217] px-3.5 py-2.5 text-xs"
              >
                <div>
                  <div className="font-medium text-zinc-100">{n.name}</div>
                  <div className="font-mono text-[11px] text-zinc-500">
                    {n.host}:{n.agent_port}
                  </div>
                </div>
                <div>
                  {res ? (
                    res.outcome.ok ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Applied
                      </span>
                    ) : (
                      <span
                        title={res.outcome.error}
                        className="inline-flex items-center gap-1 text-rose-400"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Failed
                      </span>
                    )
                  ) : (
                    <StatusBadge status={n.status} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
