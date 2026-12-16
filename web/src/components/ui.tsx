import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Loader2, X } from 'lucide-react';

/** Keeps an overlay mounted briefly while playing its close animation. */
function usePresence(open: boolean, durationMs = 170) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    } else {
      setVisible(false);
      const timer = setTimeout(() => setRendered(false), durationMs);
      return () => clearTimeout(timer);
    }
  }, [open, durationMs]);

  return { rendered, visible };
}

function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [locked]);
}

export function IconBtn({
  icon,
  title,
  onClick,
  disabled,
  active,
  danger,
  size = 'md',
}: {
  icon: ReactNode;
  title?: string;
  onClick?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  active?: boolean;
  danger?: boolean;
  size?: 'sm' | 'md';
}) {
  const dims = size === 'sm' ? 'h-7 w-7 rounded-md' : 'h-8 w-8 rounded-lg';
  const tone = danger
    ? 'border-[#332026] bg-[#1e1518] text-rose-400 hover:border-rose-500/40 hover:bg-[#29191e]'
    : active
      ? 'border-[#3a4150] bg-[#252a34] text-white'
      : 'border-[#242832] bg-[#181b22] text-zinc-400 hover:border-[#323846] hover:bg-[#1f232c] hover:text-zinc-100';
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center justify-center border transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${dims} ${tone}`}
    >
      {icon}
    </button>
  );
}

export function StatusDot({ status }: { status: string }) {
  const colors: Record<string, string> = {
    online: 'bg-emerald-400',
    applied: 'bg-emerald-400',
    synced: 'bg-emerald-400',
    degraded: 'bg-amber-400',
    drifted: 'bg-amber-400',
    pending: 'bg-amber-400',
    rolled_back: 'bg-amber-400',
    offline: 'bg-rose-400',
    failed: 'bg-rose-400',
    unknown: 'bg-zinc-500',
  };
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full transition-colors ${colors[status] ?? colors.unknown}`}
    />
  );
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const styles: Record<string, string> = {
    online: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
    applied: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
    synced: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
    degraded: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    drifted: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    pending: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    rolled_back: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    offline: 'border-rose-500/25 bg-rose-500/10 text-rose-300',
    failed: 'border-rose-500/25 bg-rose-500/10 text-rose-300',
    unknown: 'border-[#272b36] bg-[#1a1d24] text-zinc-400',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
        styles[status] ?? styles.unknown
      }`}
    >
      <StatusDot status={status} />
      {label ?? status.replace('_', ' ')}
    </span>
  );
}

export function PageHeader({
  title,
  breadcrumb,
  description,
  actions,
}: {
  title: string;
  breadcrumb?: ReactNode;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex min-h-[52px] flex-wrap items-center justify-between gap-3 border-b border-[#20242d] pb-3.5">
      <div className="min-w-0">
        {breadcrumb && <div className="mb-1 flex items-center gap-1.5 text-xs">{breadcrumb}</div>}
        <h1 className="truncate text-base font-semibold tracking-tight text-zinc-100">{title}</h1>
        {description && <p className="mt-0.5 truncate text-xs text-zinc-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  hint,
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`rounded-lg border border-[#222630] bg-[#15181f] px-4 py-3 text-left transition-colors duration-150 ${
        onClick ? 'hover:border-[#323846] hover:bg-[#191d26]' : ''
      }`}
    >
      <div className="text-[11px] font-medium text-zinc-500">{label}</div>
      <div className="mt-1 truncate text-lg font-semibold tracking-tight text-zinc-100 tabular-nums">
        {value}
      </div>
      {hint && <div className="mt-0.5 truncate text-[11px] text-zinc-500">{hint}</div>}
    </Tag>
  );
}

export function ProgressBar({ value, max = 100 }: { value: number; max?: number }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const bar = pct >= 85 ? 'bg-rose-400' : pct >= 65 ? 'bg-amber-400' : 'bg-emerald-400';
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-[#242832]">
      <div
        className={`h-full rounded-full transition-[width,background-color] duration-300 ease-out ${bar}`}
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
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 ${
        checked ? 'bg-emerald-500' : 'bg-[#2a2f3a]'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform duration-150 ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  headerExtra,
  headerBottom,
  size = 'md',
  zIndexClass = 'z-50',
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  headerExtra?: ReactNode;
  headerBottom?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  zIndexClass?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { rendered, visible } = usePresence(open, 170);
  useBodyScrollLock(rendered);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!rendered) return null;

  const widths = {
    sm: 'max-w-md',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
    '2xl': 'max-w-[820px]',
  };

  return createPortal(
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center p-4 transition-opacity duration-150 ease-out ${
        visible ? 'bg-black/70 opacity-100' : 'bg-black/0 opacity-0'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex max-h-[88vh] w-full flex-col overflow-hidden rounded-xl border border-[#262b36] bg-[#14171d] shadow-2xl shadow-black/80 transition-all duration-150 ease-out ${
          widths[size]
        } ${visible ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-2 scale-[0.98] opacity-0'}`}
      >
        <div className="shrink-0 border-b border-[#222630] bg-[#12151b]">
          <div className="flex items-center justify-between gap-4 px-5 pt-4 pb-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-zinc-100">{title}</h2>
                {headerExtra}
              </div>
              {subtitle && (
                <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">{subtitle}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="shrink-0 rounded-md p-1 text-zinc-500 transition-colors hover:bg-[#222630] hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {headerBottom && <div className="px-5">{headerBottom}</div>}
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#222630] bg-[#111419] px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { rendered, visible } = usePresence(open, 200);
  useBodyScrollLock(rendered);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!rendered) return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex justify-end transition-colors duration-200 ease-out ${
        visible ? 'bg-black/65' : 'bg-black/0'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex h-full w-full max-w-[520px] flex-col border-l border-[#262b36] bg-[#14171d] shadow-2xl shadow-black/80 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          visible ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#222630] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-zinc-100">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-[#222630] hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
        {footer && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#222630] bg-[#111419] px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

export function ConfirmDialog({
  options,
  onClose,
}: {
  options: ConfirmOptions | null;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const lastOptionsRef = useRef<ConfirmOptions | null>(null);
  if (options) lastOptionsRef.current = options;
  const active = options ?? lastOptionsRef.current;

  const run = async () => {
    if (!active) return;
    setBusy(true);
    try {
      await active.onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(options)}
      onClose={() => {
        if (!busy) onClose();
      }}
      size="sm"
      zIndexClass="z-[70]"
      title={active?.title ?? ''}
      footer={
        <>
          <button type="button" disabled={busy} onClick={onClose} className={btnGhostCls}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className={active?.danger ? btnDangerCls : btnPrimaryCls}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {active?.confirmLabel ?? 'Confirm'}
          </button>
        </>
      }
    >
      <p className="text-xs leading-relaxed text-zinc-400">{active?.description}</p>
    </Modal>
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
    <div className="overflow-hidden rounded-lg border border-[#242832] bg-[#0f1115]">
      <div className="flex items-center justify-between border-b border-[#20242d] px-3 py-2">
        <span className="font-mono text-[11px] text-zinc-400">{label ?? 'Snippet'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded border border-[#2a2f3a] bg-[#181b22] px-2 py-0.5 text-[11px] text-zinc-300 transition-colors hover:bg-[#222630]"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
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
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#262b36] bg-[#13161c] px-6 py-14 text-center">
      <h3 className="text-sm font-medium text-zinc-200">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-zinc-500">{description}</p>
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
  'w-full rounded-lg border border-[#262b36] bg-[#101217] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 transition-colors duration-150 focus:border-[#4b5568] focus:outline-none';

export const btnPrimaryCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors duration-150 hover:bg-white disabled:cursor-not-allowed disabled:opacity-45';

export const btnGhostCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#262b36] bg-[#181b22] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors duration-150 hover:border-[#343b49] hover:bg-[#1f232c] disabled:cursor-not-allowed disabled:opacity-45';

export const btnDangerCls =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/12 px-3 py-1.5 text-xs font-medium text-rose-300 transition-colors duration-150 hover:bg-rose-500/22 disabled:cursor-not-allowed disabled:opacity-45';
