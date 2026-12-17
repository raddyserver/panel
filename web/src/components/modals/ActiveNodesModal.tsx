import { useRef, useState } from 'react';
import { CheckCircle2, Loader2, Upload, XCircle } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import { useI18n } from '../../i18n';
import {
  Drawer,
  ProfileIcon,
  StatusDot,
  btnGhostCls,
  btnPrimaryCls,
  regionFlag,
} from '../ui';

type DeployItemResult = {
  node_name: string;
  outcome: { ok: boolean; error?: string; result?: { error?: string } };
};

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
  const [results, setResults] = useState<DeployItemResult[] | null>(null);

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
      widthClass="max-w-[460px]"
      title={active ? active.name : t('deployProfile.titleDefault')}
      subtitle={t('deployProfile.subtitle', { count: attached.length })}
      headerLeading={active ? <ProfileIcon format={active.format} size="md" /> : undefined}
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
            {busy
              ? t('deployProfile.deploying')
              : t('deployProfile.deployCount', { count: attached.length })}
          </button>
        </>
      }
    >
      {attached.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.06] bg-[#14171d] p-6 text-center text-xs text-[#7e8599]">
          {t('deployProfile.empty')}
        </div>
      ) : (
        <div className="space-y-4 text-xs">
          <div className="rounded-2xl border border-white/[0.06] bg-[#14171d] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-medium text-[#eceef2]">
                {t('deployProfile.targetNodes', { count: attached.length })}
              </span>
              <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-[#8c93a6] tabular-nums">
                {attached.length}
              </span>
            </div>

            <div className="space-y-2">
              {attached.map((n) => {
                const res = results?.find((r) => r.node_name === n.name);
                const errDetail = res && !res.outcome.ok
                  ? (res.outcome.result?.error ?? res.outcome.error)
                  : null;
                const flag = regionFlag(n.region);

                return (
                  <div key={n.id} className="space-y-1.5">
                    <div
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                        res
                          ? res.outcome.ok
                            ? 'border-emerald-400/20 bg-emerald-500/[0.06]'
                            : 'border-rose-400/25 bg-rose-500/[0.06]'
                          : 'border-white/[0.05] bg-[#0f1218]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <StatusDot status={n.status} />
                        {flag && <span className="text-sm leading-none">{flag}</span>}
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[#f3f4f6]">{n.name}</div>
                          <div className="truncate text-[11px] text-[#697084] tabular-nums">
                            {n.host}:{n.agent_port}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {busy && !res ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
                        ) : res ? (
                          res.outcome.ok ? (
                            <span className="inline-flex items-center gap-1 text-emerald-300">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>{t('status.applied')}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-rose-300">
                              <XCircle className="h-3.5 w-3.5" />
                              <span>{t('status.failed')}</span>
                            </span>
                          )
                        ) : null}
                      </div>
                    </div>

                    {errDetail && (
                      <div className="rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-3 py-1.5 text-[11px] text-rose-200/90 break-words">
                        {errDetail}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-2xl border border-white/[0.06] bg-[#14171d] px-4 py-3 text-[11px] leading-relaxed text-[#7e8599]">
            {t('deployProfile.validateNotePre')}{' '}
            <span className="text-[#d1d5db]">raddy validate</span>{' '}
            {t('deployProfile.validateNotePost')}
          </div>
        </div>
      )}
    </Drawer>
  );
}
