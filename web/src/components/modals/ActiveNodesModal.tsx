import { useState } from 'react';
import { CheckCircle2, Loader2, Server, Upload, XCircle } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import { Modal, OverlayHeader, StatusBadge, btnGhostCls, btnPrimaryCls } from '../ui';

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
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<
    Array<{ node_name: string; outcome: { ok: boolean; error?: string } }> | null
  >(null);

  if (!profile) return null;

  const attached = nodes.filter((n) => n.template_id === profile.id);

  const deployAll = async () => {
    setBusy(true);
    setResults(null);
    try {
      const res = await api.deployTemplate(profile.id);
      setResults(res.results);
      const failed = res.results.filter((r) => !r.outcome.ok).length;
      notify(
        failed === 0 ? 'ok' : 'err',
        `Rolling deploy finished: ${res.deployed} node(s)${failed ? `, ${failed} failed` : ''}`,
      );
      await onDeployed();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(profile)}
      onClose={() => {
        setResults(null);
        onClose();
      }}
      size="md"
      header={
        <OverlayHeader
          icon={<Server className="h-4 w-4" />}
          tone="sky"
          title={`Active Nodes · ${profile.name}`}
          subtitle={`${attached.length} node(s) using this Config Profile`}
        />
      }
      footer={
        <>
          <button
            type="button"
            onClick={() => {
              setResults(null);
              onClose();
            }}
            className={btnGhostCls}
          >
            Close
          </button>
          <button
            type="button"
            disabled={busy || attached.length === 0}
            onClick={deployAll}
            className={btnPrimaryCls}
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {busy ? 'Deploying...' : `Deploy to ${attached.length} Node(s)`}
          </button>
        </>
      }
    >
      {attached.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500">
          No nodes are currently assigned to this profile. Assign it from Nodes → Management.
        </div>
      ) : (
        <div className="space-y-2">
          {attached.map((n) => {
            const res = results?.find((r) => r.node_name === n.name);
            return (
              <div
                key={n.id}
                className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-[#0c1018] px-3.5 py-2.5 text-xs"
              >
                <div>
                  <div className="font-medium text-slate-100">{n.name}</div>
                  <div className="font-mono text-[11px] text-slate-500">
                    {n.host}:{n.agent_port}
                  </div>
                </div>
                <div className="flex items-center gap-2">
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
