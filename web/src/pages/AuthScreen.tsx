import { useState } from 'react';
import { api } from '../api';
import { LangSwitcher, btnPrimaryCls, inputCls } from '../components/ui';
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

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (needsSetup) {
        await api.setup(username, password);
      } else {
        await api.login(username, password);
      }
      onSuccess();
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[#111318] p-4">
      <div className="fixed top-5 right-5">
        <LangSwitcher />
      </div>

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

        <button disabled={busy} className={`${btnPrimaryCls} w-full py-2.5`}>
          {busy
            ? t('auth.signingIn')
            : needsSetup
              ? t('auth.createAccount')
              : t('auth.signIn')}
        </button>
      </form>
    </div>
  );
}
