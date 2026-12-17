import { useState } from 'react';
import { api } from '../api';
import { btnPrimaryCls, inputCls } from '../components/ui';

export function AuthScreen({
  needsSetup,
  onSuccess,
  notify,
}: {
  needsSetup: boolean;
  onSuccess: () => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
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
              {needsSetup ? 'Настройка Raddy Panel' : 'Вход в Raddy'}
            </h1>
            <p className="mt-0.5 text-xs text-[#7e8599]">
              {needsSetup ? 'Создайте учётную запись администратора' : 'Введите данные для входа'}
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-[#8b93a7]">Логин</label>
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
              Пароль {needsSetup && '(минимум 8 символов)'}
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
          {busy ? 'Вход...' : needsSetup ? 'Создать аккаунт' : 'Войти'}
        </button>
      </form>
    </div>
  );
}
