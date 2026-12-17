import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Loader2, X } from 'lucide-react';

/** Keeps an overlay mounted briefly while playing its close animation. */
function usePresence(open: boolean, durationMs = 200) {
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

/** Liquid stretch sliding pill indicator (A2) — direct DOM ref for silky 60fps in WebKit/Chrome. */
export function useLiquidPill<T extends string>(activeKey: T) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const itemRefs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const activeKeyRef = useRef<T>(activeKey);
  const prevRectRef = useRef<{ left: number; width: number } | null>(null);
  const timerRef = useRef<number | null>(null);

  activeKeyRef.current = activeKey;

  const snapCurrent = useCallback(() => {
    const el = itemRefs.current[activeKeyRef.current];
    const pill = pillRef.current;
    if (!el || !pill) return;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const left = el.offsetLeft;
    const width = el.offsetWidth;
    prevRectRef.current = { left, width };
    pill.style.transition = 'none';
    pill.style.width = `${width}px`;
    pill.style.transform = `translate3d(${left}px, 0, 0)`;
    pill.style.opacity = '1';
  }, []);

  useLayoutEffect(() => {
    const el = itemRefs.current[activeKey];
    const pill = pillRef.current;
    if (!el || !pill) return;

    const toLeft = el.offsetLeft;
    const toWidth = el.offsetWidth;
    const prev = prevRectRef.current;

    if (!prev) {
      prevRectRef.current = { left: toLeft, width: toWidth };
      pill.style.transition = 'none';
      pill.style.width = `${toWidth}px`;
      pill.style.transform = `translate3d(${toLeft}px, 0, 0)`;
      pill.style.opacity = '1';
      return;
    }

    if (prev.left === toLeft && prev.width === toWidth) return;

    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const fromLeft = prev.left;
    const fromRight = fromLeft + prev.width;
    const toRight = toLeft + toWidth;
    const movingRight = toLeft > fromLeft;

    const bridgeLeft = movingRight ? fromLeft + (toLeft - fromLeft) * 0.15 : toLeft;
    const bridgeWidth = Math.max(
      toWidth,
      movingRight ? toRight - bridgeLeft : fromRight - (fromRight - toRight) * 0.15 - toLeft,
    );

    prevRectRef.current = { left: toLeft, width: toWidth };

    // Ensure WebKit commits starting frame before beginning transition
    void pill.offsetWidth;

    pill.style.transition =
      'transform 135ms cubic-bezier(0.32, 0, 0.67, 0), width 135ms cubic-bezier(0.32, 0, 0.67, 0)';
    pill.style.width = `${bridgeWidth}px`;
    pill.style.transform = `translate3d(${bridgeLeft}px, 0, 0)`;
    pill.style.opacity = '1';

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const p = pillRef.current;
      if (!p) return;
      p.style.transition =
        'transform 240ms cubic-bezier(0.22, 1, 0.36, 1), width 240ms cubic-bezier(0.22, 1, 0.36, 1)';
      p.style.width = `${toWidth}px`;
      p.style.transform = `translate3d(${toLeft}px, 0, 0)`;
    }, 105);
  }, [activeKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let lastWidth = container.offsetWidth;
    const ro = new ResizeObserver(() => {
      const nextWidth = container.offsetWidth;
      if (nextWidth !== lastWidth) {
        lastWidth = nextWidth;
        snapCurrent();
      }
    });
    ro.observe(container);
    window.addEventListener('resize', snapCurrent);
    document.fonts?.ready.then(() => {
      if (!timerRef.current) snapCurrent();
    });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', snapCurrent);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [snapCurrent]);

  const registerItem = (key: T) => (el: HTMLButtonElement | null) => {
    itemRefs.current[key] = el;
  };

  return { containerRef, pillRef, registerItem };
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
  const dims = size === 'sm' ? 'h-8 w-8 rounded-xl' : 'h-9 w-9 rounded-xl';
  const tone = danger
    ? 'border-transparent bg-transparent text-[#838a9c] hover:bg-rose-500/12 hover:text-rose-300'
    : active
      ? 'border-white/[0.12] bg-white/[0.09] text-white'
      : 'border-white/[0.06] bg-white/[0.03] text-[#8b93a7] hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-white';
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center justify-center border transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${dims} ${tone}`}
    >
      {icon}
    </button>
  );
}

export function StatusDot({ status, glow = false }: { status: string; glow?: boolean }) {
  const colors: Record<string, string> = {
    online: glow
      ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.48)]'
      : 'bg-emerald-400',
    applied: 'bg-emerald-400',
    synced: 'bg-emerald-400',
    degraded: 'bg-amber-400',
    drifted: 'bg-amber-400',
    pending: 'bg-amber-400',
    rolled_back: 'bg-amber-400',
    offline: 'bg-rose-400',
    failed: 'bg-rose-400',
    unknown: 'bg-[#697084]',
  };
  return (
    <span
      className={`inline-block h-2 w-2 shrink-0 rounded-full transition-colors ${colors[status] ?? colors.unknown}`}
    />
  );
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const styles: Record<string, string> = {
    online: 'bg-emerald-500/12 text-emerald-300 border-emerald-400/20',
    applied: 'bg-emerald-500/12 text-emerald-300 border-emerald-400/20',
    synced: 'bg-emerald-500/12 text-emerald-300 border-emerald-400/20',
    degraded: 'bg-amber-500/14 text-amber-300 border-amber-400/25',
    drifted: 'bg-amber-500/14 text-amber-300 border-amber-400/25',
    pending: 'bg-amber-500/14 text-amber-300 border-amber-400/25',
    rolled_back: 'bg-amber-500/14 text-amber-300 border-amber-400/25',
    offline: 'bg-rose-500/14 text-rose-300 border-rose-400/25',
    failed: 'bg-rose-500/14 text-rose-300 border-rose-400/25',
    unknown: 'bg-white/[0.05] text-[#98a0b4] border-white/[0.08]',
  };
  const labels: Record<string, string> = {
    online: 'Онлайн',
    offline: 'Офлайн',
    degraded: 'Проблема',
    unknown: 'Неизвестно',
    applied: 'Применено',
    failed: 'Ошибка',
    pending: 'Ожидание',
    rolled_back: 'Откат',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
        styles[status] ?? styles.unknown
      }`}
    >
      <StatusDot status={status} />
      {label ?? labels[status] ?? status.replace('_', ' ')}
    </span>
  );
}

export function PageHeader({
  title,
  breadcrumb,
  actions,
}: {
  title: string;
  breadcrumb?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        {breadcrumb && <div className="mb-1 flex items-center gap-1.5 text-xs">{breadcrumb}</div>}
        <h1 className="truncate text-lg font-medium tracking-tight text-[#f4f5f8]">{title}</h1>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  hint,
  tone = 'default',
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'default' | 'warn';
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`rounded-2xl border p-4 text-left transition-all duration-150 ${
        tone === 'warn'
          ? 'border-amber-400/20 bg-[#171a21]'
          : 'border-white/[0.06] bg-[#171a21]'
      } ${onClick ? 'hover:border-indigo-400/35 hover:bg-[#1a1e27]' : ''}`}
    >
      <div className="text-[11px] font-medium text-[#7e8599]">{label}</div>
      <div
        className={`mt-1.5 truncate text-xl font-medium tracking-tight tabular-nums ${
          tone === 'warn' ? 'text-amber-200' : 'text-[#f4f5f8]'
        }`}
      >
        {value}
      </div>
      {hint && (
        <div
          className={`mt-1 truncate text-[11px] tabular-nums ${
            tone === 'warn' ? 'text-amber-300/80' : 'text-[#7e8599]'
          }`}
        >
          {hint}
        </div>
      )}
    </Tag>
  );
}

export function ProgressBar({
  value,
  max = 100,
  color = 'auto',
}: {
  value: number;
  max?: number;
  color?: 'auto' | 'indigo' | 'emerald';
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const bar =
    color === 'indigo'
      ? pct >= 85
        ? 'bg-rose-400'
        : pct >= 70
          ? 'bg-amber-400'
          : 'bg-indigo-400/80'
      : color === 'emerald'
        ? pct >= 85
          ? 'bg-rose-400'
          : pct >= 70
            ? 'bg-amber-400'
            : 'bg-emerald-400/75'
        : pct >= 85
          ? 'bg-rose-400'
          : pct >= 65
            ? 'bg-amber-400'
            : 'bg-emerald-400/80';
  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
      <div
        className={`h-full rounded-full transition-[width,background-color] duration-300 ease-out ${bar}`}
        style={{ width: `${Math.max(pct, pct > 0 ? 4 : 0)}%` }}
      />
    </div>
  );
}

export function Sparkline({
  data,
  color = '#818CF8',
  width = 72,
  height = 20,
}: {
  data: number[];
  color?: string;
  width?: number;
  height?: number;
}) {
  const gradId = useId();
  const series = data.length >= 2 ? data : [0, 0];
  const max = Math.max(...series);
  const min = Math.min(...series);
  const range = max - min;

  const pts = series
    .map((v, i) => {
      const x = (i / (series.length - 1)) * width;
      const norm = range > 0 ? (v - min) / range : 0.35;
      const y = height - 2 - norm * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 overflow-visible"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.24" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${height} ${pts} ${width},${height}`} fill={`url(#${gradId})`} />
      <polyline
        points={pts}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function AreaChart({
  primary,
  secondary,
  height = 148,
}: {
  primary: number[];
  secondary?: number[];
  height?: number;
}) {
  const idA = useId();
  const idB = useId();
  const w = 540;
  const h = height;

  const s1 = primary.length >= 2 ? primary : [0, 0];
  const s2 = secondary && secondary.length >= 2 ? secondary : undefined;
  const allVals = s2 ? [...s1, ...s2] : s1;
  const max = Math.max(...allVals, 1);

  const toPts = (arr: number[]) =>
    arr
      .map((v, i) => {
        const x = (i / (arr.length - 1)) * w;
        const y = h - 10 - (v / max) * (h - 24);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  const p1 = toPts(s1);
  const p2 = s2 ? toPts(s2) : null;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full overflow-visible" style={{ height }}>
      <defs>
        <linearGradient id={idA} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#818CF8" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#818CF8" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={idB} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#34D399" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#34D399" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((r) => (
        <line
          key={r}
          x1="0"
          y1={(h * r).toFixed(1)}
          x2={w}
          y2={(h * r).toFixed(1)}
          stroke="rgba(255,255,255,0.05)"
          strokeDasharray="3 4"
        />
      ))}
      {p2 && (
        <>
          <polygon points={`0,${h} ${p2} ${w},${h}`} fill={`url(#${idB})`} />
          <polyline
            points={p2}
            fill="none"
            stroke="#34D399"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.85"
          />
        </>
      )}
      <polygon points={`0,${h} ${p1} ${w},${h}`} fill={`url(#${idA})`} />
      <polyline
        points={p1}
        fill="none"
        stroke="#818CF8"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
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
        checked ? 'bg-indigo-500' : 'bg-white/[0.12]'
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
        visible ? 'bg-[#090b10]/70 opacity-100 backdrop-blur-[3px]' : 'bg-[#090b10]/0 opacity-0'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#171a21] shadow-2xl shadow-black/75 transition-all duration-150 ease-out ${
          widths[size]
        } ${visible ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-2 scale-[0.98] opacity-0'}`}
      >
        <div className="shrink-0 border-b border-white/[0.06] bg-[#14171f]">
          <div className="flex items-center justify-between gap-4 px-6 py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-[15px] font-medium text-white">{title}</h2>
                {headerExtra}
              </div>
              {subtitle && (
                <p className="mt-0.5 truncate text-xs text-[#7e8599]">{subtitle}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="shrink-0 rounded-xl bg-white/[0.04] p-2 text-[#9ca3b5] transition-colors hover:bg-white/[0.09] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {headerBottom && <div className="px-6">{headerBottom}</div>}
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.06] bg-[#13161d] px-6 py-3.5">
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
  subtitleNode,
  headerExtra,
  headerActions,
  headerBottom,
  widthClass = 'max-w-[540px]',
  zIndexClass = 'z-50',
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  subtitleNode?: ReactNode;
  headerExtra?: ReactNode;
  headerActions?: ReactNode;
  headerBottom?: ReactNode;
  widthClass?: string;
  zIndexClass?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { rendered, visible } = usePresence(open, 240);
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
      className={`fixed inset-0 ${zIndexClass} flex justify-end p-0 transition-colors duration-200 ease-out sm:p-3 ${
        visible ? 'bg-[#080a0f]/55 backdrop-blur-[2px]' : 'bg-[#080a0f]/0'
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`flex h-full w-full ${widthClass} flex-col overflow-hidden border-l border-white/[0.09] bg-[#161922]/95 shadow-[-20px_0_60px_rgba(0,0,0,0.65)] backdrop-blur-2xl transition-transform duration-240 ease-[cubic-bezier(0.22,1,0.36,1)] sm:rounded-2xl sm:border ${
          visible ? 'translate-x-0' : 'translate-x-[104%]'
        }`}
      >
        <div className="shrink-0 border-b border-white/[0.06] bg-white/[0.015]">
          <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-[16px] font-medium tracking-tight text-white">
                  {title}
                </h2>
                {headerExtra}
              </div>
              {subtitleNode ? (
                <div className="mt-1.5">{subtitleNode}</div>
              ) : (
                subtitle && (
                  <p className="mt-1 truncate text-xs text-[#7e8599] tabular-nums">{subtitle}</p>
                )
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerActions}
              <button
                type="button"
                onClick={onClose}
                aria-label="Закрыть"
                className="rounded-xl bg-white/[0.04] p-2 text-[#8b93a7] transition-colors hover:bg-white/[0.09] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          {headerBottom && <div className="px-6 pb-3.5">{headerBottom}</div>}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-white/[0.06] bg-[#12151d]/90 px-6 py-3.5">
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
            Отмена
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className={active?.danger ? btnDangerCls : btnPrimaryCls}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {active?.confirmLabel ?? 'Подтвердить'}
          </button>
        </>
      }
    >
      <p className="text-xs leading-relaxed text-[#98a0b4]">{active?.description}</p>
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
    <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#101319]">
      <div className="flex items-center justify-between border-b border-white/[0.05] px-4 py-2.5">
        <span className="text-[11px] font-medium text-[#8b93a7]">{label ?? 'Фрагмент'}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-[#d1d5db] transition-colors hover:bg-white/[0.1] hover:text-white"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Скопировано' : 'Копировать'}
        </button>
      </div>
      <pre className="code-font max-h-56 overflow-auto p-4 text-[11.5px] leading-relaxed text-[#c8cdd8]">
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
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#151821]/70 px-6 py-14 text-center">
      <h3 className="text-sm font-medium text-[#eceef2]">{title}</h3>
      <p className="mt-1 max-w-sm text-xs text-[#7e8599]">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function formatUptime(secs?: number): string {
  if (!secs || secs <= 0) return '—';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}д ${h}ч`;
  if (h > 0) return `${h}ч ${m}м`;
  return `${Math.max(1, m)}м`;
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'никогда';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diff < 10) return 'только что';
  if (diff < 60) return `${diff}с назад`;
  if (diff < 3600) return `${Math.floor(diff / 60)}м назад`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}ч назад`;
  return `${Math.floor(diff / 86400)}д назад`;
}

export function regionFlag(region?: string): string {
  const code = (region ?? '').trim().toUpperCase().slice(0, 2);
  if (!/^[A-Z]{2}$/.test(code)) return '';
  const map: Record<string, string> = {
    DE: '🇩🇪',
    NL: '🇳🇱',
    RU: '🇷🇺',
    FI: '🇫🇮',
    US: '🇺🇸',
    GB: '🇬🇧',
    UK: '🇬🇧',
    FR: '🇫🇷',
    PL: '🇵🇱',
    SE: '🇸🇪',
    NO: '🇳🇴',
    SG: '🇸🇬',
    JP: '🇯🇵',
    CH: '🇨🇭',
    AT: '🇦🇹',
    IT: '🇮🇹',
    ES: '🇪🇸',
    TR: '🇹🇷',
    KZ: '🇰🇿',
    EE: '🇪🇪',
    LV: '🇱🇻',
    LT: '🇱🇹',
    CA: '🇨🇦',
    HK: '🇭🇰',
  };
  return map[code] ?? '';
}

export const inputCls =
  'w-full rounded-xl border border-white/[0.08] bg-[#12151c] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#62697d] transition-colors duration-150 focus:border-indigo-400/50 focus:outline-none';

export const btnPrimaryCls =
  'inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-500 px-3.5 py-2 text-xs font-medium text-white shadow-sm shadow-indigo-500/20 transition-all duration-150 hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-45';

export const btnGhostCls =
  'inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3.5 py-2 text-xs font-medium text-[#d1d5db] transition-all duration-150 hover:border-white/[0.12] hover:bg-white/[0.08] hover:text-white disabled:cursor-not-allowed disabled:opacity-45';

export const btnDangerCls =
  'inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/12 px-3.5 py-2 text-xs font-medium text-rose-300 transition-all duration-150 hover:bg-rose-500/22 disabled:cursor-not-allowed disabled:opacity-45';
