import { useState } from 'react';
import { ArrowRight, Zap } from 'lucide-react';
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
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#0b0f17] p-4">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[420px] w-[620px] -translate-x-1/2 rounded-full bg-sky-500/10 blur-[120px]" />

      <div className="relative w-full max-w-[380px]">
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 to-blue-600 text-slate-950 shadow-lg shadow-sky-500/25">
            <Zap className="h-6 w-6 stroke-[2.5]" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-100">
            {needsSetup ? 'Initialize Raddy' : 'Raddy Panel'}
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            {needsSetup
              ? 'Create your administrator account to get started'
              : 'Sign in to manage your edge nodes'}
          </p>
        </div>

        <form
          onSubmit={submit}
          className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#111722]/90 p-6 shadow-2xl shadow-black/50 backdrop-blur-xl"
        >
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">Username</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              className={inputCls}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Password {needsSetup && <span className="text-slate-500">(min 8 chars)</span>}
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
          <button disabled={busy} className={`${btnPrimaryCls} w-full py-2.5 text-sm`}>
            {busy ? 'Signing in...' : needsSetup ? 'Create Account' : 'Sign In'}
            {!busy && <ArrowRight className="h-4 w-4" />}
          </button>
        </form>
      </div>
    </div>
  );
}
