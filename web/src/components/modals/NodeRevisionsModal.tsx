import { useEffect, useState } from 'react';
import { ChevronDown, History, RotateCcw } from 'lucide-react';
import { api, type NodeRow, type RevisionRow } from '../../api';
import { Modal, OverlayHeader, StatusBadge, btnGhostCls } from '../ui';

export function NodeRevisionsModal({
  node,
  onClose,
  onRolledBack,
  notify,
}: {
  node: NodeRow | null;
  onClose: () => void;
  onRolledBack: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!node) return;
    setLoading(true);
    setExpandedId(null);
    api
      .revisions(node.id)
      .then(setRevisions)
      .catch((e) => notify('err', (e as Error).message))
      .finally(() => setLoading(false));
  }, [node, notify]);

  if (!node) return null;

  return (
    <Modal
      open={Boolean(node)}
      onClose={onClose}
      size="lg"
      header={
        <OverlayHeader
          icon={<History className="h-4 w-4" />}
          tone="violet"
          title={`Revisions · ${node.name}`}
          subtitle="Immutable history of deployed configurations with instant rollback"
        />
      }
    >
      {loading ? (
        <div className="py-10 text-center text-xs text-slate-500">Loading revisions...</div>
      ) : revisions.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-500">
          No deployments yet for this node.
        </div>
      ) : (
        <div className="space-y-2">
          {revisions.map((r) => {
            const open = expandedId === r.id;
            return (
              <div
                key={r.id}
                className="overflow-hidden rounded-xl border border-white/[0.06] bg-[#0c1018]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setExpandedId(open ? null : r.id)}
                    className="flex items-center gap-2.5 text-left"
                  >
                    <ChevronDown
                      className={`h-3.5 w-3.5 text-slate-500 transition ${open ? 'rotate-180' : ''}`}
                    />
                    <span className="font-mono font-semibold text-slate-100">
                      #{r.revision_num}
                    </span>
                    <StatusBadge status={r.status} />
                    <span className="font-mono text-[11px] text-slate-500">
                      {r.sha256.slice(0, 10)}
                    </span>
                    <span className="text-slate-500">
                      · {r.created_by} · {new Date(r.created_at).toLocaleString()}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={async () => {
                      if (!confirm(`Roll back ${node.name} to revision #${r.revision_num}?`)) return;
                      setBusyId(r.id);
                      try {
                        await api.rollback(node.id, r.id);
                        await onRolledBack();
                        setRevisions(await api.revisions(node.id));
                        notify('ok', `Rolled back ${node.name} to #${r.revision_num}`);
                      } catch (e) {
                        notify('err', (e as Error).message);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className={`${btnGhostCls} px-2.5 py-1 text-[11px]`}
                  >
                    <RotateCcw className="h-3 w-3" />
                    Rollback
                  </button>
                </div>

                {open && (
                  <div className="border-t border-white/[0.06] bg-[#080c13] p-3.5">
                    {r.error_output && (
                      <div className="mb-2 rounded-lg border border-rose-500/25 bg-rose-500/10 p-2 font-mono text-[11px] text-rose-200">
                        {r.error_output}
                      </div>
                    )}
                    <pre className="max-h-64 overflow-auto font-mono text-[11px] leading-relaxed text-slate-300">
                      {r.rendered_content}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
