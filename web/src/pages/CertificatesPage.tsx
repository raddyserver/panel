import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  type AcmeProviderRow,
  type CertificateIssueStep,
  type CertificateMode,
  type CertificateRow,
  type CertificateStatus,
  type NodeRow,
  type TokenVerifyResult,
} from '../api';
import {
  DirtyBadge,
  Drawer,
  DrawerTabs,
  EmptyState,
  IconBtn,
  OverflowMenu,
  PageHeader,
  SearchInput,
  StatusDot,
  ToggleSwitch,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  inputCls,
  regionFlag,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n, type TranslationKey } from '../i18n';

type CertDrawerTab = 'overview' | 'settings';

const ISSUE_STEPS: Array<{ id: CertificateIssueStep; labelKey: TranslationKey }> = [
  { id: 'acme_order', labelKey: 'certs.step.acme_order' },
  { id: 'dns_txt', labelKey: 'certs.step.dns_txt' },
  { id: 'dns_wait', labelKey: 'certs.step.dns_wait' },
  { id: 'finalizing', labelKey: 'certs.step.finalizing' },
  { id: 'pushing', labelKey: 'certs.step.pushing' },
];

function statusDotClass(status: CertificateStatus): string {
  switch (status) {
    case 'valid':
      return 'bg-emerald-400';
    case 'issuing':
      return 'bg-indigo-400 animate-pulse';
    case 'expiring':
      return 'bg-amber-400';
    case 'expired':
    case 'error':
      return 'bg-rose-400';
    default:
      return 'bg-[#5c6378]';
  }
}

function issueStepLabel(
  step: CertificateIssueStep | null | undefined,
  t: (k: TranslationKey) => string,
): string {
  const found = ISSUE_STEPS.find((s) => s.id === step);
  return found ? `${t(found.labelKey)}...` : t('certs.status.issuing');
}

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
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
  return (
    domain
      .trim()
      .toLowerCase()
      .replace(/^\*\./, 'wildcard-')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'self-signed'
  );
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
  const { t, locale } = useI18n();
  const [search, setSearch] = useState('');
  const [editingCertId, setEditingCertId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [providersOpen, setProvidersOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return certificates;
    return certificates.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.domains.some((d) => d.toLowerCase().includes(q)) ||
        (c.issuer?.toLowerCase().includes(q) ?? false),
    );
  }, [certificates, search]);

  const handleCopyTls = (cert: CertificateRow) => {
    const snippet = `tls ${cert.cert_path} ${cert.key_path}`;
    if (copyText(snippet)) {
      setCopiedId(cert.id);
      notify('ok', t('certs.tlsCopied'));
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedId((cur) => (cur === cert.id ? null : cur));
      }, 1500);
    }
  };

  const handleIssue = async (cert: CertificateRow) => {
    try {
      const res = await api.issueCertificate(cert.id);
      notify(
        'ok',
        cert.mode === 'self_signed' || res.status === 'valid'
          ? t('certs.issuedInstantToast', { name: cert.name })
          : t('certs.issuingStarted', { name: cert.name }),
      );
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
    }
  };

  const handlePush = async (cert: CertificateRow) => {
    try {
      const res = await api.pushCertificate(cert.id);
      const okCount = res.results.filter((r) => r.ok).length;
      const total = res.results.length;
      notify(okCount === total ? 'ok' : 'err', t('certs.pushDone', { ok: okCount, total }));
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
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
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title={t('certs.title')}
        actions={
          <>
            <button type="button" onClick={() => setProvidersOpen(true)} className={btnGhostCls}>
              <span>{t('certs.providersBtn')}</span>
              {providers.length > 0 ? (
                <span className="text-[11px] text-[#7e8599] tabular-nums">{providers.length}</span>
              ) : (
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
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
        <EmptyState
          title={t('certs.emptyTitle')}
          description={t('certs.emptyDesc')}
          action={
            providers.length === 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className={btnPrimaryCls}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t('certs.issueBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setProvidersOpen(true)}
                  className={btnGhostCls}
                >
                  {t('certs.connectCfCta')}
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
            )
          }
        />
      ) : (
        <>
          {certificates.length > 3 && (
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={t('certs.searchPlaceholder')}
              className="w-full sm:w-72"
            />
          )}

          {filtered.length === 0 ? (
            <EmptyState title={t('certs.notFoundTitle')} description={t('certs.notFoundDesc')} />
          ) : (
            <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
              <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1.7fr)_minmax(0,1.2fr)_minmax(0,0.6fr)_auto] items-center gap-4 border-b border-white/[0.06] px-5 py-3 text-xs font-medium text-[#7e8599] md:grid">
                <span>{t('certs.colCert')}</span>
                <span>{t('certs.colDomains')}</span>
                <span>{t('certs.colExpiry')}</span>
                <span>{t('certs.colNodes')}</span>
                <span className="w-9" />
              </div>

              <div className="divide-y divide-white/[0.05]">
                {filtered.map((cert) => {
                  const days = daysUntil(cert.not_after);
                  const failedCount = cert.node_states.filter((s) => s.last_push_error).length;
                  const totalNodes = cert.node_ids.length;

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
                      className="group grid cursor-pointer grid-cols-1 items-center gap-2.5 px-5 py-3.5 text-xs transition-colors hover:bg-white/[0.025] focus:outline-none focus-visible:bg-indigo-500/[0.08] md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.7fr)_minmax(0,1.2fr)_minmax(0,0.6fr)_auto] md:gap-4"
                    >
                      {/* Name + tiny status dot */}
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(cert.status)}`}
                        />
                        <span className="truncate text-[13px] font-medium text-[#f3f4f6]">
                          {cert.name}
                        </span>
                        {cert.mode === 'self_signed' ? (
                          <span className="shrink-0 rounded-md border border-indigo-400/25 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                            {t('certs.selfSignedBadge')}
                          </span>
                        ) : (
                          cert.environment === 'staging' && (
                            <span className="shrink-0 text-[10.5px] text-amber-300/80">
                              staging
                            </span>
                          )
                        )}
                      </div>

                      {/* Plain domains list */}
                      <div className="min-w-0 truncate text-[#98a0b4]">
                        {cert.domains.join(', ')}
                      </div>

                      {/* Validity */}
                      <div className="min-w-0 tabular-nums">
                        {cert.status === 'issuing' ? (
                          <span className="inline-flex items-center gap-1.5 text-indigo-300">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span className="truncate">{issueStepLabel(cert.issue_step, t)}</span>
                          </span>
                        ) : cert.last_error ? (
                          <span title={cert.last_error} className="truncate text-rose-300">
                            {t('certs.status.error')}
                          </span>
                        ) : days !== null ? (
                          <span className="flex items-center gap-1.5">
                            <span
                              className={
                                days <= 0
                                  ? 'font-medium text-rose-300'
                                  : days <= cert.renew_before_days
                                    ? 'font-medium text-amber-300'
                                    : 'text-[#d8dce6]'
                              }
                            >
                              {days <= 0 ? t('certs.status.expired') : t('certs.daysLeft', { days })}
                            </span>
                            {cert.not_after && (
                              <span className="hidden text-[#697084] xl:inline">
                                · {formatShortDate(cert.not_after, locale)}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-[#697084]">{t('certs.notIssued')}</span>
                        )}
                      </div>

                      {/* Nodes: single clean number */}
                      <div className="tabular-nums">
                        <span
                          className={
                            failedCount > 0
                              ? 'font-medium text-rose-300'
                              : totalNodes > 0
                                ? 'text-[#d8dce6]'
                                : 'text-[#5c6378]'
                          }
                        >
                          {totalNodes}
                        </span>
                      </div>

                      {/* Quiet copy action */}
                      <div
                        className="flex w-9 items-center justify-end"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <IconBtn
                          size="sm"
                          title={t('certs.copyTls')}
                          onClick={() => handleCopyTls(cert)}
                          icon={
                            copiedId === cert.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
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

      {/* Certificate Drawer (matches EditNodeModal architecture & polish) */}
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

      {/* DNS Providers Drawer */}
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

function IssuanceProgress({ step }: { step: CertificateIssueStep | null }) {
  const { t } = useI18n();
  const activeIdx = Math.max(
    0,
    ISSUE_STEPS.findIndex((s) => s.id === (step ?? 'acme_order')),
  );

  return (
    <div className="space-y-2.5 rounded-2xl border border-indigo-400/20 bg-indigo-500/[0.06] p-4">
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-2 font-medium text-indigo-200">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
          <span>{issueStepLabel(step, t)}</span>
        </span>
        <span className="text-[11px] text-[#7e8599] tabular-nums">
          {activeIdx + 1} / {ISSUE_STEPS.length}
        </span>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {ISSUE_STEPS.map((s, idx) => {
          const done = idx < activeIdx;
          const current = idx === activeIdx;
          return (
            <div key={s.id} className="min-w-0">
              <div
                className={`h-1 rounded-full transition-colors ${
                  done
                    ? 'bg-emerald-400/80'
                    : current
                      ? 'animate-pulse bg-indigo-400'
                      : 'bg-white/[0.08]'
                }`}
              />
              <div
                className={`mt-1.5 truncate text-[10.5px] ${
                  done ? 'text-[#98a0b4]' : current ? 'text-white' : 'text-[#52586a]'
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
  const [cachedCert, setCachedCert] = useState<CertificateRow | null>(cert);
  useEffect(() => {
    if (open) setCachedCert(cert);
  }, [open, cert]);
  const activeCert = open ? cert : cachedCert;

  const [tab, setTab] = useState<CertDrawerTab>('overview');

  const [name, setName] = useState(activeCert?.name ?? '');
  const [nameTouched, setNameTouched] = useState(Boolean(activeCert));
  const [mode, setMode] = useState<CertificateMode>(
    activeCert?.mode ?? (providers.length > 0 ? 'acme' : 'self_signed'),
  );
  const [domains, setDomains] = useState<string[]>(activeCert?.domains ?? []);
  const [domainDraft, setDomainDraft] = useState('');
  const [providerId, setProviderId] = useState<string | null>(
    activeCert ? activeCert.provider_id : (providers[0]?.id ?? null),
  );
  const [environment, setEnvironment] = useState<'production' | 'staging'>(
    activeCert?.environment ?? 'production',
  );
  const [validityDaysInput, setValidityDaysInput] = useState(
    String(activeCert?.validity_days ?? 365),
  );
  const [autoRenew, setAutoRenew] = useState(activeCert?.auto_renew ?? true);
  const [renewDaysInput, setRenewDaysInput] = useState(
    String(activeCert?.renew_before_days ?? 30),
  );
  const [selectedNodes, setSelectedNodes] = useState<string[]>(activeCert?.node_ids ?? []);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState<'issue' | 'push' | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const copiedSnippetTimerRef = useRef<number | null>(null);
  const providerClearedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (copiedSnippetTimerRef.current !== null) {
        window.clearTimeout(copiedSnippetTimerRef.current);
      }
    };
  }, []);

  const hydratedKeyRef = useRef<string | null>(null);
  const targetKey = open ? (cert?.id ?? '__new__') : null;

  useEffect(() => {
    if (!targetKey) {
      hydratedKeyRef.current = null;
      return;
    }
    if (hydratedKeyRef.current === targetKey) return;
    hydratedKeyRef.current = targetKey;
    providerClearedRef.current = false;
    setTab('overview');
    setName(cert?.name ?? '');
    setNameTouched(Boolean(cert));
    setMode(cert?.mode ?? (providers.length > 0 ? 'acme' : 'self_signed'));
    setDomains(cert?.domains ?? []);
    setDomainDraft('');
    setProviderId(cert ? cert.provider_id : (providers[0]?.id ?? null));
    setEnvironment(cert?.environment ?? 'production');
    setValidityDaysInput(String(cert?.validity_days ?? 365));
    setAutoRenew(cert?.auto_renew ?? true);
    setRenewDaysInput(String(cert?.renew_before_days ?? 30));
    setSelectedNodes(cert?.node_ids ?? []);
    setCopiedSnippet(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  useEffect(() => {
    if (open && !cert && !providerId && !providerClearedRef.current && providers.length > 0) {
      setProviderId(providers[0].id);
    }
  }, [open, cert, providers, providerId]);

  const parsedValidityDays = (() => {
    const n = Number(validityDaysInput.trim());
    if (!Number.isFinite(n) || validityDaysInput.trim() === '') return 365;
    return Math.max(1, Math.min(36500, Math.round(n)));
  })();

  const maxRenewDays =
    mode === 'self_signed' ? Math.max(1, Math.min(365, parsedValidityDays - 1)) : 60;

  const parsedRenewDays = (() => {
    const n = Number(renewDaysInput.trim());
    if (!Number.isFinite(n) || renewDaysInput.trim() === '') {
      return Math.min(30, maxRenewDays);
    }
    return Math.max(1, Math.min(maxRenewDays, Math.round(n)));
  })();

  const dirty = useMemo(() => {
    if (!open) return false;
    if (!cert) return Boolean(name.trim() || domains.length > 0 || domainDraft.trim());
    const origNodes = [...cert.node_ids].sort().join(',');
    const curNodes = [...selectedNodes].sort().join(',');
    const origMode: CertificateMode = cert.mode ?? 'acme';
    const effectiveProvider = mode === 'self_signed' ? null : providerId;
    return (
      name.trim() !== cert.name ||
      mode !== origMode ||
      domains.join(',') !== cert.domains.join(',') ||
      domainDraft.trim().length > 0 ||
      effectiveProvider !== cert.provider_id ||
      (mode === 'acme' && environment !== cert.environment) ||
      (mode === 'self_signed' && parsedValidityDays !== (cert.validity_days ?? 365)) ||
      autoRenew !== cert.auto_renew ||
      parsedRenewDays !== cert.renew_before_days ||
      curNodes !== origNodes
    );
  }, [
    open,
    cert,
    name,
    mode,
    domains,
    domainDraft,
    providerId,
    environment,
    parsedValidityDays,
    autoRenew,
    parsedRenewDays,
    selectedNodes,
  ]);

  const requestClose = () => {
    if (dirty) {
      onConfirm({
        title: t('certs.discardTitle'),
        description: t('certs.discardDesc', {
          name: name.trim() || activeCert?.name || t('certs.newTitle'),
        }),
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
          mode,
          validity_days: parsedValidityDays,
          provider_id: mode === 'self_signed' ? null : providerId,
          environment,
          auto_renew: autoRenew,
          renew_before_days: parsedRenewDays,
          node_ids: selectedNodes,
        });
        setDomains(finalDomains);
        setDomainDraft('');
        setName(finalName);
        setValidityDaysInput(String(parsedValidityDays));
        setRenewDaysInput(String(parsedRenewDays));
        notify('ok', t('certs.updatedToast', { name: finalName }));
        await onSaved(cert.id);
        return true;
      } else {
        const effectiveProvider = mode === 'self_signed' ? null : providerId;
        const created = await api.createCertificate({
          name: finalName,
          domains: finalDomains,
          mode,
          validity_days: parsedValidityDays,
          provider_id: effectiveProvider,
          environment,
          auto_renew: autoRenew,
          renew_before_days: parsedRenewDays,
          node_ids: selectedNodes,
          issue_now: issueNow,
        });
        setDomains(finalDomains);
        setDomainDraft('');
        setName(created.name);
        notify(
          'ok',
          issueNow && mode === 'self_signed'
            ? t('certs.issuedInstantToast', { name: created.name })
            : issueNow && effectiveProvider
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
  const tlsSnippet = `tls managed/certs/${effectiveName}.crt managed/certs/${effectiveName}.key`;

  const nodeStateMap = useMemo(() => {
    const m = new Map<string, CertificateRow['node_states'][number]>();
    for (const s of activeCert?.node_states ?? []) m.set(s.node_id, s);
    return m;
  }, [activeCert]);

  const renderFormFields = () => (
    <div className="space-y-4">
      <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-[#7e8599]">{t('certs.modeLabel')}</span>
          <div className="inline-flex rounded-xl border border-white/[0.06] bg-[#0f1218] p-0.5">
            {(
              [
                ['self_signed', t('certs.modeSelfSigned')],
                ['acme', t('certs.modeAcme')],
              ] as const
            ).map(([m, label]) => {
              const active = mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    if (m === 'acme' && !providerId && providers.length > 0) {
                      setProviderId(providers[0].id);
                    }
                  }}
                  className={`rounded-[9px] px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-indigo-500/20 text-indigo-100'
                      : 'text-[#838a9c] hover:text-[#d8dce6]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] text-[#7e8599]">{t('certs.nameLabel')}</label>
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
            className={inputCls}
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[11px] text-[#7e8599]">
            {mode === 'self_signed'
              ? t('certs.domainsSelfSignedLabel')
              : t('certs.domainsLabel')}
          </label>
          <div className="flex min-h-[36px] flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.07] bg-[#0f1218] px-2.5 py-1.5 transition-all duration-150 hover:border-white/[0.12] focus-within:border-indigo-400/55 focus-within:ring-2 focus-within:ring-indigo-500/15">
            {domains.map((d) => (
              <span
                key={d}
                className="inline-flex items-center gap-1 rounded-lg bg-white/[0.06] px-2 py-0.5 text-xs text-[#e5e7eb]"
              >
                <span>{d}</span>
                <button
                  type="button"
                  onClick={() => setDomains((prev) => prev.filter((x) => x !== d))}
                  className="text-[#7e8599] hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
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
              placeholder={
                domains.length === 0
                  ? mode === 'self_signed'
                    ? t('certs.domainsSelfSignedPlaceholder')
                    : t('certs.domainsPlaceholder')
                  : t('certs.addDomainPlaceholder')
              }
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              className="min-w-[120px] flex-1 bg-transparent py-0.5 text-xs text-white placeholder:text-[#5c6378] focus:outline-none"
            />
          </div>
        </div>
      </div>

      <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
        {mode === 'self_signed' ? (
          <>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[#7e8599]">{t('certs.validityLabel')}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {([30, 90, 365, 3650] as const).map((preset) => {
                    const active = parsedValidityDays === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setValidityDaysInput(String(preset));
                          if (preset <= 30 && Number(renewDaysInput) >= preset) {
                            setRenewDaysInput(String(Math.max(1, Math.min(7, preset - 1))));
                          }
                        }}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors ${
                          active
                            ? 'border-indigo-400/40 bg-indigo-500/15 text-white'
                            : 'border-white/[0.06] bg-[#0f1218] text-[#838a9c] hover:border-white/[0.12] hover:text-white'
                        }`}
                      >
                        {preset} {t('certs.validityDaysUnit')}
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-1 text-xs text-[#7e8599]">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={validityDaysInput}
                      onChange={(e) => setValidityDaysInput(e.target.value.replace(/[^\d]/g, ''))}
                      onBlur={() => setValidityDaysInput(String(parsedValidityDays))}
                      className="w-16 rounded-lg border border-white/[0.07] bg-[#0f1218] px-2 py-1 text-center text-xs text-white tabular-nums focus:border-indigo-400/50 focus:outline-none"
                    />
                    <span>{t('certs.validityDaysUnit')}</span>
                  </div>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed text-[#7e8599]">
                {t('certs.selfSignedHint')}
              </p>
            </div>
          </>
        ) : (
          <>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] text-[#7e8599]">{t('certs.providerLabel')}</span>
                <button
                  type="button"
                  onClick={onOpenProviders}
                  className="text-[11px] text-indigo-300 transition-colors hover:text-indigo-200"
                >
                  {providers.length === 0 ? t('certs.addProviderInline') : t('common.edit')}
                </button>
              </div>
              {providers.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenProviders}
                  className="w-full rounded-xl border border-dashed border-white/[0.1] bg-[#0f1218] px-3 py-2 text-left text-xs text-[#838a9c] transition-colors hover:border-white/[0.2] hover:text-white"
                >
                  {t('certs.noProviderHint')}
                </button>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {providers.map((p) => {
                    const active = providerId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          providerClearedRef.current = false;
                          setProviderId(p.id);
                        }}
                        className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs transition-colors ${
                          active
                            ? 'border-indigo-400/40 bg-indigo-500/12 text-white'
                            : 'border-white/[0.06] bg-[#0f1218] text-[#98a0b4] hover:border-white/[0.12] hover:text-white'
                        }`}
                      >
                        <span className="font-medium">{p.name}</span>
                        <span className="text-[10.5px] text-[#697084] tabular-nums">
                          {p.token_hint}
                        </span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      providerClearedRef.current = true;
                      setProviderId(null);
                    }}
                    className={`inline-flex items-center rounded-xl border px-3 py-1.5 text-xs transition-colors ${
                      providerId === null
                        ? 'border-indigo-400/40 bg-indigo-500/12 text-white'
                        : 'border-white/[0.06] bg-[#0f1218] text-[#7e8599] hover:border-white/[0.12] hover:text-white'
                    }`}
                  >
                    {t('certs.noProviderOption')}
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-[#7e8599]">{t('certs.envLabel')}</span>
              <div className="inline-flex rounded-xl border border-white/[0.06] bg-[#0f1218] p-0.5">
                {(['production', 'staging'] as const).map((env) => {
                  const active = environment === env;
                  return (
                    <button
                      key={env}
                      type="button"
                      onClick={() => setEnvironment(env)}
                      className={`rounded-[9px] px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? env === 'staging'
                            ? 'bg-amber-500/15 text-amber-200'
                            : 'bg-white/[0.1] text-white'
                          : 'text-[#838a9c] hover:text-[#d8dce6]'
                      }`}
                    >
                      {env === 'production' ? t('certs.envProd') : t('certs.envStaging')}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.05] pt-3.5">
          <div className="flex items-center gap-2.5">
            <ToggleSwitch checked={autoRenew} onChange={setAutoRenew} />
            <span className="text-xs text-[#eceef2]">{t('certs.autoRenewTitle')}</span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-[#7e8599]">
            <input
              type="text"
              inputMode="numeric"
              disabled={!autoRenew}
              value={renewDaysInput}
              onChange={(e) => setRenewDaysInput(e.target.value.replace(/[^\d]/g, ''))}
              onBlur={() => setRenewDaysInput(String(parsedRenewDays))}
              className="w-12 rounded-lg border border-white/[0.07] bg-[#0f1218] px-2 py-1 text-center text-xs text-white tabular-nums focus:border-indigo-400/50 focus:outline-none disabled:opacity-40"
            />
            <span>{t('certs.daysBefore')}</span>
          </div>
        </div>
      </div>
    </div>
  );

  const renderNodesCard = () => (
    <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-[#eceef2]">
          {t('certs.targetNodesLabel')}{' '}
          <span className="ml-1 text-[11px] font-normal text-[#697084] tabular-nums">
            {selectedNodes.length} / {nodes.length}
          </span>
        </span>
      </div>

      {nodes.length === 0 ? (
        <p className="text-xs text-[#697084]">{t('certs.noNodesAvailable')}</p>
      ) : (
        <div className="space-y-1.5">
          {nodes.map((node) => {
            const checked = selectedNodes.includes(node.id);
            const state = nodeStateMap.get(node.id);
            const flag = regionFlag(node.region);
            return (
              <div key={node.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() => toggleNode(node.id)}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                    checked
                      ? 'border-indigo-400/30 bg-indigo-500/[0.08] text-white'
                      : 'border-white/[0.05] bg-[#0f1218] text-[#98a0b4] hover:border-white/[0.1] hover:text-white'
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
                    <span className="truncate font-medium">{node.name}</span>
                  </div>

                  {checked && activeCert?.has_cert && (
                    <span
                      className={`shrink-0 text-[11px] font-medium ${
                        state?.last_push_error
                          ? 'text-rose-300'
                          : state?.synced
                            ? 'text-emerald-300/90'
                            : 'text-amber-300/90'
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
                  <div className="rounded-lg bg-rose-500/[0.08] px-3 py-1.5 text-[11px] text-rose-200/90 break-words">
                    {state.last_push_error}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      size="md"
      title={activeCert ? activeCert.name : t('certs.newTitle')}
      subtitle={
        activeCert
          ? `${activeCert.domains.join(', ')}${
              activeCert.mode === 'self_signed'
                ? ` · ${t('certs.selfSignedBadge')}`
                : activeCert.environment === 'staging'
                  ? ' · staging'
                  : ''
            }`
          : mode === 'self_signed'
            ? t('certs.modeSelfSignedSub')
            : t('certs.newSub')
      }
      headerLeading={
        activeCert ? (
          <span
            className={`mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full ${statusDotClass(activeCert.status)}`}
          />
        ) : undefined
      }
      headerExtra={<DirtyBadge visible={dirty} label={t('profiles.unsaved')} />}
      headerActions={
        activeCert && onDelete ? (
          <OverflowMenu
            title={t('editNode.more')}
            items={[
              {
                label: t('common.delete'),
                icon: <Trash2 className="h-3.5 w-3.5 text-rose-400" />,
                danger: true,
                onClick: onDelete,
              },
            ]}
          />
        ) : undefined
      }
      headerBottom={
        activeCert ? (
          <DrawerTabs
            value={tab}
            onChange={setTab}
            tabs={[
              { id: 'overview', label: t('editNode.tabOverview') },
              { id: 'settings', label: t('common.settings') },
            ]}
          />
        ) : undefined
      }
      footer={
        activeCert ? (
          <>
            <div>
              {activeCert.has_cert && selectedNodes.length > 0 && onPush && (
                <button
                  type="button"
                  disabled={actionBusy !== null || activeCert.status === 'issuing'}
                  onClick={async () => {
                    setActionBusy('push');
                    try {
                      if (dirty) {
                        const ok = await submit(false);
                        if (!ok) return;
                      }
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
            </div>
            <button
              type="button"
              disabled={saving || !dirty}
              onClick={() => void submit(false)}
              className={btnPrimaryCls}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{t('common.save')}</span>
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={requestClose} className={btnGhostCls}>
              {t('common.cancel')}
            </button>
            <div className="flex items-center gap-2">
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
                disabled={saving || (mode === 'acme' && !providerId)}
                onClick={() => void submit(true)}
                className={btnPrimaryCls}
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t('certs.createAndIssue')}</span>
              </button>
            </div>
          </>
        )
      }
    >
      {/* Existing Certificate: 2 Clean Tabs (Overview | Settings) matching EditNodeModal */}
      {activeCert ? (
        tab === 'overview' ? (
          <div className="animate-page-enter space-y-4">
            {activeCert.status === 'issuing' && (
              <IssuanceProgress step={activeCert.issue_step} />
            )}

            {activeCert.last_error && (
              <div className="rounded-2xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-3 text-xs leading-relaxed text-rose-200 break-words">
                {activeCert.last_error}
              </div>
            )}

            {/* Unified 3-column metrics bar (exact EditNodeModal rhythm) */}
            <div className="grid grid-cols-3 divide-x divide-white/[0.06] rounded-2xl border border-white/[0.06] bg-[#11141c] py-4 tabular-nums">
              <div className="min-w-0 px-4">
                <div className="text-xs text-[#7e8599]">{t('certs.expiresLabel')}</div>
                <div
                  className={`mt-2 truncate text-[15px] font-medium tracking-tight ${
                    days !== null && days <= 0
                      ? 'text-rose-300'
                      : days !== null && days <= activeCert.renew_before_days
                        ? 'text-amber-300'
                        : 'text-white'
                  }`}
                >
                  {days !== null
                    ? days <= 0
                      ? t('certs.status.expired')
                      : `${days}d`
                    : '—'}
                </div>
              </div>
              <div className="min-w-0 px-4">
                <div className="text-xs text-[#7e8599]">{t('certs.issuerLabel')}</div>
                <div
                  title={activeCert.issuer ?? undefined}
                  className="mt-2 truncate text-[15px] font-medium tracking-tight text-white"
                >
                  {activeCert.issuer ?? '—'}
                </div>
              </div>
              <div className="min-w-0 px-4">
                <div className="text-xs text-[#7e8599]">{t('certs.colNodes')}</div>
                <div className="mt-2 text-[15px] font-medium tracking-tight text-white">
                  {selectedNodes.length}
                </div>
              </div>
            </div>

            {/* Raddyfile directive card */}
            <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#eceef2]">{t('certs.raddySnippetLabel')}</span>
                {activeCert.not_after && (
                  <span className="text-[11px] text-[#697084] tabular-nums">
                    {formatShortDate(activeCert.not_after, locale)}
                    {activeCert.last_issued_at
                      ? ` · ${formatRelativeTime(activeCert.last_issued_at, locale)}`
                      : ''}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (copyText(tlsSnippet)) {
                    setCopiedSnippet(true);
                    notify('ok', t('certs.tlsCopied'));
                    if (copiedSnippetTimerRef.current !== null) {
                      window.clearTimeout(copiedSnippetTimerRef.current);
                    }
                    copiedSnippetTimerRef.current = window.setTimeout(() => {
                      copiedSnippetTimerRef.current = null;
                      setCopiedSnippet(false);
                    }, 1500);
                  }
                }}
                className="group flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0f1218] px-3 py-2.5 text-left transition-colors hover:border-white/[0.12]"
              >
                <span className="code-font min-w-0 truncate text-[11.5px] text-[#c7d2fe]">
                  {tlsSnippet}
                </span>
                {copiedSnippet ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0 text-[#697084] group-hover:text-white" />
                )}
              </button>
            </div>

            {/* Target Nodes */}
            {renderNodesCard()}
          </div>
        ) : (
          <div className="animate-page-enter space-y-4">
            {renderFormFields()}

            {onIssue && (
              <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[#eceef2]">
                    {activeCert.has_cert
                      ? t('certs.manualRenewTitle')
                      : t('certs.manualIssueTitle')}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#697084]">
                    {activeCert.last_issued_at
                      ? t('certs.lastIssuedMeta', {
                          time: formatRelativeTime(activeCert.last_issued_at, locale),
                        })
                      : t('certs.notIssued')}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={
                    actionBusy !== null ||
                    activeCert.status === 'issuing' ||
                    (mode === 'acme' && !providerId)
                  }
                  onClick={async () => {
                    setActionBusy('issue');
                    try {
                      if (dirty) {
                        const ok = await submit(false);
                        if (!ok) return;
                      }
                      setTab('overview');
                      await onIssue();
                    } finally {
                      setActionBusy(null);
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-white/[0.09] bg-white/[0.05] px-3.5 py-2 text-xs font-medium text-[#eceef2] transition-colors hover:border-white/[0.16] hover:bg-white/[0.09] hover:text-white disabled:opacity-40"
                >
                  {actionBusy === 'issue' || activeCert.status === 'issuing' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5 text-[#98a0b4]" />
                  )}
                  <span>
                    {activeCert.status === 'issuing'
                      ? t('certs.status.issuing')
                      : activeCert.has_cert
                        ? t('certs.renewNow')
                        : t('certs.issueNow')}
                  </span>
                </button>
              </div>
            )}
          </div>
        )
      ) : (
        /* Creating New Certificate: Clean 2-section form */
        <div className="animate-page-enter space-y-4">
          {renderFormFields()}
          {renderNodesCard()}
        </div>
      )}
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

  const resetForm = () => {
    setEditingProvider(null);
    setName('Cloudflare');
    setApiToken('');
    setEmail('');
    setShowToken(false);
    setVerifyResult(null);
    setVerifyError(null);
  };

  useEffect(() => {
    if (!open) resetForm();
  }, [open]);

  const startEdit = (p: AcmeProviderRow) => {
    setEditingProvider(p);
    setName(p.name);
    setEmail(p.email);
    setApiToken('');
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
      setVerifyResult(await api.verifyCloudflareToken(apiToken.trim()));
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
      size="sm"
      title={t('certs.providersTitle')}
      subtitle={t('certs.providersSub')}
      footer={
        <div className="flex w-full justify-end">
          <button type="button" onClick={onClose} className={btnGhostCls}>
            {t('common.done')}
          </button>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
          {providers.length === 0 ? (
            <p className="py-2 text-center text-xs text-[#697084]">{t('certs.noProvidersYet')}</p>
          ) : (
            <div className="space-y-2.5">
              {providers.map((p) => {
                const check = savedVerify[p.id];
                return (
                  <div key={p.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0f1218] px-3.5 py-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-white">{p.name}</span>
                          <span className="text-[11px] text-[#697084] tabular-nums">
                            {p.token_hint}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#697084]">
                          {p.email ? `${p.email} · ` : ''}
                          {t('certs.certsCountShort', { count: p.cert_count })}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={testingId === p.id}
                          onClick={() => void handleTestSaved(p)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] text-[#98a0b4] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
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
                          danger
                          title={t('common.delete')}
                          onClick={() =>
                            onConfirm({
                              title: t('certs.deleteProviderTitle', { name: p.name }),
                              description: t('certs.deleteProviderDesc'),
                              confirmLabel: t('common.delete'),
                              danger: true,
                              onConfirm: async () => {
                                await api.deleteAcmeProvider(p.id);
                                notify('ok', t('certs.providerDeleted', { name: p.name }));
                                await onRefresh();
                              },
                            })
                          }
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                        />
                      </div>
                    </div>

                    {check && (
                      <div
                        className={`rounded-lg px-3 py-1.5 text-[11px] ${
                          check.ok
                            ? 'bg-emerald-500/[0.08] text-emerald-200'
                            : 'bg-rose-500/[0.08] text-rose-200'
                        }`}
                      >
                        <div>{check.text}</div>
                        {check.zones && check.zones.length > 0 && (
                          <div className="mt-0.5 truncate text-[10.5px] opacity-75">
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

        <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
          <div className="flex items-center justify-between">
            <span className="font-medium text-white">
              {editingProvider
                ? t('certs.editCfTitle', { name: editingProvider.name })
                : t('certs.addCfTitle')}
            </span>
            {editingProvider && (
              <button
                type="button"
                onClick={resetForm}
                className="text-[11px] text-[#7e8599] hover:text-white"
              >
                {t('common.cancel')}
              </button>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#7e8599]">
              {t('certs.nameLabel')}
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('certs.cfNamePlaceholder')}
              spellCheck={false}
              className={inputCls}
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span className="text-[11px] text-[#7e8599]">{t('certs.cfTokenLabel')}</span>
              <span className="text-[10.5px] text-[#5c6378]">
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
                className={`${inputCls} pr-9`}
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#697084] hover:text-white"
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#7e8599]">
              {t('certs.cfEmailLabel')}
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('certs.cfEmailPlaceholder')}
              spellCheck={false}
              className={inputCls}
            />
          </div>

          {verifyResult && (
            <div className="rounded-lg bg-emerald-500/[0.08] px-3 py-2 text-xs text-emerald-200">
              <div>{t('certs.tokenValid', { count: verifyResult.zone_count })}</div>
              {verifyResult.zones.length > 0 && (
                <div className="mt-0.5 truncate text-[11px] opacity-75">
                  {verifyResult.zones.slice(0, 6).join(', ')}
                  {verifyResult.zone_count > 6 ? '…' : ''}
                </div>
              )}
            </div>
          )}

          {verifyError && (
            <div className="rounded-lg bg-rose-500/[0.08] px-3 py-2 text-xs text-rose-200 break-words">
              {verifyError}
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
