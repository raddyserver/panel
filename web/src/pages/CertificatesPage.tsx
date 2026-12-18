import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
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
  IconBtn,
  PageHeader,
  StatusDot,
  ToggleSwitch,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  regionFlag,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n, type TranslationKey } from '../i18n';

const ISSUE_STEPS: Array<{ id: CertificateIssueStep; labelKey: TranslationKey }> = [
  { id: 'acme_order', labelKey: 'certs.step.acme_order' },
  { id: 'dns_txt', labelKey: 'certs.step.dns_txt' },
  { id: 'dns_wait', labelKey: 'certs.step.dns_wait' },
  { id: 'finalizing', labelKey: 'certs.step.finalizing' },
  { id: 'pushing', labelKey: 'certs.step.pushing' },
];

const fieldCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#11141b] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#52586a] transition-colors hover:border-white/[0.12] focus:border-indigo-400/50 focus:outline-none';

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

function statusTextClass(status: CertificateStatus): string {
  switch (status) {
    case 'valid':
      return 'text-emerald-300';
    case 'issuing':
      return 'text-indigo-300';
    case 'expiring':
      return 'text-amber-300';
    case 'expired':
    case 'error':
      return 'text-rose-300';
    default:
      return 'text-[#838a9c]';
  }
}

function statusLabelKey(status: CertificateStatus): TranslationKey {
  switch (status) {
    case 'valid':
      return 'certs.status.valid';
    case 'issuing':
      return 'certs.status.issuing';
    case 'expiring':
      return 'certs.status.expiring';
    case 'expired':
      return 'certs.status.expired';
    case 'error':
      return 'certs.status.error';
    default:
      return 'certs.status.pending';
  }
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
  return domain
    .trim()
    .toLowerCase()
    .replace(/^\*\./, 'wildcard-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [providersOpen, setProvidersOpen] = useState(false);

  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [domains, setDomains] = useState<string[]>([]);
  const [domainDraft, setDomainDraft] = useState('');
  const [providerId, setProviderId] = useState<string | null>(providers[0]?.id ?? null);
  const [environment, setEnvironment] = useState<'production' | 'staging'>('production');
  const [autoRenew, setAutoRenew] = useState(true);
  const [renewDays, setRenewDays] = useState(30);
  const [selectedNodes, setSelectedNodes] = useState<string[]>([]);

  const [busy, setBusy] = useState<'save' | 'issue' | 'push' | null>(null);
  const [copiedTls, setCopiedTls] = useState(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const activeCert = useMemo(() => {
    if (creating) return null;
    if (selectedId) {
      const found = certificates.find((c) => c.id === selectedId);
      if (found) return found;
    }
    return certificates[0] ?? null;
  }, [creating, selectedId, certificates]);

  // Hydrate form when switching selected certificate (preserve edits during 2s background polls)
  const hydratedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (creating) {
      hydratedIdRef.current = '__new__';
      return;
    }
    const targetId = activeCert?.id ?? null;
    if (!targetId) {
      hydratedIdRef.current = null;
      return;
    }
    if (hydratedIdRef.current === targetId) return;
    hydratedIdRef.current = targetId;
    if (!activeCert) return;
    setName(activeCert.name);
    setNameTouched(true);
    setDomains(activeCert.domains);
    setDomainDraft('');
    setProviderId(activeCert.provider_id ?? providers[0]?.id ?? null);
    setEnvironment(activeCert.environment);
    setAutoRenew(activeCert.auto_renew);
    setRenewDays(activeCert.renew_before_days);
    setSelectedNodes(activeCert.node_ids);
    setCopiedTls(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCert?.id, creating]);

  // Auto-pick newly added Cloudflare provider if none selected yet
  useEffect(() => {
    if (!providerId && providers.length > 0) {
      setProviderId(providers[0].id);
    }
  }, [providers, providerId]);

  // Handle external navigation from Command Palette (⌘K)
  useEffect(() => {
    if (!externalOpenCertId) return;
    if (certificates.some((c) => c.id === externalOpenCertId)) {
      setCreating(false);
      setSelectedId(externalOpenCertId);
    }
    onClearExternalCert();
  }, [externalOpenCertId, certificates, onClearExternalCert]);

  const isDirty = useMemo(() => {
    if (creating) {
      return Boolean(name.trim() || domains.length > 0 || domainDraft.trim());
    }
    if (!activeCert) return false;
    const origNodes = [...activeCert.node_ids].sort().join(',');
    const curNodes = [...selectedNodes].sort().join(',');
    return (
      name.trim() !== activeCert.name ||
      domains.join(',') !== activeCert.domains.join(',') ||
      domainDraft.trim().length > 0 ||
      providerId !== activeCert.provider_id ||
      environment !== activeCert.environment ||
      autoRenew !== activeCert.auto_renew ||
      renewDays !== activeCert.renew_before_days ||
      curNodes !== origNodes
    );
  }, [
    creating,
    activeCert,
    name,
    domains,
    domainDraft,
    providerId,
    environment,
    autoRenew,
    renewDays,
    selectedNodes,
  ]);

  const guardDirty = (action: () => void) => {
    if (!isDirty) {
      action();
      return;
    }
    onConfirm({
      title: t('certs.discardTitle'),
      description: t('certs.discardDesc', {
        name: name.trim() || activeCert?.name || t('certs.newTitle'),
      }),
      confirmLabel: t('editNode.discardBtn'),
      danger: true,
      onConfirm: action,
    });
  };

  const startCreate = () => {
    guardDirty(() => {
      setCreating(true);
      setSelectedId(null);
      setName('');
      setNameTouched(false);
      setDomains([]);
      setDomainDraft('');
      setProviderId(providers[0]?.id ?? null);
      setEnvironment('production');
      setAutoRenew(true);
      setRenewDays(30);
      setSelectedNodes([]);
      setTimeout(() => nameInputRef.current?.focus(), 20);
    });
  };

  const selectCert = (id: string) => {
    if (!creating && activeCert?.id === id) return;
    guardDirty(() => {
      setCreating(false);
      setSelectedId(id);
    });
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

  const handleSave = useCallback(
    async (issueNow = false): Promise<boolean> => {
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

      setBusy('save');
      try {
        if (creating || !activeCert) {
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
          setCreating(false);
          hydratedIdRef.current = created.id;
          setSelectedId(created.id);
          setName(created.name);
          setDomains(created.domains);
          setDomainDraft('');
          notify(
            'ok',
            issueNow && providerId
              ? t('certs.issuingStarted', { name: created.name })
              : t('certs.createdToast', { name: created.name }),
          );
          await onRefresh();
          return true;
        } else {
          await api.updateCertificate(activeCert.id, {
            name: finalName,
            domains: finalDomains,
            provider_id: providerId,
            environment,
            auto_renew: autoRenew,
            renew_before_days: renewDays,
            node_ids: selectedNodes,
          });
          setName(finalName);
          setDomains(finalDomains);
          setDomainDraft('');
          notify('ok', t('certs.updatedToast', { name: finalName }));
          await onRefresh();
          return true;
        }
      } catch (e) {
        notify('err', (e as Error).message);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [
      activeCert,
      autoRenew,
      creating,
      domainDraft,
      domains,
      environment,
      name,
      notify,
      onRefresh,
      providerId,
      renewDays,
      selectedNodes,
      t,
    ],
  );

  // ⌘S / Ctrl+S saves changes
  useEffect(() => {
    if (!activeCert && !creating) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!busy && isDirty) void handleSave(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeCert, creating, busy, isDirty, handleSave]);

  const handleIssue = async () => {
    if (!activeCert) return;
    if (isDirty) {
      const ok = await handleSave(false);
      if (!ok) return;
    }
    setBusy('issue');
    try {
      await api.issueCertificate(activeCert.id);
      notify('ok', t('certs.issuingStarted', { name: activeCert.name }));
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const handlePush = async () => {
    if (!activeCert) return;
    if (isDirty) {
      const ok = await handleSave(false);
      if (!ok) return;
    }
    setBusy('push');
    try {
      const res = await api.pushCertificate(activeCert.id);
      const okCount = res.results.filter((r) => r.ok).length;
      const total = res.results.length;
      notify(okCount === total ? 'ok' : 'err', t('certs.pushDone', { ok: okCount, total }));
      await onRefresh();
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(null);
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
        if (selectedId === cert.id) {
          hydratedIdRef.current = null;
          setSelectedId(null);
        }
        notify('ok', t('certs.deletedToast', { name: cert.name }));
        await onRefresh();
      },
    });
  };

  const nodeStateMap = useMemo(() => {
    const m = new Map<string, CertificateRow['node_states'][number]>();
    for (const s of activeCert?.node_states ?? []) m.set(s.node_id, s);
    return m;
  }, [activeCert]);

  const days = activeCert ? daysUntil(activeCert.not_after) : null;
  const effectiveName = name.trim() || activeCert?.name || 'my-cert';
  const tlsSnippet = `tls managed/certs/${effectiveName}.crt managed/certs/${effectiveName}.key`;
  const hasWorkspace = certificates.length > 0 || creating;
  const isIssuing = activeCert?.status === 'issuing';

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
            <button type="button" onClick={startCreate} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              <span>{t('certs.issueBtn')}</span>
            </button>
          </>
        }
      />

      {!hasWorkspace ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-white/[0.06] bg-[#151820] px-6 py-16 text-center">
          <p className="text-sm font-medium text-[#f3f4f6]">{t('certs.emptyTitle')}</p>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#7e8599]">
            {t('certs.emptyDesc')}
          </p>
          <div className="mt-5 flex items-center gap-2">
            {providers.length === 0 ? (
              <>
                <button
                  type="button"
                  onClick={() => setProvidersOpen(true)}
                  className={btnPrimaryCls}
                >
                  {t('certs.connectCfCta')}
                </button>
                <button type="button" onClick={startCreate} className={btnGhostCls}>
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t('certs.issueBtn')}</span>
                </button>
              </>
            ) : (
              <button type="button" onClick={startCreate} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                <span>{t('certs.issueBtn')}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-4 md:flex-row">
          <CertListSidebar
            certificates={certificates}
            activeCertId={activeCert?.id ?? null}
            creating={creating}
            draftName={name.trim()}
            isDirty={isDirty}
            onSelect={selectCert}
          />

          {/* Clean Single-Surface Detail & Editor */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21] w-full md:min-h-[calc(100vh-176px)]">
            {/* Single Calm Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    creating
                      ? 'bg-indigo-400'
                      : statusDotClass(activeCert?.status ?? 'pending')
                  }`}
                />
                <span className="truncate text-sm font-medium text-white">
                  {creating ? name.trim() || t('certs.newTitle') : activeCert?.name}
                </span>
                {!creating && activeCert?.environment === 'staging' && (
                  <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300/90">
                    Staging
                  </span>
                )}
                <span
                  aria-hidden={!isDirty}
                  data-visible={isDirty ? 'true' : 'false'}
                  className="dirty-pill inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200"
                >
                  {t('profiles.unsaved')}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {creating ? (
                  <>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => guardDirty(() => setCreating(false))}
                      className={`${btnGhostCls} !px-3 !py-1.5`}
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void handleSave(false)}
                      className={`${btnGhostCls} !px-3 !py-1.5`}
                    >
                      {t('certs.saveDraft')}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null || !providerId}
                      onClick={() => void handleSave(true)}
                      className={`${btnPrimaryCls} !px-3.5 !py-1.5`}
                    >
                      {busy === 'save' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      <span>{t('certs.createAndIssue')}</span>
                    </button>
                  </>
                ) : (
                  activeCert && (
                    <>
                      {activeCert.has_cert && selectedNodes.length > 0 && (
                        <button
                          type="button"
                          disabled={busy !== null || isIssuing}
                          onClick={() => void handlePush()}
                          className={`${btnGhostCls} !px-3 !py-1.5`}
                        >
                          {busy === 'push' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          <span>{t('certs.pushNow')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy !== null || isIssuing || !providerId}
                        onClick={() => void handleIssue()}
                        className={`${btnGhostCls} !px-3 !py-1.5`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${busy === 'issue' || isIssuing ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {activeCert.has_cert ? t('certs.renewNow') : t('certs.issueNow')}
                        </span>
                      </button>
                      <IconBtn
                        size="sm"
                        danger
                        title={t('common.delete')}
                        onClick={() => handleDelete(activeCert)}
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                      />
                      <button
                        type="button"
                        disabled={busy !== null || !isDirty}
                        onClick={() => void handleSave(false)}
                        className={`${btnPrimaryCls} !px-3.5 !py-1.5`}
                      >
                        {busy === 'save' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5" />
                        )}
                        <span>{t('common.save')}</span>
                      </button>
                    </>
                  )
                )}
              </div>
            </div>

            {/* Flat, Calm Body with Hairline Dividers */}
            <div className="flex-1 divide-y divide-white/[0.05] text-xs">
              {/* Live Issuance Progress (only while issuing) */}
              {!creating && activeCert && isIssuing && (
                <div className="px-5 py-4">
                  <IssuanceProgress step={activeCert.issue_step} />
                </div>
              )}

              {/* Error Line (only on error) */}
              {!creating && activeCert?.last_error && (
                <div className="bg-rose-500/[0.06] px-5 py-3 text-xs leading-relaxed text-rose-200/95 break-words">
                  {activeCert.last_error}
                </div>
              )}

              {/* Issued Certificate Summary + Copyable Raddyfile Line */}
              {!creating && activeCert && (
                <div className="space-y-3 px-5 py-4">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs tabular-nums">
                    <div>
                      <span className="text-[#697084]">{t('certs.statusLabel')}: </span>
                      <span className={`font-medium ${statusTextClass(activeCert.status)}`}>
                        {t(statusLabelKey(activeCert.status))}
                      </span>
                    </div>
                    {days !== null && (
                      <div>
                        <span className="text-[#697084]">{t('certs.expiresLabel')}: </span>
                        <span className="font-medium text-[#e5e7eb]">
                          {days <= 0 ? t('certs.status.expired') : t('certs.daysLeft', { days })}
                        </span>
                        {activeCert.not_after && (
                          <span className="ml-1.5 text-[#697084]">
                            ({formatShortDate(activeCert.not_after, locale)})
                          </span>
                        )}
                      </div>
                    )}
                    {activeCert.issuer && (
                      <div>
                        <span className="text-[#697084]">{t('certs.issuerLabel')}: </span>
                        <span className="text-[#d1d5db]">{activeCert.issuer}</span>
                      </div>
                    )}
                    {activeCert.last_issued_at && (
                      <span className="text-[#697084]">
                        {formatRelativeTime(activeCert.last_issued_at, locale)}
                      </span>
                    )}
                  </div>

                  {/* Single-line copyable tls directive */}
                  <button
                    type="button"
                    onClick={() => {
                      if (copyText(tlsSnippet)) {
                        setCopiedTls(true);
                        notify('ok', t('certs.tlsCopied'));
                        setTimeout(() => setCopiedTls(false), 1500);
                      }
                    }}
                    className="group flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#11141b] px-3.5 py-2.5 text-left transition-colors hover:border-white/[0.12]"
                  >
                    <span className="code-font min-w-0 truncate text-[12px] text-[#c7d2fe]">
                      {tlsSnippet}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[#7e8599] group-hover:text-white">
                      {copiedTls ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </span>
                  </button>
                </div>
              )}

              {/* Name & Domains */}
              <div className="grid grid-cols-1 gap-4 px-5 py-4 lg:grid-cols-[220px_minmax(0,1fr)]">
                <div>
                  <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                    {t('certs.nameLabel')}
                  </label>
                  <input
                    ref={nameInputRef}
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
                </div>

                <div>
                  <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                    {t('certs.domainsLabel')}
                  </label>
                  <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.07] bg-[#11141b] px-2.5 py-1.5 transition-colors focus-within:border-indigo-400/50">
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
                      placeholder={domains.length === 0 ? t('certs.domainsPlaceholder') : 'Add domain...'}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      className="min-w-[140px] flex-1 bg-transparent py-0.5 text-xs text-white placeholder:text-[#52586a] focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Provider, Environment & Auto-renew */}
              <div className="space-y-4 px-5 py-4">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* Cloudflare DNS Provider */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] text-[#7e8599]">{t('certs.providerLabel')}</span>
                      <button
                        type="button"
                        onClick={() => setProvidersOpen(true)}
                        className="text-[11px] text-indigo-300 hover:text-indigo-200"
                      >
                        {providers.length === 0 ? t('certs.addProviderInline') : t('common.edit')}
                      </button>
                    </div>
                    {providers.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => setProvidersOpen(true)}
                        className="w-full rounded-xl border border-dashed border-white/[0.1] bg-[#11141b] px-3 py-2 text-left text-xs text-[#838a9c] transition-colors hover:border-white/[0.2] hover:text-white"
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
                              onClick={() => setProviderId(p.id)}
                              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors ${
                                active
                                  ? 'border-indigo-400/40 bg-indigo-500/12 text-white'
                                  : 'border-white/[0.06] bg-[#11141b] text-[#98a0b4] hover:border-white/[0.12] hover:text-white'
                              }`}
                            >
                              <span className="font-medium">{p.name}</span>
                              <span className="text-[10.5px] text-[#697084] tabular-nums">
                                {p.token_hint}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Environment */}
                  <div>
                    <span className="mb-1.5 block text-[11px] text-[#7e8599]">
                      {t('certs.envLabel')}
                    </span>
                    <div className="inline-flex rounded-xl border border-white/[0.06] bg-[#11141b] p-0.5">
                      {(['production', 'staging'] as const).map((env) => {
                        const active = environment === env;
                        return (
                          <button
                            key={env}
                            type="button"
                            onClick={() => setEnvironment(env)}
                            className={`rounded-[10px] px-3.5 py-1.5 text-xs font-medium transition-colors ${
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
                </div>

                {/* Auto-renew inline */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-2.5">
                    <ToggleSwitch checked={autoRenew} onChange={setAutoRenew} />
                    <span className="text-xs text-[#d8dce6]">{t('certs.autoRenewTitle')}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-[#7e8599]">
                    <span>{t('certs.autoRenewDesc')}</span>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      disabled={!autoRenew}
                      value={renewDays}
                      onChange={(e) =>
                        setRenewDays(Math.max(1, Math.min(60, Number(e.target.value) || 30)))
                      }
                      className="w-12 rounded-lg border border-white/[0.07] bg-[#11141b] px-2 py-1 text-center text-xs text-white tabular-nums focus:border-indigo-400/50 focus:outline-none disabled:opacity-40"
                    />
                    <span>{t('certs.daysBefore')}</span>
                  </div>
                </div>
              </div>

              {/* Target Nodes Delivery */}
              <div className="px-5 py-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-medium text-[#d8dce6]">
                    {t('certs.targetNodesLabel')}
                  </span>
                  <span className="text-[11px] text-[#697084] tabular-nums">
                    {selectedNodes.length} / {nodes.length}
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
                            className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
                              checked
                                ? 'border-indigo-400/30 bg-indigo-500/[0.07] text-white'
                                : 'border-white/[0.05] bg-[#11141b] text-[#98a0b4] hover:border-white/[0.1] hover:text-white'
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
                            <div className="rounded-lg bg-rose-500/[0.07] px-3 py-1.5 text-[11px] text-rose-200/90 break-words">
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
          </div>
        </div>
      )}

      {/* Minimalist DNS Providers Drawer */}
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
  const currentStep = ISSUE_STEPS[activeIdx];

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-2 font-medium text-indigo-200">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
          <span>{currentStep ? `${t(currentStep.labelKey)}...` : t('certs.status.issuing')}</span>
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

function CertListSidebar({
  certificates,
  activeCertId,
  creating,
  draftName,
  isDirty,
  onSelect,
}: {
  certificates: CertificateRow[];
  activeCertId: string | null;
  creating: boolean;
  draftName: string;
  isDirty: boolean;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return certificates;
    return certificates.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.domains.some((d) => d.toLowerCase().includes(q)),
    );
  }, [certificates, query]);

  const updateFades = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setFadeTop(el.scrollTop > 4);
    setFadeBottom(el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateFades();
    const ro = new ResizeObserver(updateFades);
    ro.observe(el);
    return () => ro.disconnect();
  }, [filtered.length, creating, updateFades]);

  return (
    <aside className="flex max-h-[280px] w-full shrink-0 flex-col md:sticky md:top-5 md:h-[calc(100vh-176px)] md:max-h-none md:min-h-[480px] md:w-[244px]">
      {certificates.length > 5 && (
        <div className="relative mb-2.5 shrink-0">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#697084]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('certs.searchPlaceholder')}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            className="w-full rounded-xl border border-white/[0.06] bg-[#151820] py-2 pr-8 pl-8.5 text-xs text-white placeholder:text-[#697084] transition-colors focus:border-indigo-400/45 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#697084] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={updateFades}
          className="h-full space-y-1 overflow-y-auto overscroll-contain pr-1 pb-4"
        >
          {creating && (
            <div className="flex w-full items-center gap-2.5 rounded-xl border border-indigo-400/35 bg-[#171a21] px-2.5 py-2 text-left text-white">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                {draftName || t('certs.newTitle')}
              </span>
            </div>
          )}

          {filtered.map((cert) => {
            const active = !creating && cert.id === activeCertId;
            const d = daysUntil(cert.not_after);
            return (
              <button
                key={cert.id}
                type="button"
                onClick={() => onSelect(cert.id)}
                className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-all ${
                  active
                    ? 'border-indigo-400/35 bg-[#171a21] text-white shadow-sm'
                    : 'border-transparent bg-transparent text-[#a8afbf] hover:bg-white/[0.035] hover:text-white'
                }`}
              >
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass(cert.status)}`} />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                  {cert.name}
                </span>
                {active && isDirty ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                ) : cert.status === 'issuing' ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-indigo-300" />
                ) : d !== null ? (
                  <span
                    className={`shrink-0 text-[11px] tabular-nums ${
                      d <= 0
                        ? 'text-rose-300'
                        : d <= cert.renew_before_days
                          ? 'text-amber-300/90'
                          : 'text-[#697084]'
                    }`}
                  >
                    {d <= 0 ? 'exp' : `${d}d`}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 top-0 h-7 bg-gradient-to-b from-[#111318] via-[#111318]/75 to-transparent transition-opacity duration-200 ${
            fadeTop ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#111318] via-[#111318]/80 to-transparent transition-opacity duration-200 ${
            fadeBottom ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
    </aside>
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
      widthClass="max-w-[460px]"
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
      <div className="divide-y divide-white/[0.06] text-xs">
        {/* Saved providers */}
        <div className="pb-5">
          {providers.length === 0 ? (
            <p className="py-2 text-xs text-[#697084]">{t('certs.noProvidersYet')}</p>
          ) : (
            <div className="space-y-2.5">
              {providers.map((p) => {
                const check = savedVerify[p.id];
                return (
                  <div key={p.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#11141b] px-3.5 py-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-white">{p.name}</span>
                          <span className="text-[11px] text-[#697084] tabular-nums">
                            {p.token_hint}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#697084]">
                          {p.email ? `${p.email} · ` : ''}
                          {p.cert_count} certs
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

        {/* Add / Edit Form */}
        <div className="space-y-3.5 pt-5">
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

          <label className="block space-y-1.5">
            <span className="block text-[11px] text-[#7e8599]">{t('certs.nameLabel')}</span>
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
                className={`${fieldCls} pr-9`}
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

          <label className="block space-y-1.5">
            <span className="block text-[11px] text-[#7e8599]">{t('certs.cfEmailLabel')}</span>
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
