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
    <div className="flex min-h-screen items-center justify-center bg-[#0f1115] p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-[340px] space-y-4 rounded-xl border border-[#222630] bg-[#15181f] p-6"
      >
        <div>
          <h1 className="text-sm font-semibold text-zinc-100">
            {needsSetup ? 'Initialize Raddy' : 'Sign in to Raddy'}
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            {needsSetup ? 'Create the administrator account' : 'Enter your credentials'}
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Username</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              Password {needsSetup && '(min 8 chars)'}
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

        <button disabled={busy} className={`${btnPrimaryCls} w-full py-2`}>
          {busy ? 'Signing in...' : needsSetup ? 'Create Account' : 'Sign In'}
        </button>
      </form>
    </div>
  );
}
