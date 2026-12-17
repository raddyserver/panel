import { useRef, useState } from 'react';
import { CheckCircle2, Loader2, Upload, XCircle } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import { useI18n } from '../../i18n';
import { Drawer, StatusBadge, StatusDot, btnGhostCls, btnPrimaryCls, regionFlag } from '../ui';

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
  const { t } = useI18n();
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
        t('deployProfile.deployedToast', {
          count: res.deployed,
          failed: failed ? t('deployProfile.failedSuffix', { count: failed }) : '',
        }),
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
    <Drawer
      open={Boolean(profile)}
      onClose={handleClose}
      widthClass="max-w-[440px]"
      title={active ? t('deployProfile.title', { name: active.name }) : t('deployProfile.titleDefault')}
      subtitle={t('deployProfile.subtitle', { count: attached.length })}
      footer={
        <>
          <button type="button" disabled={busy} onClick={handleClose} className={btnGhostCls}>
            {t('common.close')}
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
            {busy ? t('deployProfile.deploying') : t('deployProfile.deployCount', { count: attached.length })}
          </button>
        </>
      }
    >
      {attached.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.05] bg-[#12151c] p-6 text-center text-xs text-[#7e8599]">
          {t('deployProfile.empty')}
        </div>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[#6f7688]">
              {t('deployProfile.targetNodes', { count: attached.length })}
            </div>
            {attached.map((n) => {
              const res = results?.find((r) => r.node_name === n.name);
              const flag = regionFlag(n.region);
              return (
                <div
                  key={n.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#12151c] px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <StatusDot status={n.status} />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#f3f4f6]">
                        {flag ? `${flag} ` : ''}
                        {n.name}
                      </div>
                      <div className="truncate text-[11px] text-[#697084] tabular-nums">
                        {n.host}:{n.agent_port}
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0">
                    {res ? (
                      res.outcome.ok ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t('status.applied')}
                        </span>
                      ) : (
                        <span
                          title={res.outcome.error}
                          className="inline-flex items-center gap-1 text-rose-300"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {t('status.failed')}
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

          <div className="rounded-xl border border-white/[0.05] bg-[#12151c] p-3.5 text-[11px] leading-relaxed text-[#7e8599]">
            {t('deployProfile.validateNotePre')}{' '}
            <span className="text-[#c8cdd8]">raddy validate</span>{' '}
            {t('deployProfile.validateNotePost')}
          </div>
        </div>
      )}
    </Drawer>
  );
}
