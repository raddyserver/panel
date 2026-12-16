import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, X } from 'lucide-react';

export function StatusDot({ status }: { status: string }) {
  const styles: Record<string, string> = {
    online: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]',
    applied: 'bg-emerald-400',
    degraded: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.6)]',
    pending: 'bg-amber-400',
    rolled_back: 'bg-amber-400',
    offline: 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.6)]',
    failed: 'bg-rose-400',
    unknown: 'bg-slate-500',
  };
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${styles[status] ?? styles.unknown}`} />;
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const styles: Record<string, string> = {
    online: 'bg-emerald-500/12 text-emerald-300 ring-emerald-500/25',
    applied: 'bg-emerald-500/12 text-emerald-300 ring-emerald-500/25',
    synced: 'bg-emerald-500/12 text-emerald-300 ring-emerald-500/25',
    degraded: 'bg-amber-500/12 text-amber-300 ring-amber-500/25',
    drifted: 'bg-amber-500/12 text-amber-300 ring-amber-500/25',
    pending: 'bg-amber-500/12 text-amber-300 ring-amber-500/25',
    rolled_back: 'bg-amber-500/12 text-amber-300 ring-amber-500/25',
    offline: 'bg-rose-500/12 text-rose-300 ring-rose-500/25',
    failed: 'bg-rose-500/12 text-rose-300 ring-rose-500/25',
    unknown: 'bg-slate-500/12 text-slate-400 ring-slate-500/20',
  };
  const dotStatus = status === 'synced' ? 'online' : status === 'drifted' ? 'degraded' : status;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ring-1 ring-inset ${
        styles[status] ?? styles.unknown
      }`}
    >
      <StatusDot status={dotStatus} />
      {label ?? status.replace('_', ' ')}
    </span>
  );
}

export function PageHeader({
  icon,
  title,
  description,
  actions,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.06] bg-[#121824] px-5 py-3.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-400 ring-1 ring-inset ring-sky-500/20">
          {icon}
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight text-slate-100">
            {title}
          </h1>
          {description && (
            <p className="truncate font-mono text-[11px] text-slate-500">{description}</p>
          )}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function OverlayHeader({
  icon,
  tone = 'sky',
  title,
  subtitle,
  badge,
}: {
  icon: ReactNode;
  tone?: 'sky' | 'emerald' | 'amber' | 'rose' | 'violet';
  title: string;
  subtitle?: string;
  badge?: ReactNode;
}) {
  const tones = {
    sky: 'bg-sky-500/15 text-sky-400 ring-sky-500/25',
    emerald: 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/25',
    amber: 'bg-amber-500/15 text-amber-400 ring-amber-500/25',
    rose: 'bg-rose-500/15 text-rose-400 ring-rose-500/25',
    violet: 'bg-violet-500/15 text-violet-400 ring-violet-500/25',
  };
  return (
    <div className="flex items-center gap-3">
      <div
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${tones[tone]}`}
      >
        {icon}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="truncate text-sm font-semibold text-slate-100">{title}</h2>
          {badge}
        </div>
        {subtitle && <p className="mt-0.5 truncate text-xs text-slate-400">{subtitle}</p>}
      </div>
    </div>
  );
}

export function Modal({
  open,
  onClose,
  header,
  title,
  subtitle,
  size = 'md',
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  header?: ReactNode;
  title?: string;
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const widths = {
    sm: 'max-w-md',
    md: 'max-w-xl',
    lg: 'max-w-3xl',
    xl: 'max-w-4xl',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#121824] shadow-2xl shadow-black/70 ${widths[size]}`}
      >
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
          {header ?? (
            <div>
              <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
              {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-white/[0.07] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] bg-[#0f141f] px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  header,
  children,
}: {
  open: boolean;
  onClose: () => void;
  header: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-md flex-col border-l border-white/[0.08] bg-[#121824] shadow-2xl shadow-black/70">
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
          {header}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.07] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function ProgressBar({
  value,
  max = 100,
  tone = 'sky',
}: {
  value: number;
  max?: number;
  tone?: 'sky' | 'emerald' | 'amber' | 'rose' | 'auto';
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const resolved = tone === 'auto' ? (pct >= 85 ? 'rose' : pct >= 65 ? 'amber' : 'emerald') : tone;
  const barColors = {
    sky: 'bg-sky-400',
    emerald: 'bg-emerald-400',
    amber: 'bg-amber-400',
    rose: 'bg-rose-400',
  };
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
      <div
        className={`h-full rounded-full transition-all duration-300 ${barColors[resolved]}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function MetricCard({
  icon,
  label,
  value,
  hint,
  tone = 'sky',
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
  tone?: 'sky' | 'emerald' | 'amber' | 'rose' | 'violet';
}) {
  const tones = {
    sky: 'bg-sky-500/12 text-sky-400 ring-sky-500/20',
    emerald: 'bg-emerald-500/12 text-emerald-400 ring-emerald-500/20',
    amber: 'bg-amber-500/12 text-amber-400 ring-amber-500/20',
    rose: 'bg-rose-500/12 text-rose-400 ring-rose-500/20',
    violet: 'bg-violet-500/12 text-violet-400 ring-violet-500/20',
  };
  return (
    <div className="flex items-center gap-3.5 rounded-2xl border border-white/[0.06] bg-[#121824] p-4 transition hover:border-white/[0.11]">
      <div
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset ${tones[tone]}`}
      >
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-slate-400">{label}</div>
        <div className="mt-0.5 truncate text-lg font-semibold tracking-tight text-slate-100 tabular-nums">
          {value}
        </div>
        {hint && <div className="truncate text-[11px] text-slate-500">{hint}</div>}
      </div>
    </div>
  );
}

export function CopyBox({
  label,
  value,
  onCopy,
}: {
  label?: string;
  value: string;
  onCopy?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(value);
    setCopied(true);
    onCopy?.();
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="overflow-hidden rounded-xl border border-sky-500/25 bg-[#0a0e16]">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-3.5 py-2">
        <span className="text-xs font-medium text-sky-300">{label ?? 'Snippet'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-md bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-white/[0.12]"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="max-h-52 overflow-auto p-3.5 font-mono text-[11px] leading-relaxed text-slate-300">
        {value}
      </pre>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#111722]/60 px-6 py-14 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/10 text-sky-400">
        {icon}
      </div>
      <h3 className="text-sm font-semibold text-slate-200">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-slate-400">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function formatUptime(secs?: number): string {
  if (!secs || secs <= 0) return '—';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diff < 10) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export const inputCls =
  'w-full rounded-lg border border-white/[0.09] bg-[#0c1018] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 transition focus:border-sky-500/60 focus:outline-none focus:ring-2 focus:ring-sky-500/15';

export const btnPrimaryCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50';

export const btnSoftCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500/12 px-3 py-2 text-xs font-medium text-sky-300 ring-1 ring-inset ring-sky-500/25 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-50';

export const btnGhostCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-white/[0.16] hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-50';

export const btnDangerCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50';
