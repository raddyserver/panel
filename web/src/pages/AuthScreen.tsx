import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import { api, isRateLimitError } from '../api';
import { RaddyLogo } from '../components/RaddyLogo';
import { useI18n } from '../i18n';

function passwordStrength(pw: string): 0 | 1 | 2 | 3 {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  const classes = [
    /[a-z]/.test(pw),
    /[A-Z]/.test(pw),
    /\d/.test(pw),
    /[^A-Za-z0-9]/.test(pw),
  ].filter(Boolean).length;
  if (classes >= 3) score += 1;
  return Math.min(3, Math.max(1, score)) as 1 | 2 | 3;
}

const fieldCls =
  'h-10 w-full rounded-xl border border-white/[0.08] bg-[#0e1016] px-3.5 text-[13.5px] text-[#eceef2] placeholder:text-[#4b5263] transition-colors focus:border-indigo-400/55 focus:bg-[#10131b] focus:outline-none focus:ring-2 focus:ring-indigo-500/15';

export function AuthScreen({
  needsSetup,
  mustChangeCredentials,
  currentUsername,
  panelVersion,
  onSuccess,
  onSignOut,
}: {
  needsSetup: boolean;
  mustChangeCredentials: boolean;
  currentUsername?: string | null;
  panelVersion?: string;
  onSuccess: () => void;
  onSignOut?: () => void;
}) {
  const { t } = useI18n();
  const isOnboarding = mustChangeCredentials || needsSetup;

  const [username, setUsername] = useState(mustChangeCredentials ? '' : currentUsername || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cooldownSecs, setCooldownSecs] = useState(0);

  useEffect(() => {
    setPassword('');
    setConfirmPassword('');
    setErrorMsg(null);
    setShowPassword(false);
    setShowConfirm(false);
    if (mustChangeCredentials) {
      setUsername('');
    }
  }, [mustChangeCredentials, needsSetup]);

  useEffect(() => {
    if (cooldownSecs <= 0) return;
    const id = window.setInterval(() => {
      setCooldownSecs((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSecs]);

  const trimmedUsername = username.trim();
  const usernameValid =
    trimmedUsername.length >= 3 && trimmedUsername.length <= 64 && !/\s/.test(trimmedUsername);
  const passwordLongEnough = password.length >= 8;
  const confirmMismatch =
    isOnboarding && confirmPassword.length > 0 && password !== confirmPassword;
  const strength = isOnboarding ? passwordStrength(password) : 0;

  const canSubmit =
    !busy &&
    cooldownSecs === 0 &&
    (isOnboarding
      ? usernameValid && passwordLongEnough && password === confirmPassword
      : trimmedUsername.length > 0 && password.length > 0);

  const handleKeyModifiers = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLock(e.getModifierState('CapsLock'));
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      if (mustChangeCredentials) {
        await api.completeSetup(trimmedUsername, password);
      } else if (needsSetup) {
        await api.setup(trimmedUsername, password);
      } else {
        await api.login(trimmedUsername, password);
      }
      setCooldownSecs(0);
      onSuccess();
    } catch (err) {
      if (isRateLimitError(err)) {
        const secs = err.retryAfter && err.retryAfter > 0 ? err.retryAfter : 30;
        setCooldownSecs(secs);
        setErrorMsg(null);
      } else {
        setErrorMsg((err as Error).message || 'Authentication failed');
      }
    } finally {
      setBusy(false);
    }
  };

  const title = mustChangeCredentials
    ? t('auth.onboardingTitle')
    : needsSetup
      ? t('auth.setupTitle')
      : t('auth.loginTitle');

  const subtitle = mustChangeCredentials
    ? t('auth.onboardingSubtitle')
    : needsSetup
      ? t('auth.setupSubtitle')
      : t('auth.loginSubtitle');

  const strengthLabel =
    strength === 3
      ? t('auth.strengthStrong')
      : strength === 2
        ? t('auth.strengthFair')
        : t('auth.strengthWeak');

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-[#0d0f14] px-4 py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(640px_circle_at_50%_-10%,rgba(110,106,246,0.09),transparent_70%)]"
      />

      <div className="relative w-full max-w-[380px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <RaddyLogo className="mb-3.5 h-12 w-auto" />
          <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-white">{title}</h1>
          <p className="mt-1.5 text-[13px] text-[#7e8599]">{subtitle}</p>
        </div>

        <form
          onSubmit={submit}
          className="space-y-4 rounded-2xl border border-white/[0.07] bg-[#14171f]/95 p-6 shadow-[0_24px_64px_-24px_rgba(0,0,0,0.85)]"
        >
          {mustChangeCredentials && (
            <div className="flex items-start gap-2.5 rounded-xl border border-indigo-400/20 bg-indigo-500/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-indigo-200/90">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-300" />
              <span>{t('auth.onboardingBanner')}</span>
            </div>
          )}

          <div className="space-y-3.5">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="auth-username" className="text-xs font-medium text-[#9aa1b4]">
                  {t('auth.username')}
                </label>
                {isOnboarding && username.length > 0 && !usernameValid && (
                  <span className="text-[11px] text-amber-300/90">{t('auth.usernameShort')}</span>
                )}
              </div>
              <input
                id="auth-username"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                placeholder={
                  isOnboarding ? t('auth.newUsernamePlaceholder') : t('auth.usernamePlaceholder')
                }
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                required
                className={fieldCls}
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor="auth-password" className="text-xs font-medium text-[#9aa1b4]">
                  {isOnboarding ? t('auth.newPassword') : t('auth.password')}
                </label>
                {capsLock && (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    {t('auth.capsLock')}
                  </span>
                )}
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  onKeyUp={handleKeyModifiers}
                  onKeyDown={handleKeyModifiers}
                  placeholder={t('auth.passwordPlaceholder')}
                  autoComplete={isOnboarding ? 'new-password' : 'current-password'}
                  required
                  className={`${fieldCls} pr-10`}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  className="absolute top-1/2 right-1.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[#666d80] transition-colors hover:bg-white/[0.06] hover:text-[#d0d5e2]"
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>

              {isOnboarding && (
                <div className="mt-2 space-y-1.5">
                  <div className="flex gap-1">
                    {[1, 2, 3].map((step) => {
                      const active = strength >= step;
                      const barColor =
                        strength === 3
                          ? 'bg-emerald-400'
                          : strength === 2
                            ? 'bg-amber-400'
                            : 'bg-rose-400';
                      return (
                        <span
                          key={step}
                          className={`h-1 flex-1 rounded-full transition-colors ${
                            active ? barColor : 'bg-white/[0.07]'
                          }`}
                        />
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span
                      className={`inline-flex items-center gap-1 ${
                        passwordLongEnough ? 'text-emerald-300/90' : 'text-[#6c7387]'
                      }`}
                    >
                      {passwordLongEnough && <Check className="h-3 w-3" />}
                      {t('auth.passwordHint')}
                    </span>
                    {password.length > 0 && (
                      <span
                        className={
                          strength === 3
                            ? 'text-emerald-300'
                            : strength === 2
                              ? 'text-amber-300'
                              : 'text-rose-300'
                        }
                      >
                        {strengthLabel}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {isOnboarding && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label htmlFor="auth-confirm" className="text-xs font-medium text-[#9aa1b4]">
                    {t('auth.confirmPassword')}
                  </label>
                  {confirmMismatch && (
                    <span className="text-[11px] text-rose-300">{t('auth.passwordMismatch')}</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-confirm"
                    type={showConfirm ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    onKeyUp={handleKeyModifiers}
                    onKeyDown={handleKeyModifiers}
                    placeholder={t('auth.passwordPlaceholder')}
                    autoComplete="new-password"
                    required
                    className={`${fieldCls} pr-10 ${
                      confirmMismatch ? 'border-rose-400/45 focus:border-rose-400/65' : ''
                    }`}
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="absolute top-1/2 right-1.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[#666d80] transition-colors hover:bg-white/[0.06] hover:text-[#d0d5e2]"
                  >
                    {showConfirm ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {cooldownSecs > 0 && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3 py-2.5 text-xs text-amber-200 tabular-nums"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
              <span>{t('auth.rateLimited', { secs: cooldownSecs })}</span>
            </div>
          )}

          {errorMsg && cooldownSecs === 0 && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-400/25 bg-rose-500/[0.08] px-3 py-2.5 text-xs text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
              <span>{errorMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-indigo-400/30 bg-[#6e6af6] px-4 text-[13.5px] font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] transition-all hover:bg-[#7b77ff] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>{isOnboarding ? t('auth.saving') : t('auth.signingIn')}</span>
              </>
            ) : cooldownSecs > 0 ? (
              <span className="tabular-nums">{t('auth.retryIn', { secs: cooldownSecs })}</span>
            ) : (
              <>
                <span>
                  {mustChangeCredentials
                    ? t('auth.saveContinue')
                    : needsSetup
                      ? t('auth.createAccount')
                      : t('auth.signIn')}
                </span>
                <ArrowRight className="h-3.5 w-3.5 opacity-80" />
              </>
            )}
          </button>

          {mustChangeCredentials && onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 pt-0.5 text-xs text-[#6f768a] transition-colors hover:text-[#c8cdd8]"
            >
              <LogOut className="h-3 w-3" />
              <span>{t('auth.signOut')}</span>
            </button>
          )}
        </form>

        <div className="mt-5 text-center text-[11px] text-[#4e5568]">
          Raddy Panel{panelVersion ? ` · v${panelVersion}` : ''}
        </div>
      </div>
    </div>
  );
}
