import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileCode2,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Terminal,
} from 'lucide-react';
import { api, type NodeRow, type NodeSetupSnippets, type TemplateRow } from '../../api';
import { useI18n } from '../../i18n';
import {
  CopyBox,
  Drawer,
  RegionSelect,
  VarsEditor,
  applySavedVarsOrder,
  btnGhostCls,
  btnPrimaryCls,
  inputCls,
} from '../ui';

function varsFromTemplate(tpl?: TemplateRow): Array<{ key: string; value: string }> {
  if (!tpl) return [];
  const entries = applySavedVarsOrder(
    Object.entries(tpl.default_vars ?? {}).map(([key, v]) => ({
      key,
      value: typeof v === 'string' ? v : JSON.stringify(v),
    })),
    `profile:${tpl.id}`,
  );
  const seen = new Set(entries.map((row) => row.key));
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tpl.body ?? '')) !== null) {
    const key = m[1];
    if (!key.startsWith('node.') && !seen.has(key)) {
      seen.add(key);
      entries.push({ key, value: '' });
    }
  }
  return entries;
}
import { ProfileDropdown } from './EditNodeModal';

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
  const { t } = useI18n();
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [host, setHost] = useState('');
  const [portInput, setPortInput] = useState('8481');
  const [templateId, setTemplateId] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);

  const [createdNode, setCreatedNode] = useState<NodeRow | null>(null);
  const [issuedSnippets, setIssuedSnippets] = useState<NodeSetupSnippets | null>(null);
  const [snippetTab, setSnippetTab] = useState<'compose' | 'env' | 'systemd'>('compose');
  const prevOpenRef = useRef(false);
  const checkInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resetForm = () => {
    checkInFlightRef.current = false;
    setStep(1);
    setName('');
    setRegion('');
    setHost('');
    setPortInput('8481');
    const firstTpl = templates[0];
    setTemplateId(firstTpl?.id ?? '');
    setVarsList(varsFromTemplate(firstTpl));
    setCreatedNode(null);
    setIssuedSnippets(null);
    setSnippetTab('compose');
  };

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) {
      resetForm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const checkNow = async (nodeId: string) => {
    if (checkInFlightRef.current) return;
    checkInFlightRef.current = true;
    setChecking(true);
    try {
      const updated = await api.pollNode(nodeId);
      if (!mountedRef.current) return;
      setCreatedNode((prev) => (prev && prev.id === nodeId ? updated : prev));
      if (updated.status === 'online' || updated.status === 'degraded') await onCreated();
    } catch {
      // Agent not ready yet
    } finally {
      checkInFlightRef.current = false;
      if (mountedRef.current) setChecking(false);
    }
  };

  useEffect(() => {
    if (!open || step !== 2 || !createdNode) return;
    if (createdNode.status === 'online') return;
    const timer = setInterval(() => void checkNow(createdNode.id), 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, createdNode?.id, createdNode?.status]);

  const handleSelectProfile = (nextId: string) => {
    setTemplateId(nextId);
    const tpl = templates.find((item) => item.id === nextId);
    setVarsList(varsFromTemplate(tpl));
  };

  const parsedPort = Number(portInput.trim());
  const portValid =
    portInput.trim().length > 0 &&
    Number.isInteger(parsedPort) &&
    parsedPort >= 1 &&
    parsedPort <= 65535;

  const handleCreate = async () => {
    if (!portValid) return;
    setBusy(true);
    try {
      const vars: Record<string, string> = {};
      for (const row of varsList) {
        if (row.key.trim()) vars[row.key.trim()] = row.value;
      }
      const selectedTpl = templates.find((item) => item.id === templateId);
      const res = await api.createNode({
        name: name.trim(),
        host: host.trim(),
        agent_port: parsedPort,
        region: region.trim(),
        template_id: templateId || null,
        format: selectedTpl?.format ?? 'caddyfile',
        vars,
      });
      setCreatedNode(res.node);
      setIssuedSnippets({
        node_cert: res.node_cert,
        agent_compose_yaml: res.agent_compose_yaml,
        agent_env_snippet: res.agent_env_snippet,
        agent_systemd_snippet: res.agent_systemd_snippet,
      });
      setSnippetTab('compose');
      setStep(2);
      await onCreated();
      notify('ok', t('createNode.createdToast', { name: res.node.name }));
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const formValid = name.trim().length > 0 && host.trim().length > 0 && portValid;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={step === 2 ? 'md' : 'sm'}
      title={t('createNode.title')}
      subtitle={step === 1 ? t('createNode.step1Desc') : t('createNode.step2Desc')}
      headerLeading={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-500/12 text-indigo-300">
          <Server className="h-4 w-4" />
        </span>
      }
      headerExtra={
        <span className="rounded-full border border-white/[0.07] bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-[#8c93a6] tabular-nums">
          {step} / 2
        </span>
      }
      footer={
        step === 1 ? (
          <>
            <button type="button" onClick={onClose} className={btnGhostCls}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={!formValid || busy}
              onClick={() => void handleCreate()}
              className={btnPrimaryCls}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? t('createNode.creating') : t('createNode.createAndGetKey')}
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
                {t('createNode.checkNow')}
              </button>
            ) : (
              <button type="button" onClick={resetForm} className={btnGhostCls}>
                <ArrowLeft className="h-3.5 w-3.5" />
                {t('common.back')}
              </button>
            )}
            <button type="button" onClick={onClose} className={btnPrimaryCls}>
              {t('common.done')}
            </button>
          </>
        )
      }
    >
      {step === 1 ? (
        <div className="animate-page-enter space-y-4">
          {/* 1. Connection Card */}
          <div className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-[#eceef2]">
              <Server className="h-3.5 w-3.5 text-[#7e8599]" />
              <span>{t('editNode.connection')}</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.nameLabel')}
                </label>
                <input
                  placeholder="de-edge-1"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoFocus
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.regionLabel')}
                </label>
                <RegionSelect value={region} onChange={setRegion} />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.hostLabel')}
                </label>
                <input
                  placeholder="203.0.113.10"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                  {t('createNode.portLabel')}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="8481"
                  value={portInput}
                  onChange={(e) => setPortInput(e.target.value.replace(/[^\d]/g, ''))}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>
          </div>

          {/* 2. Profile & Variables Card */}
          <div className="space-y-4 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-medium text-[#eceef2]">
                <FileCode2 className="h-3.5 w-3.5 text-indigo-300" />
                <span>{t('createNode.profileLabel')}</span>
              </div>
              <ProfileDropdown
                templates={templates}
                value={templateId}
                onChange={handleSelectProfile}
              />
            </div>

            <div className="space-y-2.5 border-t border-white/[0.06] pt-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#eceef2]">
                  {t('createNode.varsLabel')}
                </span>
                <button
                  type="button"
                  onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/12 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/20 hover:text-indigo-200"
                >
                  <Plus className="h-3 w-3" />
                  {t('common.add')}
                </button>
              </div>
              {varsList.length > 0 && <VarsEditor rows={varsList} onChange={setVarsList} />}
            </div>
          </div>
        </div>
      ) : (
        createdNode && (
          <div className="animate-page-enter space-y-4">
            {/* Live agent connection status */}
            <div
              className={`flex items-center gap-3 rounded-2xl border px-4 py-3.5 text-xs transition-colors ${
                createdNode.status === 'online'
                  ? 'border-emerald-400/25 bg-emerald-500/[0.08] text-emerald-100'
                  : createdNode.status === 'degraded'
                    ? 'border-amber-400/25 bg-amber-500/[0.08] text-amber-100'
                    : 'border-white/[0.06] bg-[#11141c] text-[#eceef2]'
              }`}
            >
              {createdNode.status === 'online' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : createdNode.status === 'degraded' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              ) : (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-300" />
              )}
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {createdNode.status === 'online'
                    ? t('createNode.agentConnected', {
                        version: createdNode.raddy_version ?? 'raddy',
                      })
                    : createdNode.status === 'degraded'
                      ? t('createNode.agentDegraded')
                      : t('createNode.agentWaiting', {
                          host: createdNode.host,
                          port: createdNode.agent_port,
                        })}
                </div>
              </div>
            </div>

            {issuedSnippets && (
              <div className="space-y-2.5">
                <div className="inline-flex rounded-xl border border-white/[0.06] bg-[#11141c] p-0.5">
                  {(
                    [
                      ['compose', t('createNode.tabCompose')],
                      ['env', t('createNode.tabEnv')],
                      ['systemd', t('createNode.tabSystemd')],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSnippetTab(id)}
                      className={`rounded-lg px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
                        snippetTab === id
                          ? 'bg-white/[0.11] text-white'
                          : 'text-[#7e8599] hover:text-[#d8dce6]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <CopyBox
                  label={
                    snippetTab === 'compose'
                      ? t('createNode.composeLabel')
                      : snippetTab === 'env'
                        ? t('createNode.envLabel')
                        : t('createNode.systemdLabel')
                  }
                  value={
                    snippetTab === 'compose'
                      ? issuedSnippets.agent_compose_yaml
                      : snippetTab === 'env'
                        ? issuedSnippets.agent_env_snippet
                        : (issuedSnippets.agent_systemd_snippet ?? issuedSnippets.agent_env_snippet)
                  }
                  maxHeightClass="max-h-80"
                  onCopy={() =>
                    notify(
                      'ok',
                      snippetTab === 'compose'
                        ? t('createNode.composeCopied')
                        : snippetTab === 'env'
                          ? t('createNode.envCopied')
                          : t('createNode.systemdCopied'),
                    )
                  }
                />
              </div>
            )}

            <div className="space-y-2 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4 text-xs leading-relaxed text-[#8c93a6]">
              <div className="flex items-center gap-2 font-medium text-[#eceef2]">
                <Terminal className="h-3.5 w-3.5 text-[#7e8599]" />
                <span>{t('createNode.setupTitle')}</span>
              </div>
              {snippetTab === 'compose' ? (
                <>
                  <p>
                    {t('createNode.composeInstructionsPre')}{' '}
                    <span className="text-[#e5e7eb]">compose.yaml</span>{' '}
                    {t('createNode.composeInstructionsMid')}{' '}
                    <span className="text-[#e5e7eb]">docker compose up -d</span>.
                  </p>
                  <p className="text-[11px] text-[#6f7688]">{t('createNode.composeHint')}</p>
                </>
              ) : (
                <p className="text-[11px] text-[#8c93a6]">{t('createNode.systemdHint')}</p>
              )}
            </div>
          </div>
        )
      )}
    </Drawer>
  );
}
