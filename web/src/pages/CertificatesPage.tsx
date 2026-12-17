import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  type AcmeProviderRow,
  type CertificateIssueStep,
  type CertificateRow,
  type CertificateStatus,
  type NodeRow,
  type TokenVerifyResult,
} from '../api';
import {
  Drawer,
  EmptyState,
  IconBtn,
  PageHeader,
  StatusDot,
  ToggleSwitch,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  regionFlag,
  useLiquidPill,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n, type TranslationKey } from '../i18n';

type StatusFilter = 'all' | 'valid' | 'expiring' | 'issues';

const ISSUE_STEPS: Array<{ id: CertificateIssueStep; labelKey: TranslationKey }> = [
  { id: 'acme_order', labelKey: 'certs.step.acme_order' },
  { id: 'dns_txt', labelKey: 'certs.step.dns_txt' },
  { id: 'dns_wait', labelKey: 'certs.step.dns_wait' },
  { id: 'finalizing', labelKey: 'certs.step.finalizing' },
  { id: 'pushing', labelKey: 'certs.step.pushing' },
];

function issueStepLabel(
  step: CertificateIssueStep | null | undefined,
  t: (k: TranslationKey) => string,
): string {
  const found = ISSUE_STEPS.find((s) => s.id === step);
  return found ? `${t(found.labelKey)}...` : t('certs.status.issuing');
}

function IssuanceStepper({ step }: { step: CertificateIssueStep | null }) {
  const { t } = useI18n();
  const activeIdx = Math.max(
    0,
    ISSUE_STEPS.findIndex((s) => s.id === (step ?? 'acme_order')),
  );

  return (
    <div className="rounded-2xl border border-indigo-400/20 bg-indigo-500/[0.06] px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-indigo-200">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
          <span>{issueStepLabel(step, t)}</span>
        </div>
        <span className="text-[11px] text-indigo-300/75 tabular-nums">
          {activeIdx + 1} / {ISSUE_STEPS.length}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-5 gap-1.5">
        {ISSUE_STEPS.map((s, idx) => {
          const done = idx < activeIdx;
          const current = idx === activeIdx;
          return (
            <div key={s.id} className="min-w-0">
              <div
                className={`h-1 rounded-full transition-all duration-300 ${
                  done
                    ? 'bg-emerald-400/80'
                    : current
                      ? 'animate-pulse bg-indigo-400'
                      : 'bg-white/[0.08]'
                }`}
              />
              <div
                className={`mt-1.5 truncate text-[10px] ${
                  done
                    ? 'text-emerald-300/85'
                    : current
                      ? 'font-medium text-indigo-200'
                      : 'text-[#666d80]'
                }`}
              >
                {t(s.labelKey)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const fieldCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none';

const btnDangerCls =
  'inline-flex items-center gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition-colors hover:border-rose-400/40 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-45';

const STATUS_META: Record<
  CertificateStatus,
  {
    labelKey: TranslationKey;
    iconBg: string;
    iconText: string;
    badgeText: string;
  }
> = {
  valid: {
    labelKey: 'certs.status.valid',
    iconBg: 'border-emerald-400/20 bg-emerald-500/12',
    iconText: 'text-emerald-300',
    badgeText: 'text-emerald-300',
  },
  issuing: {
    labelKey: 'certs.status.issuing',
    iconBg: 'border-indigo-400/25 bg-indigo-500/15',
    iconText: 'text-indigo-300',
    badgeText: 'text-indigo-300',
  },
  expiring: {
    labelKey: 'certs.status.expiring',
    iconBg: 'border-amber-400/20 bg-amber-500/12',
    iconText: 'text-amber-300',
    badgeText: 'text-amber-300',
  },
  expired: {
    labelKey: 'certs.status.expired',
    iconBg: 'border-rose-400/20 bg-rose-500/12',
    iconText: 'text-rose-300',
    badgeText: 'text-rose-300',
  },
  error: {
    labelKey: 'certs.status.error',
    iconBg: 'border-rose-400/20 bg-rose-500/12',
    iconText: 'text-rose-300',
    badgeText: 'text-rose-300',
  },
  pending: {
    labelKey: 'certs.status.pending',
    iconBg: 'border-white/[0.08] bg-white/[0.04]',
    iconText: 'text-[#9aa1b2]',
    badgeText: 'text-[#9aa1b2]',
  },
};

function CertStatusIcon({
  status,
  size = 'md',
}: {
  status: CertificateStatus;
  size?: 'sm' | 'md';
}) {
  const meta = STATUS_META[status] ?? STATUS_META.pending;
  const cls = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const box = size === 'sm' ? 'h-8 w-8 rounded-xl' : 'h-9 w-9 rounded-xl';
  const icon =
    status === 'valid' ? (
      <ShieldCheck className={cls} />
    ) : status === 'issuing' ? (
      <Loader2 className={`${cls} animate-spin`} />
    ) : status === 'expiring' ? (
      <ShieldAlert className={cls} />
    ) : status === 'expired' || status === 'error' ? (
      <ShieldX className={cls} />
    ) : (
      <Shield className={cls} />
    );

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center border ${box} ${meta.iconBg} ${meta.iconText}`}
    >
      {icon}
    </span>
  );
}

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  return Math.ceil(diff / 86_400_000);
}

function formatShortDate(iso: string | null, locale: 'ru' | 'en' = 'en'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(locale === 'ru' ? 'ru-RU' : 'en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function suggestCertName(domain: string): string {
  const clean = domain
    .trim()
    .toLowerCase()
    .replace(/^\*\./, 'wildcard-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean.slice(0, 60);
}

export function CertificatesPage({
  certificates,
  providers,
  nodes,
  externalOpenCertId,
  onClearExternalCert,
  onRefresh,
  onConfirm,
  notify,
}: {
  certificates: CertificateRow[];
  providers: AcmeProviderRow[];
  nodes: NodeRow[];
  externalOpenCertId: string | null;
  onClearExternalCert: () => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [editingCertId, setEditingCertId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [providersOpen, setProvidersOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyCertId, setBusyCertId] = useState<string | null>(null);

  useEffect(() => {
    if (!externalOpenCertId) return;
    if (certificates.some((c) => c.id === externalOpenCertId)) {
      setCreating(false);
      setEditingCertId(externalOpenCertId);
    }
    onClearExternalCert();
  }, [externalOpenCertId, certificates, onClearExternalCert]);

  const editingCert = useMemo(
    () => (editingCertId ? certificates.find((c) => c.id === editingCertId) ?? null : null),
    [editingCertId, certificates],
  );

  const counts = useMemo(() => {
    let valid = 0;
    let expiring = 0;
    let issues = 0;
    for (const c of certificates) {
      if (c.status === 'valid') valid += 1;
      else if (c.status === 'expiring') expiring += 1;
      else if (c.status === 'expired' || c.status === 'error') issues += 1;
    }
    return { all: certificates.length, valid, expiring, issues };
  }, [certificates]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return certificates.filter((c) => {
      if (statusFilter === 'valid' && c.status !== 'valid') return false;
      if (statusFilter === 'expiring' && c.status !== 'expiring') return false;
      if (statusFilter === 'issues' && c.status !== 'expired' && c.status !== 'error') return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.domains.some((d) => d.toLowerCase().includes(q)) ||
        (c.issuer?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [certificates, search, statusFilter]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, NodeRow>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  const handleCopyTls = (cert: CertificateRow) => {
    const snippet = `tls ${cert.cert_path} ${cert.key_path}`;
    if (copyText(snippet)) {
      setCopiedId(cert.id);
      notify('ok', t('certs.tlsCopied'));
      setTimeout(() => setCopiedId((cur) => (cur === cert.id ? null : cur)), 1500);
    }
  };

  const handleIssue = async (cert: CertificateRow) => {
    setBusyCertId(cert.id);
    try {
      await api.issueCertificate(cert.id);
      notify('ok', t('certs.issuingStarted', { name: cert.name }));
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyCertId(null);
    }
  };

  const handlePush = async (cert: CertificateRow) => {
    setBusyCertId(cert.id);
    try {
      const res = await api.pushCertificate(cert.id);
      const okCount = res.results.filter((r) => r.ok).length;
      const total = res.results.length;
      notify(okCount === total ? 'ok' : 'err', t('certs.pushDone', { ok: okCount, total }));
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusyCertId(null);
    }
  };

  const handleDelete = (cert: CertificateRow) => {
    onConfirm({
      title: t('certs.deleteTitle', { name: cert.name }),
      description: t('certs.deleteDesc'),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteCertificate(cert.id);
        if (editingCertId === cert.id) setEditingCertId(null);
        notify('ok', t('certs.deletedToast', { name: cert.name }));
        await onRefresh();
      },
    });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('certs.title')}
        actions={
          <>
            <button type="button" onClick={() => setProvidersOpen(true)} className={btnGhostCls}>
              <Cloud className="h-3.5 w-3.5 text-amber-300/90" />
              <span>{t('certs.providersBtn')}</span>
              {providers.length > 0 ? (
                <span className="ml-0.5 rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[10px] leading-none text-[#c3c8d4] tabular-nums">
                  {providers.length}
                </span>
              ) : (
                <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-amber-400" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingCertId(null);
                setCreating(true);
              }}
              className={btnPrimaryCls}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('certs.issueBtn')}</span>
            </button>
          </>
        }
      />

      {certificates.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.06] bg-[#151820] px-6 py-14 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-indigo-400/20 bg-indigo-500/12 text-indigo-300">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <h3 className="text-sm font-medium text-white">{t('certs.emptyTitle')}</h3>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[#7e8599]">
            {t('certs.emptyDesc')}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {providers.length === 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => setProvidersOpen(true)}
                  className={btnPrimaryCls}
                >
                  <Cloud className="h-3.5 w-3.5" />
                  <span>{t('certs.connectCfCta')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className={btnGhostCls}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t('certs.issueBtn')}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setCreating(true)}
                className={btnPrimaryCls}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('certs.issueBtn')}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Search + Liquid Status Filter */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#6f7688]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('certs.searchPlaceholder')}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                className="w-full rounded-xl border border-white/[0.06] bg-[#151820] py-2 pr-8 pl-9 text-xs text-white placeholder:text-[#6f7688] transition-colors focus:border-indigo-400/40 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#6f7688] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <StatusFilterBar value={statusFilter} onChange={setStatusFilter} counts={counts} />
          </div>

          {filtered.length === 0 ? (
            <EmptyState title={t('certs.notFoundTitle')} description={t('certs.notFoundDesc')} />
          ) : (
            <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#151820]">
              <div className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_auto] items-center gap-4 border-b border-white/[0.05] px-5 py-2.5 text-[11px] font-medium text-[#7e8599] md:grid">
                <span>{t('certs.colCert')}</span>
                <span>{t('certs.colExpiry')}</span>
                <span>{t('certs.colNodes')}</span>
                <span className="w-[128px] text-right" />
              </div>

              <div className="divide-y divide-white/[0.04]">
                {filtered.map((cert) => {
                  const days = daysUntil(cert.not_after);
                  const pct =
                    days !== null ? Math.max(0, Math.min(100, Math.round((days / 90) * 100))) : 0;
                  const meta = STATUS_META[cert.status] ?? STATUS_META.pending;
                  const syncedCount = cert.node_states.filter((s) => s.synced).length;
                  const failedCount = cert.node_states.filter((s) => s.last_push_error).length;
                  const totalNodes = cert.node_ids.length;
                  const isBusy = busyCertId === cert.id || cert.status === 'issuing';

                  const barColor =
                    cert.status === 'expired' || cert.status === 'error'
                      ? 'bg-rose-400'
                      : cert.status === 'expiring'
                        ? 'bg-amber-400'
                        : 'bg-emerald-400';

                  return (
                    <div
                      key={cert.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        setCreating(false);
                        setEditingCertId(cert.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          setCreating(false);
                          setEditingCertId(cert.id);
                        }
                      }}
                      className="group grid cursor-pointer grid-cols-1 items-center gap-3 px-5 py-3.5 transition-colors hover:bg-white/[0.025] focus:outline-none focus-visible:bg-indigo-500/[0.08] md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_auto] md:gap-4"
                    >
                      {/* Certificate identity + SANs */}
                      <div className="flex min-w-0 items-center gap-3">
                        <CertStatusIcon status={cert.status} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-white">
                              {cert.name}
                            </span>
                            {cert.environment === 'staging' && (
                              <span className="rounded-md border border-amber-400/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                Staging
                              </span>
                            )}
                            {cert.status === 'issuing' && (
                              <span className="rounded-md border border-indigo-400/25 bg-indigo-500/12 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                                {issueStepLabel(cert.issue_step, t)}
                              </span>
                            )}
                            {cert.last_error && (
                              <span
                                title={cert.last_error}
                                className="inline-flex items-center gap-1 rounded-md border border-rose-400/20 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-300"
                              >
                                <AlertCircle className="h-2.5 w-2.5" />
                                {t('certs.status.error')}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {cert.domains.slice(0, 3).map((d) => (
                              <span
                                key={d}
                                className="rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-[#9aa1b2]"
                              >
                                {d}
                              </span>
                            ))}
                            {cert.domains.length > 3 && (
                              <span className="text-[11px] text-[#6f7688]">
                                +{cert.domains.length - 3}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Expiry / Validity */}
                      <div className="min-w-0">
                        {cert.status === 'issuing' ? (
                          <div className="text-xs text-indigo-300">
                            {issueStepLabel(cert.issue_step, t)}
                          </div>
                        ) : days !== null ? (
                          <div>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className={`text-xs font-medium tabular-nums ${meta.badgeText}`}>
                                {days <= 0
                                  ? t('certs.status.expired')
                                  : t('certs.daysLeft', { days })}
                              </span>
                              <span className="truncate text-[11px] text-[#6f7688]">
                                {cert.issuer ?? 'Let’s Encrypt'}
                              </span>
                            </div>
                            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-[#6f7688]">{t('certs.notIssued')}</span>
                        )}
                      </div>

                      {/* Target nodes + sync */}
                      <div className="min-w-0">
                        {totalNodes === 0 ? (
                          <span className="text-xs text-[#6f7688]">{t('certs.noNodes')}</span>
                        ) : (
                          <div className="flex items-center gap-2">
                            <div className="flex items-center gap-1">
                              {cert.node_ids.slice(0, 4).map((nid) => {
                                const node = nodeMap.get(nid);
                                const flag = node ? regionFlag(node.region) : '';
                                return (
                                  <span
                                    key={nid}
                                    title={node?.name ?? nid}
                                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-white/[0.04] px-1 text-[11px]"
                                  >
                                    {flag || (node?.name.slice(0, 2).toUpperCase() ?? '•')}
                                  </span>
                                );
                              })}
                            </div>
                            <span
                              className={`text-xs tabular-nums ${
                                failedCount > 0
                                  ? 'text-rose-300'
                                  : syncedCount === totalNodes && cert.has_cert
                                    ? 'text-emerald-300'
                                    : 'text-[#8c93a6]'
                              }`}
                            >
                              {failedCount > 0
                                ? t('certs.nodesFailed', { failed: failedCount })
                                : t('certs.nodesSynced', {
                                    synced: syncedCount,
                                    total: totalNodes,
                                  })}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Row actions */}
                      <div
                        className="flex items-center justify-end gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <IconBtn
                          size="sm"
                          title={t('certs.copyTls')}
                          onClick={() => handleCopyTls(cert)}
                          icon={
                            copiedId === cert.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-300" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                        />
                        {cert.has_cert && totalNodes > 0 && (
                          <IconBtn
                            size="sm"
                            title={t('certs.pushNow')}
                            disabled={isBusy}
                            onClick={() => void handlePush(cert)}
                            icon={<Send className="h-3.5 w-3.5" />}
                          />
                        )}
                        <IconBtn
                          size="sm"
                          title={cert.has_cert ? t('certs.renewNow') : t('certs.issueNow')}
                          disabled={isBusy || !cert.provider_id}
                          onClick={() => void handleIssue(cert)}
                          icon={
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${cert.status === 'issuing' ? 'animate-spin text-indigo-300' : ''}`}
                            />
                          }
                        />
                        <IconBtn
                          size="sm"
                          title={t('common.edit')}
                          onClick={() => {
                            setCreating(false);
                            setEditingCertId(cert.id);
                          }}
                          icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* Certificate Create / Edit Drawer */}
      <CertificateDrawer
        open={creating || Boolean(editingCert)}
        cert={creating ? null : editingCert}
        providers={providers}
        nodes={nodes}
        onClose={() => {
          setCreating(false);
          setEditingCertId(null);
        }}
        onOpenProviders={() => setProvidersOpen(true)}
        onSaved={async (openedId) => {
          await onRefresh();
          if (openedId) {
            setCreating(false);
            setEditingCertId(openedId);
          }
        }}
        onConfirm={onConfirm}
        onDelete={editingCert ? () => handleDelete(editingCert) : undefined}
        onIssue={editingCert ? () => handleIssue(editingCert) : undefined}
        onPush={editingCert ? () => handlePush(editingCert) : undefined}
        notify={notify}
      />

      {/* DNS Providers Drawer (higher z-index so it opens cleanly over CertificateDrawer) */}
      <DnsProvidersDrawer
        open={providersOpen}
        providers={providers}
        onClose={() => setProvidersOpen(false)}
        onRefresh={onRefresh}
        onConfirm={onConfirm}
        notify={notify}
      />
    </div>
  );
}

function StatusFilterBar({
  value,
  onChange,
  counts,
}: {
  value: StatusFilter;
  onChange: (next: StatusFilter) => void;
  counts: { all: number; valid: number; expiring: number; issues: number };
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<StatusFilter>(value);

  const tabs: Array<{ id: StatusFilter; label: string; count: number }> = [
    { id: 'all', label: t('certs.filterAll'), count: counts.all },
    { id: 'valid', label: t('certs.filterValid'), count: counts.valid },
    { id: 'expiring', label: t('certs.filterExpiring'), count: counts.expiring },
    { id: 'issues', label: t('certs.filterIssues'), count: counts.issues },
  ];

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center gap-0.5 rounded-full border border-white/[0.06] bg-[#181b22] p-1"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-white/[0.11] opacity-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] will-change-transform"
      />
      {tabs.map((tab) => {
        const active = value === tab.id;
        return (
          <button
            key={tab.id}
            ref={registerItem(tab.id)}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`relative z-10 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors duration-200 ${
              active ? 'text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
            }`}
          >
            <span>{tab.label}</span>
            {tab.count > 0 && (
              <span className="text-[10px] opacity-65 tabular-nums">{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function CertificateDrawer({
  open,
  cert,
  providers,
  nodes,
  onClose,
  onOpenProviders,
  onSaved,
  onConfirm,
  onDelete,
  onIssue,
  onPush,
  notify,
}: {
  open: boolean;
  cert: CertificateRow | null;
  providers: AcmeProviderRow[];
  nodes: NodeRow[];
  onClose: () => void;
  onOpenProviders: () => void;
  onSaved: (openedId?: string) => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  onDelete?: () => void;
  onIssue?: () => Promise<void>;
  onPush?: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t, locale } = useI18n();
  const lastCertRef = useRef<CertificateRow | null>(null);
  if (open) lastCertRef.current = cert;
  const activeCert = open ? cert : lastCertRef.current;

  const [name, setName] = useState(activeCert?.name ?? '');
  const [nameTouched, setNameTouched] = useState(Boolean(activeCert));
  const [domains, setDomains] = useState<string[]>(activeCert?.domains ?? []);
  const [domainDraft, setDomainDraft] = useState('');
  const [providerId, setProviderId] = useState<string | null>(
    activeCert?.provider_id ?? providers[0]?.id ?? null,
  );
  const [environment, setEnvironment] = useState<'production' | 'staging'>(
    activeCert?.environment ?? 'production',
  );
  const [autoRenew, setAutoRenew] = useState(activeCert?.auto_renew ?? true);
  const [renewDays, setRenewDays] = useState(activeCert?.renew_before_days ?? 30);
  const [selectedNodes, setSelectedNodes] = useState<string[]>(activeCert?.node_ids ?? []);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState<'issue' | 'push' | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const hydratedKeyRef = useRef<string | null>(null);
  const targetKey = open ? (cert?.id ?? '__new__') : null;

  useEffect(() => {
    if (!targetKey) {
      hydratedKeyRef.current = null;
      return;
    }
    if (hydratedKeyRef.current === targetKey) return;
    hydratedKeyRef.current = targetKey;
    setName(cert?.name ?? '');
    setNameTouched(Boolean(cert));
    setDomains(cert?.domains ?? []);
    setDomainDraft('');
    setProviderId(cert?.provider_id ?? providers[0]?.id ?? null);
    setEnvironment(cert?.environment ?? 'production');
    setAutoRenew(cert?.auto_renew ?? true);
    setRenewDays(cert?.renew_before_days ?? 30);
    setSelectedNodes(cert?.node_ids ?? []);
    setCopiedSnippet(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  useEffect(() => {
    if (open && !providerId && providers.length > 0) {
      setProviderId(providers[0].id);
    }
  }, [open, providers, providerId]);

  const dirty = useMemo(() => {
    if (!open) return false;
    if (!cert) return Boolean(name.trim() || domains.length > 0 || domainDraft.trim());
    const origNodes = [...cert.node_ids].sort().join(',');
    const curNodes = [...selectedNodes].sort().join(',');
    return (
      name.trim() !== cert.name ||
      domains.join(',') !== cert.domains.join(',') ||
      domainDraft.trim().length > 0 ||
      providerId !== cert.provider_id ||
      environment !== cert.environment ||
      autoRenew !== cert.auto_renew ||
      renewDays !== cert.renew_before_days ||
      curNodes !== origNodes
    );
  }, [open, cert, name, domains, domainDraft, providerId, environment, autoRenew, renewDays, selectedNodes]);

  const requestClose = () => {
    if (dirty) {
      onConfirm({
        title: t('certs.discardTitle'),
        description: t('certs.discardDesc', { name: name.trim() || activeCert?.name || t('certs.newTitle') }),
        confirmLabel: t('editNode.discardBtn'),
        danger: true,
        onConfirm: () => onClose(),
      });
      return;
    }
    onClose();
  };

  const commitDomainTokens = (raw: string) => {
    const parts = raw
      .split(/[\s,;\n]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length === 0) return;
    setDomains((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (!next.includes(p)) next.push(p);
      }
      if (!nameTouched && !name.trim() && next.length > 0) {
        setName(suggestCertName(next[0]));
      }
      return next;
    });
    setDomainDraft('');
  };

  const toggleNode = (nodeId: string) => {
    setSelectedNodes((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
    );
  };

  const submit = async (issueNow: boolean): Promise<boolean> => {
    const pendingParts = domainDraft
      .split(/[\s,;\n]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const finalDomains = [...domains];
    for (const p of pendingParts) {
      if (!finalDomains.includes(p)) finalDomains.push(p);
    }
    const finalName = name.trim() || (finalDomains[0] ? suggestCertName(finalDomains[0]) : '');

    if (!finalName || finalDomains.length === 0) {
      notify('err', t('certs.nameDomainReq'));
      return false;
    }

    setSaving(true);
    try {
      if (cert) {
        await api.updateCertificate(cert.id, {
          name: finalName,
          domains: finalDomains,
          provider_id: providerId,
          environment,
          auto_renew: autoRenew,
          renew_before_days: renewDays,
          node_ids: selectedNodes,
        });
        setDomains(finalDomains);
        setDomainDraft('');
        setName(finalName);
        notify('ok', t('certs.updatedToast', { name: finalName }));
        await onSaved(cert.id);
        return true;
      } else {
        const created = await api.createCertificate({
          name: finalName,
          domains: finalDomains,
          provider_id: providerId,
          environment,
          auto_renew: autoRenew,
          renew_before_days: renewDays,
          node_ids: selectedNodes,
          issue_now: issueNow,
        });
        setDomains(finalDomains);
        setDomainDraft('');
        setName(created.name);
        notify(
          'ok',
          issueNow && providerId
            ? t('certs.issuingStarted', { name: created.name })
            : t('certs.createdToast', { name: created.name }),
        );
        await onSaved(created.id);
        return true;
      }
    } catch (e) {
      notify('err', (e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const days = activeCert ? daysUntil(activeCert.not_after) : null;
  const effectiveName = name.trim() || activeCert?.name || 'my-cert';
  const tlsSnippet = activeCert
    ? `tls ${activeCert.cert_path} ${activeCert.key_path}`
    : `tls managed/certs/${effectiveName}.crt managed/certs/${effectiveName}.key`;

  const nodeStateMap = useMemo(() => {
    const m = new Map<string, CertificateRow['node_states'][number]>();
    for (const s of activeCert?.node_states ?? []) m.set(s.node_id, s);
    return m;
  }, [activeCert]);

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      title={activeCert ? activeCert.name : t('certs.newTitle')}
      subtitle={activeCert ? activeCert.cert_path : t('certs.newSub')}
      headerLeading={<CertStatusIcon status={activeCert?.status ?? 'pending'} />}
      headerExtra={
        <div className="flex items-center gap-1.5">
          {activeCert?.environment === 'staging' && (
            <span className="rounded-md border border-amber-400/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Staging
            </span>
          )}
          <span
            className={`inline-flex items-center rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300 transition-all duration-200 ${
              dirty ? 'scale-100 opacity-100' : 'pointer-events-none scale-95 opacity-0'
            }`}
          >
            {t('profiles.unsaved')}
          </span>
        </div>
      }
      footer={
        <>
          <div className="flex items-center gap-2">
            {activeCert && onDelete ? (
              <button type="button" onClick={onDelete} className={btnDangerCls}>
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t('common.delete')}</span>
              </button>
            ) : (
              <button type="button" onClick={requestClose} className={btnGhostCls}>
                {t('common.cancel')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {activeCert ? (
              <>
                {activeCert.has_cert && activeCert.node_ids.length > 0 && onPush && (
                  <button
                    type="button"
                    disabled={actionBusy !== null || activeCert.status === 'issuing'}
                    onClick={async () => {
                      setActionBusy('push');
                      try {
                        await onPush();
                      } finally {
                        setActionBusy(null);
                      }
                    }}
                    className={btnGhostCls}
                  >
                    {actionBusy === 'push' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    <span>{t('certs.pushNow')}</span>
                  </button>
                )}
                {onIssue && (
                  <button
                    type="button"
                    disabled={actionBusy !== null || saving || activeCert.status === 'issuing' || !providerId}
                    onClick={async () => {
                      if (dirty) {
                        const ok = await submit(false);
                        if (!ok) return;
                      }
                      setActionBusy('issue');
                      try {
                        await onIssue();
                      } finally {
                        setActionBusy(null);
                      }
                    }}
                    className={btnGhostCls}
                  >
                    {actionBusy === 'issue' || activeCert.status === 'issuing' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{activeCert.has_cert ? t('certs.renewNow') : t('certs.issueNow')}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving || !dirty}
                  onClick={() => void submit(false)}
                  className={btnPrimaryCls}
                >
                  {saving ? t('common.loading') : t('common.save')}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void submit(false)}
                  className={btnGhostCls}
                >
                  {t('certs.saveDraft')}
                </button>
                <button
                  type="button"
                  disabled={saving || !providerId}
                  onClick={() => void submit(true)}
                  className={btnPrimaryCls}
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  <span>{t('certs.createAndIssue')}</span>
                </button>
              </>
            )}
          </div>
        </>
      }
    >
      <div className="space-y-4">
        {/* Existing certificate telemetry + snippet */}
        {activeCert && (
          <>
            {activeCert.status === 'issuing' && <IssuanceStepper step={activeCert.issue_step} />}

            <div className="grid grid-cols-3 divide-x divide-white/[0.06] rounded-2xl border border-white/[0.06] bg-[#14171d]">
              <div className="px-4 py-3">
                <div className="text-[11px] text-[#7e8599]">{t('certs.statusLabel')}</div>
                <div
                  className={`mt-1 text-xs font-medium ${(STATUS_META[activeCert.status] ?? STATUS_META.pending).badgeText}`}
                >
                  {t((STATUS_META[activeCert.status] ?? STATUS_META.pending).labelKey)}
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="text-[11px] text-[#7e8599]">{t('certs.expiresLabel')}</div>
                <div className="mt-1 text-xs font-medium text-white tabular-nums">
                  {days !== null
                    ? days <= 0
                      ? t('certs.status.expired')
                      : t('certs.daysLeft', { days })
                    : '—'}
                </div>
                {activeCert.not_after && (
                  <div className="mt-0.5 text-[10px] text-[#6f7688]">
                    {formatShortDate(activeCert.not_after, locale)}
                  </div>
                )}
              </div>
              <div className="px-4 py-3">
                <div className="text-[11px] text-[#7e8599]">{t('certs.issuerLabel')}</div>
                <div className="mt-1 truncate text-xs font-medium text-white">
                  {activeCert.issuer ?? '—'}
                </div>
                {activeCert.last_issued_at && (
                  <div className="mt-0.5 text-[10px] text-[#6f7688]">
                    {formatRelativeTime(activeCert.last_issued_at, locale)}
                  </div>
                )}
              </div>
            </div>

            {activeCert.last_error && (
              <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/25 bg-rose-500/[0.08] px-4 py-3 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                <div className="min-w-0 break-words leading-relaxed">{activeCert.last_error}</div>
              </div>
            )}

            <div className="rounded-2xl border border-white/[0.06] bg-[#14171d] px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[#7e8599]">
                  {t('certs.raddySnippetLabel')}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (copyText(tlsSnippet)) {
                      setCopiedSnippet(true);
                      notify('ok', t('certs.tlsCopied'));
                      setTimeout(() => setCopiedSnippet(false), 1500);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-[#9aa1b2] transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  {copiedSnippet ? (
                    <Check className="h-3 w-3 text-emerald-300" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedSnippet ? t('common.copied') : t('common.copy')}</span>
                </button>
              </div>
              <div className="code-font mt-1.5 overflow-x-auto rounded-xl border border-white/[0.05] bg-[#101319] px-3 py-2 text-[11.5px] text-indigo-200/90">
                {tlsSnippet}
              </div>
            </div>
          </>
        )}

        {/* Identity & Domains Card */}
        <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#14171d] p-4">
          <label className="block space-y-1.5">
            <span className="block text-[11px] font-medium text-[#8c93a6]">
              {t('certs.nameLabel')}
            </span>
            <input
              value={name}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
              placeholder={t('certs.namePlaceholder')}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              className={fieldCls}
            />
          </label>

          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[#8c93a6]">
              {t('certs.domainsLabel')}
            </span>
            <div className="rounded-xl border border-white/[0.07] bg-[#0f1218] px-2.5 py-2 transition-colors focus-within:border-indigo-400/55 focus-within:ring-2 focus-within:ring-indigo-500/15">
              {domains.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {domains.map((d) => (
                    <span
                      key={d}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/20 bg-indigo-500/12 px-2 py-0.5 text-xs text-indigo-200"
                    >
                      <Globe className="h-3 w-3 text-indigo-300/80" />
                      <span>{d}</span>
                      <button
                        type="button"
                        onClick={() => setDomains((prev) => prev.filter((x) => x !== d))}
                        className="ml-0.5 text-indigo-300/70 hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <input
                value={domainDraft}
                onChange={(e) => setDomainDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',' || e.key === ' ') {
                    e.preventDefault();
                    commitDomainTokens(domainDraft);
                  } else if (e.key === 'Backspace' && !domainDraft && domains.length > 0) {
                    setDomains((prev) => prev.slice(0, -1));
                  }
                }}
                onBlur={() => {
                  if (domainDraft.trim()) commitDomainTokens(domainDraft);
                }}
                placeholder={t('certs.domainsPlaceholder')}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                className="w-full bg-transparent text-xs text-white placeholder:text-[#5c6378] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* ACME Provider & Environment Card */}
        <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#14171d] p-4">
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[#8c93a6]">
              {t('certs.providerLabel')}
            </span>
            {providers.length === 0 ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/20 bg-amber-500/[0.06] px-3.5 py-2.5">
                <span className="text-xs text-amber-200/90">{t('certs.noProviderHint')}</span>
                <button type="button" onClick={onOpenProviders} className={btnGhostCls}>
                  <Cloud className="h-3 w-3" />
                  <span>{t('certs.addProviderInline')}</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {providers.map((p) => {
                  const active = providerId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setProviderId(p.id)}
                      className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
                        active
                          ? 'border-indigo-400/40 bg-indigo-500/12 text-white'
                          : 'border-white/[0.06] bg-white/[0.02] text-[#9aa1b2] hover:border-white/[0.12] hover:text-white'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                          active
                            ? 'border-indigo-400/30 bg-indigo-500/20 text-indigo-200'
                            : 'border-white/[0.06] bg-white/[0.03] text-amber-300/80'
                        }`}
                      >
                        <Cloud className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium">{p.name}</div>
                        <div className="truncate text-[10.5px] text-[#6f7688]">{p.token_hint}</div>
                      </div>
                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[#8c93a6]">
              {t('certs.envLabel')}
            </span>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  {
                    id: 'production' as const,
                    label: t('certs.envProd'),
                    desc: t('certs.envProdDesc'),
                  },
                  {
                    id: 'staging' as const,
                    label: t('certs.envStaging'),
                    desc: t('certs.envStagingDesc'),
                  },
                ] as const
              ).map((opt) => {
                const active = environment === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setEnvironment(opt.id)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-all ${
                      active
                        ? opt.id === 'staging'
                          ? 'border-amber-400/35 bg-amber-500/10 text-white'
                          : 'border-indigo-400/40 bg-indigo-500/12 text-white'
                        : 'border-white/[0.06] bg-white/[0.02] text-[#9aa1b2] hover:border-white/[0.12] hover:text-white'
                    }`}
                  >
                    <div className="text-xs font-medium">{opt.label}</div>
                    <div className="mt-0.5 text-[11px] text-[#7e8599]">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auto-renew toggle + window */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0f1218] px-3.5 py-2.5">
            <div className="flex items-center gap-3">
              <ToggleSwitch checked={autoRenew} onChange={setAutoRenew} />
              <div>
                <div className="text-xs font-medium text-white">{t('certs.autoRenewTitle')}</div>
                <div className="text-[11px] text-[#7e8599]">{t('certs.autoRenewDesc')}</div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-[#9aa1b2]">
              <input
                type="number"
                min={1}
                max={60}
                disabled={!autoRenew}
                value={renewDays}
                onChange={(e) =>
                  setRenewDays(Math.max(1, Math.min(60, Number(e.target.value) || 30)))
                }
                className="w-14 rounded-lg border border-white/[0.08] bg-[#171a21] px-2 py-1 text-center text-xs text-white tabular-nums focus:border-indigo-400/40 focus:outline-none disabled:opacity-40"
              />
              <span className="text-[11px] text-[#7e8599]">{t('certs.daysBefore')}</span>
            </div>
          </div>
        </div>

        {/* Target Nodes Delivery Card */}
        <div className="rounded-2xl border border-white/[0.06] bg-[#14171d] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-white">{t('certs.targetNodesLabel')}</div>
              <div className="mt-0.5 text-[11px] text-[#7e8599]">{t('certs.targetNodesHint')}</div>
            </div>
            <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-[#9aa1b2] tabular-nums">
              {selectedNodes.length}/{nodes.length}
            </span>
          </div>

          {nodes.length === 0 ? (
            <p className="mt-3 text-xs text-[#6f7688]">{t('certs.noNodesAvailable')}</p>
          ) : (
            <div className="mt-3 space-y-1.5">
              {nodes.map((node) => {
                const checked = selectedNodes.includes(node.id);
                const state = nodeStateMap.get(node.id);
                const flag = regionFlag(node.region);
                return (
                  <div key={node.id} className="space-y-1">
                    <button
                      type="button"
                      onClick={() => toggleNode(node.id)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
                        checked
                          ? 'border-indigo-400/30 bg-indigo-500/[0.08]'
                          : 'border-white/[0.05] bg-white/[0.015] hover:border-white/[0.1] hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-colors ${
                            checked
                              ? 'border-indigo-400 bg-indigo-500 text-white'
                              : 'border-white/15 bg-transparent'
                          }`}
                        >
                          {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                        </span>
                        <StatusDot status={node.status} />
                        {flag && <span className="text-sm leading-none">{flag}</span>}
                        <span className="truncate text-xs font-medium text-white">{node.name}</span>
                      </div>

                      {checked && activeCert?.has_cert && (
                        <span
                          title={state?.last_push_error ?? undefined}
                          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${
                            state?.last_push_error
                              ? 'bg-rose-500/15 text-rose-300'
                              : state?.synced
                                ? 'bg-emerald-500/12 text-emerald-300'
                                : 'bg-amber-500/12 text-amber-300'
                          }`}
                        >
                          {state?.last_push_error
                            ? t('certs.pushFailedLabel')
                            : state?.synced
                              ? t('certs.syncedLabel')
                              : t('certs.pendingPushLabel')}
                        </span>
                      )}
                    </button>
                    {checked && state?.last_push_error && (
                      <div className="rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-3 py-1.5 text-[11px] text-rose-200/90 break-words">
                        {state.last_push_error}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}

function DnsProvidersDrawer({
  open,
  providers,
  onClose,
  onRefresh,
  onConfirm,
  notify,
}: {
  open: boolean;
  providers: AcmeProviderRow[];
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t } = useI18n();
  const [editingProvider, setEditingProvider] = useState<AcmeProviderRow | null>(null);
  const [name, setName] = useState('Cloudflare');
  const [apiToken, setApiToken] = useState('');
  const [email, setEmail] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [verifyResult, setVerifyResult] = useState<TokenVerifyResult | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [savedVerify, setSavedVerify] = useState<
    Record<string, { ok: boolean; text: string; zones?: string[] }>
  >({});

  const startEdit = (p: AcmeProviderRow) => {
    setEditingProvider(p);
    setName(p.name);
    setEmail(p.email);
    setApiToken('');
    setShowToken(false);
    setVerifyResult(null);
    setVerifyError(null);
  };

  const resetForm = () => {
    setEditingProvider(null);
    setName('Cloudflare');
    setApiToken('');
    setEmail('');
    setShowToken(false);
    setVerifyResult(null);
    setVerifyError(null);
  };

  const handleTestSaved = async (provider: AcmeProviderRow) => {
    setTestingId(provider.id);
    try {
      const res = await api.verifySavedAcmeProvider(provider.id);
      setSavedVerify((prev) => ({
        ...prev,
        [provider.id]: {
          ok: true,
          text: t('certs.tokenValid', { count: res.zone_count }),
          zones: res.zones,
        },
      }));
    } catch (e) {
      setSavedVerify((prev) => ({
        ...prev,
        [provider.id]: { ok: false, text: (e as Error).message },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleTest = async () => {
    if (!apiToken.trim()) return;
    setTesting(true);
    setVerifyResult(null);
    setVerifyError(null);
    try {
      const res = await api.verifyCloudflareToken(apiToken.trim());
      setVerifyResult(res);
    } catch (e) {
      setVerifyError((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!name.trim()) return;
    if (!editingProvider && !apiToken.trim()) return;
    setSaving(true);
    try {
      if (editingProvider) {
        const updated = await api.updateAcmeProvider(editingProvider.id, {
          name: name.trim(),
          email: email.trim(),
          ...(apiToken.trim() ? { api_token: apiToken.trim() } : {}),
        });
        notify('ok', t('certs.providerUpdated', { name: updated.name }));
        resetForm();
      } else {
        const created = await api.createAcmeProvider({
          name: name.trim(),
          email: email.trim(),
          api_token: apiToken.trim(),
        });
        notify('ok', t('certs.providerSaved', { name: created.name }));
        resetForm();
      }
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      zIndexClass="z-[55]"
      title={t('certs.providersTitle')}
      subtitle={t('certs.providersSub')}
      headerLeading={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-500/10 text-amber-300">
          <Cloud className="h-4 w-4" />
        </span>
      }
      footer={
        <div className="flex w-full justify-end">
          <button type="button" onClick={onClose} className={btnGhostCls}>
            {t('common.done')}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Existing providers */}
        <div className="rounded-2xl border border-white/[0.06] bg-[#14171d] p-4">
          {providers.length === 0 ? (
            <div className="py-4 text-center text-xs text-[#6f7688]">
              {t('certs.noProvidersYet')}
            </div>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {providers.map((p) => {
                const check = savedVerify[p.id];
                return (
                  <div key={p.id} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-500/10 text-amber-300">
                          <Cloud className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-medium text-white">
                              {p.name}
                            </span>
                            <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#8c93a6] tabular-nums">
                              {p.token_hint}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#6f7688]">
                            Cloudflare{p.email ? ` · ${p.email}` : ''} ·{' '}
                            {t('certs.certsCountShort', { count: p.cert_count })}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={testingId === p.id}
                          onClick={() => void handleTestSaved(p)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.07] bg-white/[0.03] px-2.5 text-[11px] font-medium text-[#b5bccb] transition-colors hover:border-white/[0.14] hover:bg-white/[0.07] hover:text-white disabled:opacity-50"
                        >
                          {testingId === p.id && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>{t('certs.testToken')}</span>
                        </button>
                        <IconBtn
                          size="sm"
                          title={t('common.edit')}
                          onClick={() => startEdit(p)}
                          icon={<Pencil className="h-3.5 w-3.5" />}
                        />
                        <IconBtn
                          size="sm"
                          title={t('common.delete')}
                          onClick={() =>
                            onConfirm({
                              title: t('certs.deleteProviderTitle', { name: p.name }),
                              description: t('certs.deleteProviderDesc'),
                              confirmLabel: t('common.delete'),
                              danger: true,
                              onConfirm: async () => {
                                await api.deleteAcmeProvider(p.id);
                                if (editingProvider?.id === p.id) resetForm();
                                notify('ok', t('certs.providerDeleted', { name: p.name }));
                                await onRefresh();
                              },
                            })
                          }
                          icon={<Trash2 className="h-3.5 w-3.5 text-rose-300/80" />}
                        />
                      </div>
                    </div>
                    {check && (
                      <div
                        className={`mt-2 rounded-xl border px-3 py-1.5 text-[11px] ${
                          check.ok
                            ? 'border-emerald-400/20 bg-emerald-500/[0.08] text-emerald-200'
                            : 'border-rose-400/20 bg-rose-500/[0.08] text-rose-200'
                        }`}
                      >
                        <div className="font-medium">{check.text}</div>
                        {check.zones && check.zones.length > 0 && (
                          <div className="mt-0.5 truncate text-[10.5px] opacity-80">
                            {check.zones.slice(0, 8).join(', ')}
                            {check.zones.length > 8 ? '…' : ''}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Add / Edit Cloudflare token card */}
        <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#14171d] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-white">
              <KeyRound className="h-3.5 w-3.5 text-amber-300" />
              <span>
                {editingProvider
                  ? t('certs.editCfTitle', { name: editingProvider.name })
                  : t('certs.addCfTitle')}
              </span>
            </div>
            {editingProvider && (
              <button
                type="button"
                onClick={resetForm}
                className="text-[11px] text-[#7e8599] transition-colors hover:text-white"
              >
                {t('common.cancel')}
              </button>
            )}
          </div>

          <label className="block space-y-1.5">
            <span className="block text-[11px] font-medium text-[#8c93a6]">
              {t('certs.nameLabel')}
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('certs.cfNamePlaceholder')}
              spellCheck={false}
              className={fieldCls}
            />
          </label>

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px] font-medium text-[#8c93a6]">
                {t('certs.cfTokenLabel')}
              </span>
              <span className="text-[10.5px] text-[#6f7688]">
                {editingProvider ? t('certs.cfTokenKeepHint') : t('certs.cfTokenHint')}
              </span>
            </div>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                value={apiToken}
                onChange={(e) => {
                  setApiToken(e.target.value);
                  setVerifyResult(null);
                  setVerifyError(null);
                }}
                placeholder={
                  editingProvider ? editingProvider.token_hint : 'Cloudflare API Token'
                }
                spellCheck={false}
                autoComplete="off"
                className={`${fieldCls} pr-9`}
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#6f7688] hover:text-white"
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="block text-[11px] font-medium text-[#8c93a6]">
              {t('certs.cfEmailLabel')}
            </span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('certs.cfEmailPlaceholder')}
              spellCheck={false}
              className={fieldCls}
            />
          </label>

          {verifyResult && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-300" />
              <div className="min-w-0">
                <div className="font-medium">
                  {t('certs.tokenValid', { count: verifyResult.zone_count })}
                </div>
                {verifyResult.zones.length > 0 && (
                  <div className="mt-0.5 truncate text-[11px] text-emerald-200/75">
                    {verifyResult.zones.slice(0, 5).join(', ')}
                    {verifyResult.zone_count > 5 ? '…' : ''}
                  </div>
                )}
              </div>
            </div>
          )}

          {verifyError && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
              <div className="min-w-0 break-words">{verifyError}</div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={testing || !apiToken.trim()}
              onClick={() => void handleTest()}
              className={btnGhostCls}
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{testing ? t('certs.testingToken') : t('certs.testToken')}</span>
            </button>
            <button
              type="button"
              disabled={saving || !name.trim() || (!editingProvider && !apiToken.trim())}
              onClick={() => void handleSave()}
              className={btnPrimaryCls}
            >
              {saving ? t('common.loading') : t('common.save')}
            </button>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
