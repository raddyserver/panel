import { useState } from 'react';
import { ArrowRight, Zap } from 'lucide-react';
import { api } from '../api';
import { btnSolidCls, inputCls } from '../components/ui';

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
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#111418] p-4">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[380px] w-[580px] -translate-x-1/2 rounded-full bg-teal-500/10 blur-[120px]" />

      <div className="relative w-full max-w-[360px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-teal-400 to-sky-500 text-zinc-950 shadow-lg shadow-teal-500/20">
            <Zap className="h-5 w-5 stroke-[2.5]" />
          </div>
          <h1 className="text-lg font-bold tracking-tight text-zinc-100">
            {needsSetup ? 'Initialize Raddy' : 'RADDY'}
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            {needsSetup ? 'Create administrator account' : 'Sign in to Raddy Panel'}
          </p>
        </div>

        <form
          onSubmit={submit}
          className="space-y-4 rounded-xl border border-white/[0.08] bg-[#181c23] p-6 shadow-2xl shadow-black/60"
        >
          <div>
            <label className="mb-1.5 block text-xs text-zinc-400">Username</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-zinc-400">
              Password {needsSetup && <span className="text-zinc-500">(min 8 chars)</span>}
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
          <button disabled={busy} className={`${btnSolidCls} w-full py-2.5 text-sm`}>
            {busy ? 'Signing in...' : needsSetup ? 'Create Account' : 'Sign In'}
            {!busy && <ArrowRight className="h-4 w-4" />}
          </button>
        </form>
      </div>
    </div>
  );
}
