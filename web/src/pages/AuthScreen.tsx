import { useEffect, useState } from 'react';
import { api, isRateLimitError } from '../api';
import { btnPrimaryCls, inputCls } from '../components/ui';
import { useI18n } from '../i18n';

export function AuthScreen({
  needsSetup,
  onSuccess,
  notify,
}: {
  needsSetup: boolean;
  onSuccess: () => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t } = useI18n();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [cooldownSecs, setCooldownSecs] = useState(0);

  useEffect(() => {
    if (cooldownSecs <= 0) return;
    const id = window.setInterval(() => {
      setCooldownSecs((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSecs]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSecs > 0) return;
    setBusy(true);
    try {
      if (needsSetup) {
        await api.setup(username, password);
      } else {
        await api.login(username, password);
      }
      setCooldownSecs(0);
      onSuccess();
    } catch (err) {
      if (isRateLimitError(err)) {
        const secs = err.retryAfter && err.retryAfter > 0 ? err.retryAfter : 30;
        setCooldownSecs(secs);
        notify('err', t('auth.rateLimited', { secs }));
      } else {
        notify('err', (err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#111318] p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-[360px] space-y-5 rounded-2xl border border-white/[0.07] bg-[#171a21] p-6 shadow-2xl shadow-black/50"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-indigo-400/30 bg-indigo-500/20 text-xs font-semibold text-indigo-300">
            R
          </span>
          <div>
            <h1 className="text-sm font-medium text-white">
              {needsSetup ? t('auth.setupTitle') : t('auth.loginTitle')}
            </h1>
            <p className="mt-0.5 text-xs text-[#7e8599]">
              {needsSetup ? t('auth.setupSubtitle') : t('auth.loginSubtitle')}
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-[#8b93a7]">{t('auth.username')}</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[#8b93a7]">
              {t('auth.password')} {needsSetup && t('auth.passwordHint')}
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={needsSetup ? 'new-password' : 'current-password'}
              required
              className={inputCls}
            />
          </div>
        </div>

        {cooldownSecs > 0 && (
          <div
            role="alert"
            className="rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-200 tabular-nums"
          >
            {t('auth.rateLimited', { secs: cooldownSecs })}
          </div>
        )}

        <button disabled={busy || cooldownSecs > 0} className={`${btnPrimaryCls} !h-10 w-full`}>
          {busy
            ? t('auth.signingIn')
            : cooldownSecs > 0
              ? t('auth.retryIn', { secs: cooldownSecs })
              : needsSetup
                ? t('auth.createAccount')
                : t('auth.signIn')}
        </button>
      </form>
    </div>
  );
}
