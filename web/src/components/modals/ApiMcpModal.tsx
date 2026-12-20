import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, KeyRound, Loader2, Plus, Terminal, Trash2 } from 'lucide-react';
import { api, type ApiTokenRow, type ApiTokenScope } from '../../api';
import { useI18n } from '../../i18n';
import {
  CopyBox,
  Drawer,
  btnGhostCls,
  btnPrimaryCls,
  formatRelativeTime,
  inputCls,
  type ConfirmOptions,
} from '../ui';

type ClientSnippetTab = 'antigravity' | 'cursor_claude' | 'claude_code';

function formatShortDate(iso: string, locale: 'ru' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(locale === 'ru' ? 'ru-RU' : 'en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function ApiMcpModal({
  open,
  onClose,
  onConfirm,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [tokens, setTokens] = useState<ApiTokenRow[]>([]);
  const [loading, setLoading] = useState(false);

  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiTokenScope>('read');
  const [expiresInDays, setExpiresInDays] = useState<number | null>(90);
  const [creating, setCreating] = useState(false);
  const [justCreated, setJustCreated] = useState<{ token: string; name: string } | null>(null);
  const [clientTab, setClientTab] = useState<ClientSnippetTab>('antigravity');

  const loadTokens = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listTokens();
      setTokens(list);
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    if (open) {
      setJustCreated(null);
      void loadTokens();
    }
  }, [open, loadTokens]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    try {
      const res = await api.createToken({
        name: trimmed,
        scope,
        expires_in_days: expiresInDays,
      });
      setJustCreated({ token: res.token, name: res.record.name });
      setTokens((prev) => [res.record, ...prev]);
      setName('');
      notify('ok', t('mcp.createdToast', { name: res.record.name }));
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = (tok: ApiTokenRow) => {
    onConfirm({
      title: t('mcp.revokeTitle', { name: tok.name }),
      description: t('mcp.revokeDesc', { prefix: tok.token_prefix }),
      confirmLabel: t('mcp.revokeBtn'),
      danger: true,
      onConfirm: async () => {
        await api.deleteToken(tok.id);
        setTokens((prev) => prev.filter((item) => item.id !== tok.id));
        notify('ok', t('mcp.revokedToast', { name: tok.name }));
      },
    });
  };

  const panelOrigin = useMemo(() => {
    if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
      return window.location.origin;
    }
    return 'https://panel.example.com';
  }, []);

  const tokenValueForSnippets = justCreated?.token ?? '<YOUR_RPK_TOKEN>';

  const clientSnippets = useMemo(() => {
    const mcpUrl = `${panelOrigin}/api/v1/mcp`;
    return {
      antigravity: JSON.stringify(
        {
          mcpServers: {
            'raddy-panel': {
              serverUrl: mcpUrl,
              headers: {
                Authorization: `Bearer ${tokenValueForSnippets}`,
              },
            },
          },
        },
        null,
        2,
      ),
      cursor_claude: `// Option A — Streamable HTTP (Cursor / remote MCP clients):
${JSON.stringify(
  {
    mcpServers: {
      'raddy-panel': {
        url: mcpUrl,
        headers: {
          Authorization: `Bearer ${tokenValueForSnippets}`,
        },
      },
    },
  },
  null,
  2,
)}

// Option B — Local stdio bridge (Claude Desktop / local CLI):
${JSON.stringify(
  {
    mcpServers: {
      'raddy-panel': {
        command: 'raddy-panel',
        args: ['mcp'],
        env: {
          PANEL_URL: panelOrigin,
          PANEL_API_TOKEN: tokenValueForSnippets,
        },
      },
    },
  },
  null,
  2,
)}`,
      claude_code: `claude mcp add --transport http raddy-panel ${mcpUrl} \\
  --header "Authorization: Bearer ${tokenValueForSnippets}"`,
    };
  }, [panelOrigin, tokenValueForSnippets]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="md"
      title={t('mcp.title')}
      subtitle={t('mcp.subtitle')}
      headerLeading={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-500/12 text-indigo-300">
          <KeyRound className="h-4 w-4" />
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
      <div className="animate-page-enter space-y-4 text-xs">
        {/* 1. One-time plaintext token reveal banner */}
        {justCreated && (
          <div className="space-y-3 rounded-2xl border border-amber-400/30 bg-amber-500/[0.07] p-4">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <div className="min-w-0">
                <div className="font-medium text-amber-100">{t('mcp.oneTimeTitle')}</div>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-amber-200/80">
                  {t('mcp.oneTimeDesc')}
                </p>
              </div>
            </div>
            <CopyBox
              label={justCreated.name}
              value={justCreated.token}
              onCopy={() => notify('ok', t('mcp.tokenCopied'))}
            />
          </div>
        )}

        {/* 2. Create Scoped Token Form */}
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4"
        >
          <div className="flex items-center gap-2 font-medium text-[#eceef2]">
            <KeyRound className="h-3.5 w-3.5 text-indigo-300" />
            <span>{t('mcp.createCardTitle')}</span>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#7e8599]">
              {t('mcp.nameLabel')}
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('mcp.namePlaceholder')}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('mcp.scopeLabel')}
              </span>
              <div className="inline-flex w-full rounded-xl border border-white/[0.06] bg-[#0f1218] p-0.5">
                {(
                  [
                    ['read', t('mcp.scopeRead')],
                    ['admin', t('mcp.scopeAdmin')],
                  ] as const
                ).map(([id, label]) => {
                  const active = scope === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setScope(id)}
                      className={`flex-1 rounded-[9px] px-3 py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? id === 'admin'
                            ? 'bg-indigo-500/20 text-indigo-100'
                            : 'bg-emerald-500/18 text-emerald-100'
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
              <span className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('mcp.expiryLabel')}
              </span>
              <div className="inline-flex w-full rounded-xl border border-white/[0.06] bg-[#0f1218] p-0.5">
                {(
                  [
                    [30, t('mcp.expiry30d')],
                    [90, t('mcp.expiry90d')],
                    [365, t('mcp.expiry1y')],
                    [null, t('mcp.expiryNever')],
                  ] as const
                ).map(([days, label]) => {
                  const active = expiresInDays === days;
                  return (
                    <button
                      key={String(days)}
                      type="button"
                      onClick={() => setExpiresInDays(days)}
                      className={`flex-1 rounded-[9px] px-2 py-1.5 text-[11.5px] font-medium tabular-nums transition-colors ${
                        active
                          ? 'bg-white/[0.11] text-white'
                          : 'text-[#838a9c] hover:text-[#d8dce6]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.05] pt-3">
            <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-[#7e8599]">
              {scope === 'admin' ? t('mcp.scopeAdminHint') : t('mcp.scopeReadHint')}
            </p>
            <button
              type="submit"
              disabled={!name.trim() || creating}
              className={`${btnPrimaryCls} shrink-0`}
            >
              {creating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>{t('mcp.createBtn')}</span>
            </button>
          </div>
        </form>

        {/* 3. Active Tokens List */}
        <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[#eceef2]">
              {t('mcp.activeTokensTitle')}{' '}
              <span className="ml-1 text-[11px] font-normal text-[#697084] tabular-nums">
                {tokens.length}
              </span>
            </span>
          </div>

          {loading && tokens.length === 0 ? (
            <div className="py-4 text-center text-xs text-[#697084]">{t('common.loading')}</div>
          ) : tokens.length === 0 ? (
            <div className="rounded-xl border border-white/[0.05] bg-[#0f1218] px-3.5 py-5 text-center text-xs text-[#697084]">
              {t('mcp.emptyTokens')}
            </div>
          ) : (
            <div className="space-y-1.5">
              {tokens.map((tok) => {
                const isExpired = tok.expires_at
                  ? new Date(tok.expires_at).getTime() <= Date.now()
                  : false;
                return (
                  <div
                    key={tok.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0f1218] px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium text-[#f3f4f6]">{tok.name}</span>
                        <span className="code-font rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10.5px] text-[#98a0b4]">
                          {tok.token_prefix}…
                        </span>
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                            tok.scope === 'admin'
                              ? 'border-indigo-400/25 bg-indigo-500/12 text-indigo-200'
                              : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-300'
                          }`}
                        >
                          {tok.scope === 'admin' ? t('mcp.scopeAdmin') : t('mcp.scopeRead')}
                        </span>
                        {isExpired && (
                          <span className="rounded-md border border-rose-400/25 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                            {t('mcp.expiredBadge')}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#697084] tabular-nums">
                        <span>
                          {tok.last_used_at
                            ? t('mcp.lastUsed', {
                                time: formatRelativeTime(tok.last_used_at, locale),
                              })
                            : t('mcp.neverUsed')}
                        </span>
                        <span>·</span>
                        <span>
                          {tok.expires_at
                            ? t('mcp.expiresOn', {
                                date: formatShortDate(tok.expires_at, locale),
                              })
                            : t('mcp.noExpiry')}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRevoke(tok)}
                      title={t('mcp.revokeBtn')}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-400/20 bg-rose-500/[0.07] px-2.5 py-1.5 text-[11px] font-medium text-rose-200 transition-colors hover:border-rose-400/35 hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{t('mcp.revokeBtn')}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4. MCP Client Snippets */}
        <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
          <div>
            <div className="flex items-center gap-2 font-medium text-[#eceef2]">
              <Terminal className="h-3.5 w-3.5 text-indigo-300" />
              <span>{t('mcp.clientsTitle')}</span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-[#7e8599]">
              {t('mcp.clientsDesc')}
            </p>
          </div>

          <div className="inline-flex flex-wrap rounded-xl border border-white/[0.06] bg-[#0e1118] p-0.5">
            {(
              [
                ['antigravity', t('mcp.tabAntigravity')],
                ['cursor_claude', t('mcp.tabCursorClaude')],
                ['claude_code', t('mcp.tabClaudeCode')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setClientTab(id)}
                className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                  clientTab === id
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
              clientTab === 'antigravity'
                ? 'mcp_config.json'
                : clientTab === 'cursor_claude'
                  ? 'mcp.json / claude_desktop_config.json'
                  : 'claude mcp add'
            }
            value={clientSnippets[clientTab]}
            maxHeightClass="max-h-72"
            onCopy={() => notify('ok', t('mcp.snippetCopied'))}
          />
        </div>
      </div>
    </Drawer>
  );
}
