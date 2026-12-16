import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy, X } from 'lucide-react';

export type Tone = 'teal' | 'sky' | 'blue' | 'violet' | 'amber' | 'rose' | 'gray';

const TONE_BOX: Record<Tone, string> = {
  teal: 'bg-teal-500/12 text-teal-400 border-teal-500/25',
  sky: 'bg-sky-500/12 text-sky-400 border-sky-500/25',
  blue: 'bg-blue-500/12 text-blue-400 border-blue-500/25',
  violet: 'bg-violet-500/12 text-violet-400 border-violet-500/25',
  amber: 'bg-amber-500/12 text-amber-400 border-amber-500/25',
  rose: 'bg-rose-500/12 text-rose-400 border-rose-500/25',
  gray: 'bg-white/[0.04] text-zinc-300 border-white/[0.08]',
};

const TONE_BTN: Record<Tone, string> = {
  teal: 'bg-teal-500/12 text-teal-300 border-teal-500/30 hover:bg-teal-500/22',
  sky: 'bg-sky-500/12 text-sky-300 border-sky-500/30 hover:bg-sky-500/22',
  blue: 'bg-blue-500/12 text-blue-300 border-blue-500/30 hover:bg-blue-500/22',
  violet: 'bg-violet-500/12 text-violet-300 border-violet-500/30 hover:bg-violet-500/22',
  amber: 'bg-amber-500/12 text-amber-300 border-amber-500/30 hover:bg-amber-500/22',
  rose: 'bg-rose-500/12 text-rose-300 border-rose-500/30 hover:bg-rose-500/22',
  gray: 'bg-[#20242c] text-zinc-300 border-white/[0.08] hover:bg-[#272c36] hover:text-white',
};

export function IconSquareBtn({
  icon,
  tone = 'gray',
  title,
  onClick,
  disabled,
  size = 'md',
}: {
  icon: ReactNode;
  tone?: Tone;
  title?: string;
  onClick?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
}) {
  const dims = size === 'sm' ? 'h-8 w-8 rounded-lg' : 'h-9 w-9 rounded-lg';
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center justify-center border transition disabled:cursor-not-allowed disabled:opacity-40 ${dims} ${TONE_BTN[tone]}`}
    >
      {icon}
    </button>
  );
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const styles: Record<string, string> = {
    online: 'bg-teal-500/12 text-teal-300 border-teal-500/25',
    applied: 'bg-teal-500/12 text-teal-300 border-teal-500/25',
    synced: 'bg-teal-500/12 text-teal-300 border-teal-500/25',
    degraded: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
    drifted: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
    pending: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
    rolled_back: 'bg-amber-500/12 text-amber-300 border-amber-500/25',
    offline: 'bg-rose-500/12 text-rose-300 border-rose-500/25',
    failed: 'bg-rose-500/12 text-rose-300 border-rose-500/25',
    unknown: 'bg-white/[0.04] text-zinc-400 border-white/[0.08]',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
        styles[status] ?? styles.unknown
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {label ?? status.replace('_', ' ')}
    </span>
  );
}

export function PageHeader({
  icon,
  tone = 'teal',
  title,
  description,
  actions,
}: {
  icon: ReactNode;
  tone?: Tone;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#181c23] px-4 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${TONE_BOX[tone]}`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-[15px] font-semibold tracking-tight text-zinc-100">
            {title}
          </h1>
          {description && (
            <p className="truncate font-mono text-[11px] text-zinc-500">{description}</p>
          )}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function OverlayHeader({
  icon,
  tone = 'teal',
  title,
  subtitle,
  extra,
}: {
  icon: ReactNode;
  tone?: Tone;
  title: string;
  subtitle?: string;
  extra?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${TONE_BOX[tone]}`}
      >
        {icon}
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="truncate text-[15px] font-semibold text-zinc-100">{title}</h2>
          {extra}
        </div>
        {subtitle && (
          <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">{subtitle}</p>
        )}
      </div>
    </div>
  );
}

export function MetricCard({
  icon,
  label,
  value,
  hint,
  tone = 'teal',
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint?: string;
  tone?: Tone;
}) {
  return (
    <div className="flex items-center gap-3.5 rounded-xl border border-white/[0.07] bg-[#181c23] px-4 py-3.5 transition hover:border-white/[0.12]">
      <div
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border ${TONE_BOX[tone]}`}
      >
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-xs text-zinc-400">{label}</div>
        <div className="mt-0.5 truncate text-lg font-bold tracking-tight text-zinc-100 tabular-nums">
          {value}
        </div>
        {hint && <div className="truncate text-[11px] text-zinc-500">{hint}</div>}
      </div>
    </div>
  );
}

export function ProgressBar({
  value,
  max = 100,
  tone = 'teal',
  height = 'h-1.5',
}: {
  value: number;
  max?: number;
  tone?: 'teal' | 'sky' | 'amber' | 'rose' | 'auto';
  height?: string;
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const resolved = tone === 'auto' ? (pct >= 85 ? 'rose' : pct >= 65 ? 'amber' : 'teal') : tone;
  const colors = {
    teal: 'bg-teal-400',
    sky: 'bg-sky-400',
    amber: 'bg-amber-400',
    rose: 'bg-rose-400',
  };
  return (
    <div className={`w-full overflow-hidden rounded-full bg-white/[0.07] ${height}`}>
      <div
        className={`h-full rounded-full transition-all duration-300 ${colors[resolved]}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition ${
        checked ? 'bg-teal-500' : 'bg-white/[0.12]'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function Modal({
  open,
  onClose,
  header,
  size = 'md',
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  header: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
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
    '2xl': 'max-w-[960px]',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-xl border border-white/[0.09] bg-[#161a21] shadow-2xl shadow-black/80 ${widths[size]}`}
      >
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.07] px-5 py-3.5">
          {header}
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] bg-[#14171d] px-5 py-3">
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
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  header: ReactNode;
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

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-[520px] flex-col border-l border-white/[0.09] bg-[#161a21] shadow-2xl shadow-black/80">
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-3.5">
          {header}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.07] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
        {footer && (
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] bg-[#14171d] px-5 py-3">
            {footer}
          </div>
        )}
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
    <div className="overflow-hidden rounded-lg border border-teal-500/25 bg-[#101318]">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-3 py-2">
        <span className="text-xs font-medium text-teal-300">{label ?? 'Snippet'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-md bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.12]"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-teal-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="max-h-52 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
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
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.08] bg-[#181c23]/60 px-6 py-14 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-teal-500/25 bg-teal-500/10 text-teal-400">
        {icon}
      </div>
      <h3 className="text-sm font-semibold text-zinc-200">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-zinc-400">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function formatUptime(secs?: number): string {
  if (!secs || secs <= 0) return '—';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatShortUptime(secs?: number): string {
  if (!secs || secs <= 0) return '—';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d`;
  if (h > 0) return `${h}h`;
  return `${Math.max(1, m)}m`;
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
  'w-full rounded-lg border border-white/[0.09] bg-[#12151b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 transition focus:border-teal-500/60 focus:outline-none focus:ring-2 focus:ring-teal-500/15';

export const btnPrimaryCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-teal-500/35 bg-teal-500/15 px-3.5 py-2 text-xs font-medium text-teal-300 transition hover:bg-teal-500/25 disabled:cursor-not-allowed disabled:opacity-45';

export const btnSolidCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-teal-400 disabled:cursor-not-allowed disabled:opacity-45';

export const btnGhostCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.09] bg-[#20242c] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-white/[0.16] hover:bg-[#272c36] disabled:cursor-not-allowed disabled:opacity-45';

export const btnDangerCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/12 px-3 py-2 text-xs font-medium text-rose-300 transition hover:bg-rose-500/22 disabled:cursor-not-allowed disabled:opacity-45';
