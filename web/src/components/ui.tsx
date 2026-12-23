import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Braces,
  Check,
  ChevronDown,
  Copy,
  File,
  Globe,
  GripVertical,
  Loader2,
  MoreHorizontal,
  Search,
  Sparkle,
  X,
} from 'lucide-react';
import { useI18n, type Locale, type TranslationKey } from '../i18n';

/** Keeps an overlay mounted briefly while playing its close animation. */
function usePresence(open: boolean, durationMs = 200) {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setVisible(true));
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    } else {
      setVisible(false);
      const timer = setTimeout(() => setRendered(false), durationMs);
      return () => clearTimeout(timer);
    }
  }, [open, durationMs]);

  return { rendered, visible };
}

let bodyScrollLockCount = 0;
let savedBodyOverflow = '';

export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    if (bodyScrollLockCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    bodyScrollLockCount += 1;
    return () => {
      bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
      if (bodyScrollLockCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }
    };
  }, [locked]);
}

const escapeLayerStack: Array<() => void> = [];
let escapeListenerAttached = false;

function handleGlobalEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  const top = escapeLayerStack[escapeLayerStack.length - 1];
  if (top) {
    e.preventDefault();
    top();
  }
}

/** Ensures Escape only closes the topmost open overlay (Modal / Drawer / Palette). */
export function useEscapeLayer(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const entry = () => onCloseRef.current();
    escapeLayerStack.push(entry);
    if (!escapeListenerAttached) {
      window.addEventListener('keydown', handleGlobalEscape);
      escapeListenerAttached = true;
    }
    return () => {
      const idx = escapeLayerStack.lastIndexOf(entry);
      if (idx !== -1) escapeLayerStack.splice(idx, 1);
      if (escapeLayerStack.length === 0 && escapeListenerAttached) {
        window.removeEventListener('keydown', handleGlobalEscape);
        escapeListenerAttached = false;
      }
    };
  }, [active]);
}

/** Liquid stretch sliding pill indicator (A2) — direct DOM ref for silky 60fps in WebKit/Chrome. */
export function useLiquidPill<T extends string>(activeKey: T) {
  const { locale } = useI18n();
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

  // Re-measure active pill cleanly whenever locale switches button label widths
  useLayoutEffect(() => {
    if (prevRectRef.current) {
      snapCurrent();
    }
  }, [locale, snapCurrent]);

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

export function AnimatedNumber({
  value,
  format = (v) => Math.round(v).toLocaleString(),
  duration = 540,
  className,
}: {
  value: number;
  format?: (v: number) => string;
  duration?: number;
  className?: string;
}) {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const currentRef = useRef<number>(value);
  const mountedRef = useRef<boolean>(false);
  const formatRef = useRef(format);
  formatRef.current = format;

  useLayoutEffect(() => {
    const el = spanRef.current;
    if (!el) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      currentRef.current = value;
      el.textContent = formatRef.current(value);
    }
  }, [value]);

  useEffect(() => {
    const el = spanRef.current;
    if (!el) return;

    const from = currentRef.current;
    const to = value;
    if (!Number.isFinite(from) || !Number.isFinite(to) || Math.abs(to - from) < 0.001) {
      currentRef.current = to;
      el.textContent = formatRef.current(to);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 3;
      const cur = from + (to - from) * eased;
      currentRef.current = cur;
      el.textContent = formatRef.current(cur);
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        currentRef.current = to;
        el.textContent = formatRef.current(to);
      }
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [value, duration]);

  return <span ref={spanRef} className={className} />;
}

export function StatusDot({
  status,
  glow = false,
  pulseKey,
}: {
  status: string;
  glow?: boolean;
  pulseKey?: number;
}) {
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
    <span className="relative inline-flex h-2 w-2 shrink-0 items-center justify-center">
      {pulseKey !== undefined && pulseKey > 0 && status === 'online' && (
        <span
          key={pulseKey}
          aria-hidden="true"
          className="animate-live-ripple pointer-events-none absolute inset-0 rounded-full bg-emerald-400/70"
        />
      )}
      <span
        className={`relative inline-block h-2 w-2 rounded-full transition-colors ${colors[status] ?? colors.unknown}`}
      />
    </span>
  );
}

export function LangSwitcher() {
  const { locale, toggleLocale, t } = useI18n();
  return (
    <button
      type="button"
      onClick={toggleLocale}
      title={t('nav.switchLang')}
      className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 text-xs font-medium text-[#98a0b4] transition-colors hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-white"
    >
      <Globe className="h-3.5 w-3.5 text-[#7e8599]" />
      <span>{locale.toUpperCase()}</span>
    </button>
  );
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const { t } = useI18n();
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
  const statusKeys: Record<string, TranslationKey> = {
    online: 'status.online',
    offline: 'status.offline',
    degraded: 'status.degraded',
    unknown: 'status.unknown',
    applied: 'status.applied',
    failed: 'status.failed',
    pending: 'status.pending',
    rolled_back: 'status.rolled_back',
  };
  const resolvedLabel = label ?? (statusKeys[status] ? t(statusKeys[status]) : status.replace('_', ' '));
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
        styles[status] ?? styles.unknown
      }`}
    >
      <StatusDot status={status} />
      {resolvedLabel}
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
    <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-3">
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
  value: ReactNode;
  hint?: ReactNode;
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
        className={`h-full rounded-full transition-[width,background-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${bar}`}
        style={{ width: `${Math.max(pct, pct > 0 ? 4 : 0)}%` }}
      />
    </div>
  );
}

export function CpuRamBars({
  cpu,
  memPct,
  className = 'w-[96px]',
}: {
  cpu: number | null;
  memPct: number | null;
  className?: string;
}) {
  return (
    <div
      title="CPU · RAM"
      className={`grid shrink-0 grid-cols-2 gap-2.5 tabular-nums ${className}`}
    >
      <div className="flex flex-col items-center gap-1.5">
        <span className="text-[11.5px] leading-none text-[#c8cdd8]">
          {cpu != null ? (
            <AnimatedNumber value={cpu} format={(v) => `${Math.round(v)}%`} />
          ) : (
            '—'
          )}
        </span>
        <ProgressBar value={cpu ?? 0} color="indigo" />
      </div>
      <div className="flex flex-col items-center gap-1.5">
        <span className="text-[11.5px] leading-none text-[#c8cdd8]">
          {memPct != null ? (
            <AnimatedNumber value={memPct} format={(v) => `${Math.round(v)}%`} />
          ) : (
            '—'
          )}
        </span>
        <ProgressBar value={memPct ?? 0} color="emerald" />
      </div>
    </div>
  );
}

export type ChartPoint = [number, number];

function resamplePoints(pts: ChartPoint[], count: number): ChartPoint[] {
  if (pts.length === count) return pts;
  if (pts.length < 2) {
    const p = pts[0] ?? [0, 0];
    return Array.from({ length: count }, () => [p[0], p[1]]);
  }
  const out: ChartPoint[] = [];
  for (let i = 0; i < count; i++) {
    const pos = (i / (count - 1)) * (pts.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(pts.length - 1, lo + 1);
    const frac = pos - lo;
    out.push([
      pts[lo][0] + (pts[hi][0] - pts[lo][0]) * frac,
      pts[lo][1] + (pts[hi][1] - pts[lo][1]) * frac,
    ]);
  }
  return out;
}

function buildSmoothPaths(pts: ChartPoint[], baseY: number): { line: string; area: string } {
  if (pts.length === 0) return { line: '', area: '' };
  if (pts.length === 1) {
    const [x, y] = pts[0];
    return {
      line: `M ${x.toFixed(1)},${y.toFixed(1)}`,
      area: `M ${x.toFixed(1)},${baseY} L ${x.toFixed(1)},${y.toFixed(1)} L ${x.toFixed(1)},${baseY} Z`,
    };
  }
  let line = `M ${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const loY = Math.min(p1[1], p2[1]);
    const hiY = Math.max(p1[1], p2[1]);
    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = Math.max(loY, Math.min(hiY, p1[1] + (p2[1] - p0[1]) / 6));
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = Math.max(loY, Math.min(hiY, p2[1] - (p3[1] - p1[1]) / 6));
    line += ` C ${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  const area = `${line} L ${last[0].toFixed(1)},${baseY} L ${first[0].toFixed(1)},${baseY} Z`;
  return { line, area };
}

function sampleCatmullRomY(pts: ChartPoint[], seg: number, u: number): number {
  const p0 = pts[Math.max(0, seg - 1)];
  const p1 = pts[seg];
  const p2 = pts[Math.min(pts.length - 1, seg + 1)];
  const p3 = pts[Math.min(pts.length - 1, seg + 2)];
  const loY = Math.min(p1[1], p2[1]);
  const hiY = Math.max(p1[1], p2[1]);
  const cp1y = Math.max(loY, Math.min(hiY, p1[1] + (p2[1] - p0[1]) / 6));
  const cp2y = Math.max(loY, Math.min(hiY, p2[1] - (p3[1] - p1[1]) / 6));
  const mt = 1 - u;
  return (
    mt * mt * mt * p1[1] +
    3 * mt * mt * u * cp1y +
    3 * mt * u * u * cp2y +
    u * u * u * p2[1]
  );
}

/**
 * Smooth continuous left-scrolling oscilloscope renderer for live streaming charts.
 * When a new sample arrives (ring-buffer shifted left by 1), the SVG <g> translates
 * smoothly left by 1 step over `scrollMs` (~5100ms to match the 5s polling cadence)
 * inside a clipPath, while the right-edge "pen" dot rides along the exact curve.
 */
export function useOscilloscopeSeries({
  values,
  padL,
  plotW,
  padT,
  plotH,
  baseY,
  minVal = 0,
  maxVal,
  resetKey = '',
  tickKey,
  scrollMs = 5100,
  onFrame,
}: {
  values: number[];
  padL: number;
  plotW: number;
  padT: number;
  plotH: number;
  baseY: number;
  minVal?: number;
  maxVal: number;
  resetKey?: string | number;
  tickKey?: string | number;
  scrollMs?: number;
  onFrame?: () => void;
}) {
  const groupRef = useRef<SVGGElement | null>(null);
  const lineRef = useRef<SVGPathElement | null>(null);
  const areaRef = useRef<SVGPathElement | null>(null);
  const dotRef = useRef<SVGCircleElement | null>(null);
  const dotHaloRef = useRef<SVGCircleElement | null>(null);

  const prevValuesRef = useRef<number[] | null>(null);
  const prevResetKeyRef = useRef<string | number>(resetKey);
  const prevLayoutRef = useRef<string>('');
  const currentTxRef = useRef<number>(0);
  const currentPtsRef = useRef<ChartPoint[]>([]);
  const currentStepWRef = useRef<number>(0);
  const currentBoundsRef = useRef<{ min: number; max: number }>({ min: minVal, max: maxVal });
  const onFrameRef = useRef(onFrame);
  useLayoutEffect(() => {
    onFrameRef.current = onFrame;
  });

  const count = values.length;
  const scrollable = count >= 3;
  const stepW = scrollable ? plotW / (count - 2) : count > 1 ? plotW / (count - 1) : plotW;
  const rightX = padL + plotW;

  const sampleYAtX = useCallback(
    (x: number): number | null => {
      const framePts = currentPtsRef.current;
      const frameStepW = currentStepWRef.current;
      if (framePts.length === 0) return null;
      if (framePts.length < 2 || frameStepW <= 0) return framePts[framePts.length - 1][1];
      const floatIdx = (x - currentTxRef.current - padL) / frameStepW;
      const maxSeg = framePts.length - 2;
      const seg = Math.max(0, Math.min(maxSeg, Math.floor(floatIdx)));
      const u = Math.max(0, Math.min(1, floatIdx - seg));
      return sampleCatmullRomY(framePts, seg, u);
    },
    [padL],
  );

  const makePts = useCallback(
    (vals: number[], lo: number, hi: number, frameStepW: number): ChartPoint[] => {
      const span = Math.max(1e-9, hi - lo);
      return vals.map((v, i) => {
        const norm = Math.max(0, Math.min(1, (v - lo) / span));
        return [padL + i * frameStepW, padT + (1 - norm) * plotH];
      });
    },
    [padL, padT, plotH],
  );

  const applyFrame = useCallback(
    (framePts: ChartPoint[], tx: number, frameStepW: number, rebuildPaths: boolean) => {
      currentTxRef.current = tx;
      currentPtsRef.current = framePts;
      currentStepWRef.current = frameStepW;
      if (rebuildPaths) {
        const { line, area } = buildSmoothPaths(framePts, baseY);
        lineRef.current?.setAttribute('d', line);
        areaRef.current?.setAttribute('d', area);
      }
      groupRef.current?.setAttribute('transform', `translate(${tx.toFixed(2)},0)`);
      if (framePts.length === 0) return;

      let penY = framePts[framePts.length - 1][1];
      if (framePts.length >= 3 && frameStepW > 0) {
        const floatIdx = (rightX - tx - padL) / frameStepW;
        const maxSeg = framePts.length - 2;
        const seg = Math.max(0, Math.min(maxSeg, Math.floor(floatIdx)));
        const u = Math.max(0, Math.min(1, floatIdx - seg));
        penY = sampleCatmullRomY(framePts, seg, u);
      }

      dotRef.current?.setAttribute('cx', rightX.toFixed(1));
      dotRef.current?.setAttribute('cy', penY.toFixed(1));
      dotHaloRef.current?.setAttribute('cx', rightX.toFixed(1));
      dotHaloRef.current?.setAttribute('cy', penY.toFixed(1));
      onFrameRef.current?.();
    },
    [baseY, padL, rightX],
  );

  const valSig = values.map((v) => v.toFixed(3)).join(',');
  const layoutSig = `${padL}:${plotW}:${padT}:${plotH}`;
  const boundsSig = `${minVal.toFixed(3)}:${maxVal.toFixed(3)}`;

  useLayoutEffect(() => {
    const prevVals = prevValuesRef.current;
    const resetChanged = prevResetKeyRef.current !== resetKey;
    const layoutChanged = prevLayoutRef.current !== '' && prevLayoutRef.current !== layoutSig;

    const isShiftByOne =
      scrollable &&
      !resetChanged &&
      !layoutChanged &&
      prevVals !== null &&
      prevVals.length === count &&
      prevVals.slice(1).every((v, i) => Math.abs(v - values[i]) < 1e-4);

    prevValuesRef.current = values.slice();
    prevResetKeyRef.current = resetKey;
    prevLayoutRef.current = layoutSig;

    if (!scrollable) {
      currentBoundsRef.current = { min: minVal, max: maxVal };
      const pts = makePts(values, minVal, maxVal, stepW);
      applyFrame(pts, 0, stepW, true);
      return;
    }

    if (!isShiftByOne) {
      // Initial render, tab switch, or container resize: snap cleanly to latest window
      currentBoundsRef.current = { min: minVal, max: maxVal };
      const pts = makePts(values, minVal, maxVal, stepW);
      applyFrame(pts, -stepW, stepW, true);
      return;
    }

    // Seamless oscilloscope scroll: carry exact leftover offset with zero jump,
    // and smoothly ease Y-scale if bounds changed instead of snapping.
    const startMin = currentBoundsRef.current.min;
    const startMax = currentBoundsRef.current.max;
    const scaleChanged =
      Math.abs(startMin - minVal) > 1e-4 || Math.abs(startMax - maxVal) > 1e-4;
    const scaleMs = 700;

    const startTx = Math.max(-stepW, Math.min(stepW, currentTxRef.current + stepW));
    const endTx = -stepW;
    const distRatio = stepW > 0 ? Math.abs(startTx - endTx) / stepW : 1;
    const effectiveScrollMs = Math.max(900, Math.min(2800, scrollMs * distRatio));

    const staticPts = scaleChanged ? null : makePts(values, minVal, maxVal, stepW);
    if (staticPts) {
      currentBoundsRef.current = { min: minVal, max: maxVal };
      applyFrame(staticPts, startTx, stepW, true);
    } else {
      const initPts = makePts(values, startMin, startMax, stepW);
      applyFrame(initPts, startTx, stepW, true);
    }

    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = now - start;
      const pScroll = Math.min(1, elapsed / effectiveScrollMs);
      const tx = startTx + (endTx - startTx) * pScroll;

      if (staticPts) {
        applyFrame(staticPts, tx, stepW, false);
      } else {
        const pScale = Math.min(1, elapsed / scaleMs);
        const eased = 1 - (1 - pScale) ** 3;
        const curMin = startMin + (minVal - startMin) * eased;
        const curMax = startMax + (maxVal - startMax) * eased;
        currentBoundsRef.current = { min: curMin, max: curMax };
        const framePts = makePts(values, curMin, curMax, stepW);
        applyFrame(framePts, tx, stepW, true);
      }

      if (pScroll < 1 || (scaleChanged && elapsed < scaleMs)) {
        rafId = requestAnimationFrame(tick);
      } else {
        currentBoundsRef.current = { min: minVal, max: maxVal };
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valSig, layoutSig, boundsSig, resetKey, tickKey, baseY, scrollMs, makePts, applyFrame]);

  return { groupRef, lineRef, areaRef, dotRef, dotHaloRef, sampleYAtX };
}

export function useAnimatedSvgSeries(
  targetPts: ChartPoint[],
  baseY: number,
  duration = 560,
) {
  const lineRef = useRef<SVGPathElement | null>(null);
  const areaRef = useRef<SVGPathElement | null>(null);
  const dotRef = useRef<SVGCircleElement | null>(null);
  const dotHaloRef = useRef<SVGCircleElement | null>(null);
  const currentPtsRef = useRef<ChartPoint[] | null>(null);

  const applyPts = useCallback(
    (pts: ChartPoint[]) => {
      const { line, area } = buildSmoothPaths(pts, baseY);
      lineRef.current?.setAttribute('d', line);
      areaRef.current?.setAttribute('d', area);
      const last = pts[pts.length - 1];
      if (last) {
        dotRef.current?.setAttribute('cx', last[0].toFixed(1));
        dotRef.current?.setAttribute('cy', last[1].toFixed(1));
        dotHaloRef.current?.setAttribute('cx', last[0].toFixed(1));
        dotHaloRef.current?.setAttribute('cy', last[1].toFixed(1));
      }
    },
    [baseY],
  );

  const targetSig = targetPts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(';');

  useLayoutEffect(() => {
    if (!currentPtsRef.current) {
      currentPtsRef.current = targetPts;
      applyPts(targetPts);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const prev = currentPtsRef.current;
    if (!prev || prev.length === 0 || duration <= 0) {
      currentPtsRef.current = targetPts;
      applyPts(targetPts);
      return;
    }

    const from = resamplePoints(prev, targetPts.length);
    const to = targetPts;
    const unchanged = from.every(
      (p, i) => Math.abs(p[0] - to[i][0]) < 0.05 && Math.abs(p[1] - to[i][1]) < 0.05,
    );
    if (unchanged) {
      currentPtsRef.current = to;
      applyPts(to);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - t) ** 3;
      const cur: ChartPoint[] = to.map((p, i) => [
        from[i][0] + (p[0] - from[i][0]) * eased,
        from[i][1] + (p[1] - from[i][1]) * eased,
      ]);
      currentPtsRef.current = cur;
      applyPts(cur);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        currentPtsRef.current = to;
        applyPts(to);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetSig, duration, applyPts]);

  return { lineRef, areaRef, dotRef, dotHaloRef };
}

function computeSparklineBounds(
  prev: { min: number; max: number } | null,
  rawMin: number,
  rawMax: number,
  zeroBaseline: boolean,
): { min: number; max: number } {
  if (zeroBaseline) {
    if (!prev) return { min: 0, max: Math.max(rawMax * 1.18, 1) };
    if (rawMax > prev.max * 0.96) return { min: 0, max: Math.max(rawMax * 1.2, 1) };
    if (rawMax < prev.max * 0.35) return { min: 0, max: Math.max(rawMax * 1.28, 1) };
    return prev;
  }
  if (!prev) {
    const pad = Math.max((rawMax - rawMin) * 0.15, 0.5);
    return { min: rawMin - pad, max: rawMax + pad };
  }
  const span = Math.max(prev.max - prev.min, 1);
  if (rawMax > prev.max - span * 0.05 || rawMin < prev.min + span * 0.05) {
    const pad = Math.max((rawMax - rawMin) * 0.2, 0.5);
    return { min: rawMin - pad, max: rawMax + pad };
  }
  if (rawMax - rawMin > 0 && rawMax - rawMin < span * 0.35) {
    const pad = Math.max((rawMax - rawMin) * 0.25, 0.5);
    return { min: rawMin - pad, max: rawMax + pad };
  }
  return prev;
}

export function Sparkline({
  data,
  color = '#818CF8',
  width = 72,
  height = 20,
  zeroBaseline = false,
}: {
  data: number[];
  color?: string;
  width?: number;
  height?: number;
  zeroBaseline?: boolean;
}) {
  const gradId = useId();
  const clipId = useId();
  const series = data.length >= 2 ? data : [0, 0];
  const rawMax = Math.max(...series);
  const rawMin = Math.min(...series);

  // Hysteresis bounds computed purely from state and committed in useLayoutEffect
  const [bounds, setBounds] = useState<{ min: number; max: number }>(() =>
    computeSparklineBounds(null, rawMin, rawMax, zeroBaseline),
  );
  const effectiveBounds = computeSparklineBounds(bounds, rawMin, rawMax, zeroBaseline);

  useLayoutEffect(() => {
    if (effectiveBounds.min !== bounds.min || effectiveBounds.max !== bounds.max) {
      setBounds(effectiveBounds);
    }
  }, [effectiveBounds.min, effectiveBounds.max, bounds.min, bounds.max]);

  const { min: minVal, max: maxVal } = effectiveBounds;

  const { groupRef, lineRef, areaRef } = useOscilloscopeSeries({
    values: series,
    padL: 0,
    plotW: width,
    padT: 2,
    plotH: Math.max(4, height - 4),
    baseY: height,
    minVal,
    maxVal,
  });

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 overflow-hidden"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.24" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
        <clipPath id={clipId}>
          <rect x="0" y="0" width={width} height={height} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <g ref={groupRef}>
          <path ref={areaRef} fill={`url(#${gradId})`} />
          <path
            ref={lineRef}
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </g>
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

  const toPts = (arr: number[]): ChartPoint[] =>
    arr.map((v, i) => {
      const x = (i / (arr.length - 1)) * w;
      const y = h - 10 - (v / max) * (h - 24);
      return [x, y];
    });

  const pts1 = toPts(s1);
  const pts2 = s2 ? toPts(s2) : [];

  const anim1 = useAnimatedSvgSeries(pts1, h, 0);
  const anim2 = useAnimatedSvgSeries(pts2.length >= 2 ? pts2 : [[0, h], [w, h]], h, 0);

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
      {s2 && (
        <>
          <path ref={anim2.areaRef} fill={`url(#${idB})`} />
          <path
            ref={anim2.lineRef}
            fill="none"
            stroke="#34D399"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.85"
          />
          <circle ref={anim2.dotRef} r="2.6" fill="#34D399" opacity="0.9" />
        </>
      )}
      <path ref={anim1.areaRef} fill={`url(#${idA})`} />
      <path
        ref={anim1.lineRef}
        fill="none"
        stroke="#818CF8"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle ref={anim1.dotHaloRef} r="6.5" fill="#818CF8" opacity="0.2" />
      <circle ref={anim1.dotRef} r="3" fill="#A5B4FC" />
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
  const { t } = useI18n();
  const titleId = useId();
  const { rendered, visible } = usePresence(open, 170);
  useBodyScrollLock(rendered);
  useEscapeLayer(open, onClose);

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
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#171a21] shadow-2xl shadow-black/75 transition-all duration-150 ease-out ${
          widths[size]
        } ${visible ? 'translate-y-0 scale-100 opacity-100' : 'translate-y-2 scale-[0.98] opacity-0'}`}
      >
        <div className="shrink-0 border-b border-white/[0.06] bg-[#14171f]">
          <div className="flex items-center justify-between gap-4 px-6 py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={titleId} className="truncate text-[15px] font-medium text-white">{title}</h2>
                {headerExtra}
              </div>
              {subtitle && (
                <p className="mt-0.5 truncate text-xs text-[#7e8599]">{subtitle}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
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
  headerLeading,
  headerExtra,
  headerActions,
  headerBottom,
  size = 'md',
  widthClass,
  zIndexClass = 'z-50',
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  subtitleNode?: ReactNode;
  headerLeading?: ReactNode;
  headerExtra?: ReactNode;
  headerActions?: ReactNode;
  headerBottom?: ReactNode;
  size?: 'sm' | 'md';
  widthClass?: string;
  zIndexClass?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const { rendered, visible } = usePresence(open, 240);
  useBodyScrollLock(rendered);
  useEscapeLayer(open, onClose);

  if (!rendered) return null;

  const resolvedWidth = widthClass ?? (size === 'sm' ? 'max-w-[460px]' : 'max-w-[540px]');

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
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex h-full w-full ${resolvedWidth} flex-col overflow-hidden border-l border-white/[0.09] bg-[#161922]/95 shadow-[-20px_0_60px_rgba(0,0,0,0.65)] backdrop-blur-2xl transition-transform duration-240 ease-[cubic-bezier(0.22,1,0.36,1)] sm:rounded-2xl sm:border ${
          visible ? 'translate-x-0' : 'translate-x-[104%]'
        }`}
      >
        <div className="shrink-0 border-b border-white/[0.06] bg-white/[0.015]">
          <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4">
            <div className="flex min-w-0 flex-1 items-center gap-3.5">
              {headerLeading}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id={titleId} className="truncate text-[16px] font-medium tracking-tight text-white">
                    {title}
                  </h2>
                  {headerExtra}
                </div>
                {subtitleNode ? (
                  <div className="mt-0.5">{subtitleNode}</div>
                ) : (
                  subtitle && (
                    <p className="mt-1 truncate text-xs text-[#7e8599] tabular-nums">{subtitle}</p>
                  )
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerActions}
              <button
                type="button"
                onClick={onClose}
                aria-label={t('common.close')}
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
  onError,
}: {
  options: ConfirmOptions | null;
  onClose: () => void;
  onError?: (err: Error) => void;
}) {
  const { t } = useI18n();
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
    } catch (err) {
      onError?.(err instanceof Error ? err : new Error(String(err)));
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
            {t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className={active?.danger ? btnDangerCls : btnPrimaryCls}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {active?.confirmLabel ?? t('common.confirm')}
          </button>
        </>
      }
    >
      <p className="text-xs leading-relaxed text-[#98a0b4]">{active?.description}</p>
    </Modal>
  );
}

export function copyText(text: string): boolean {
  if (navigator.clipboard && window.isSecureContext) {
    void navigator.clipboard.writeText(text).catch(() => {
      legacyCopy(text);
    });
    return true;
  }
  return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function CopyBox({
  label,
  value,
  onCopy,
  maxHeightClass = 'max-h-56',
}: {
  label?: string;
  value: string;
  onCopy?: () => void;
  maxHeightClass?: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const copy = () => {
    if (!copyText(value)) return;
    setCopied(true);
    onCopy?.();
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1800);
  };
  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#101319]">
      <div className="flex items-center justify-between border-b border-white/[0.05] px-4 py-2.5">
        <span className="text-[11px] font-medium text-[#8b93a7]">
          {label ?? t('common.snippet')}
        </span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-white/[0.05] px-2.5 py-1 text-[11px] font-medium text-[#d1d5db] transition-colors hover:bg-white/[0.1] hover:text-white"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? t('common.copied') : t('common.copy')}
        </button>
      </div>
      <pre className={`code-font ${maxHeightClass} overflow-auto p-4 text-[11.5px] leading-relaxed text-[#c8cdd8]`}>
        {value}
      </pre>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  variant = 'solid',
  active = false,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  variant?: 'solid' | 'dropzone';
  active?: boolean;
}) {
  const surfaceCls =
    variant === 'dropzone'
      ? active
        ? 'border-dashed border-indigo-400/50 bg-indigo-500/[0.06]'
        : 'border-dashed border-white/[0.09] bg-[#151820]/70'
      : 'border-white/[0.06] bg-[#171a21]';

  return (
    <div
      className={`flex flex-col items-center justify-center rounded-2xl border px-6 py-14 text-center transition-colors ${surfaceCls}`}
    >
      <h3 className="text-sm font-medium text-[#f3f4f6]">{title}</h3>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#7e8599]">{description}</p>
      {action && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  variant = 'surface',
  className = '',
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  variant?: 'surface' | 'subtle';
  className?: string;
}) {
  const { t } = useI18n();
  const bgCls = variant === 'subtle' ? 'bg-[#0f1218]' : 'bg-[#171a21]';
  return (
    <div className={`relative ${className}`}>
      <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#697084]" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        className={`h-[34px] w-full text-ellipsis rounded-xl border border-white/[0.07] ${bgCls} ${value ? 'pr-8' : 'pr-3'} pl-9 text-xs text-[#f3f4f6] placeholder:text-[#697084] transition-colors focus:border-indigo-400/50 focus:outline-none`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('common.clearSearch')}
          className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[#697084] transition-colors hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function DirtyBadge({
  visible,
  label,
  className = '',
}: {
  visible: boolean;
  label: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden={!visible}
      data-visible={visible ? 'true' : 'false'}
      className={`dirty-pill inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200 ${className}`}
    >
      {label}
    </span>
  );
}

export function DrawerTabs<T extends string>({
  value,
  onChange,
  tabs,
}: {
  value: T;
  onChange: (next: T) => void;
  tabs: ReadonlyArray<{ id: T; label: string }>;
}) {
  const { containerRef, pillRef, registerItem } = useLiquidPill<T>(value);

  return (
    <div
      ref={containerRef}
      style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
      className="relative grid rounded-full border border-white/[0.06] bg-[#10131a] p-1"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-white/[0.11] opacity-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] will-change-transform"
      />
      {tabs.map((item) => (
        <button
          key={item.id}
          ref={registerItem(item.id)}
          type="button"
          onClick={() => onChange(item.id)}
          className={`relative z-10 rounded-full py-1.5 text-center text-xs font-medium transition-colors duration-200 ${
            value === item.id ? 'text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export interface OverflowMenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  dividerBefore?: boolean;
  onClick: () => void;
}

export function OverflowMenu({
  items,
  title,
}: {
  items: OverflowMenuItem[];
  title?: string;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  if (items.length === 0) return null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={title}
        aria-expanded={open}
        className={`rounded-xl p-2 transition-colors ${
          open
            ? 'bg-white/[0.1] text-white'
            : 'bg-white/[0.04] text-[#8b93a7] hover:bg-white/[0.09] hover:text-white'
        }`}
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="animate-toast-enter absolute top-full right-0 z-40 mt-2 w-48 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#181c26]/95 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl">
            {items.map((item, idx) => (
              <div key={idx}>
                {item.dividerBefore && <div className="my-1 border-t border-white/[0.06]" />}
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                    item.danger
                      ? 'text-rose-300 hover:bg-rose-500/12'
                      : 'text-[#d1d5db] hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function formatUptime(secs?: number, locale: Locale = 'ru'): string {
  if (secs == null || !Number.isFinite(secs) || secs < 0) return '—';
  const whole = Math.floor(secs);
  if (whole < 60) return locale === 'en' ? `${whole}s` : `${whole}с`;
  const d = Math.floor(whole / 86400);
  const h = Math.floor((whole % 86400) / 3600);
  const m = Math.floor((whole % 3600) / 60);
  if (locale === 'en') {
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }
  if (d > 0) return `${d}д ${h}ч`;
  if (h > 0) return `${h}ч ${m}м`;
  return `${m}м`;
}

export function formatRelativeTime(iso: string | null, locale: Locale = 'ru'): string {
  if (!iso) return locale === 'en' ? 'never' : 'никогда';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (locale === 'en') {
    if (diff < 10) return 'just now';
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }
  if (diff < 10) return 'только что';
  if (diff < 60) return `${diff}с назад`;
  if (diff < 3600) return `${Math.floor(diff / 60)}м назад`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}ч назад`;
  return `${Math.floor(diff / 86400)}д назад`;
}

export interface CountryOption {
  code: string;
  flag: string;
  name: string;
  en: string;
}

export const COUNTRIES: CountryOption[] = [
  { code: 'DE', flag: '🇩🇪', name: 'Германия', en: 'Germany' },
  { code: 'NL', flag: '🇳🇱', name: 'Нидерланды', en: 'Netherlands' },
  { code: 'FI', flag: '🇫🇮', name: 'Финляндия', en: 'Finland' },
  { code: 'RU', flag: '🇷🇺', name: 'Россия', en: 'Russia' },
  { code: 'SE', flag: '🇸🇪', name: 'Швеция', en: 'Sweden' },
  { code: 'NO', flag: '🇳🇴', name: 'Норвегия', en: 'Norway' },
  { code: 'PL', flag: '🇵🇱', name: 'Польша', en: 'Poland' },
  { code: 'GB', flag: '🇬🇧', name: 'Великобритания', en: 'United Kingdom' },
  { code: 'FR', flag: '🇫🇷', name: 'Франция', en: 'France' },
  { code: 'CH', flag: '🇨🇭', name: 'Швейцария', en: 'Switzerland' },
  { code: 'AT', flag: '🇦🇹', name: 'Австрия', en: 'Austria' },
  { code: 'IT', flag: '🇮🇹', name: 'Италия', en: 'Italy' },
  { code: 'ES', flag: '🇪🇸', name: 'Испания', en: 'Spain' },
  { code: 'CZ', flag: '🇨🇿', name: 'Чехия', en: 'Czechia' },
  { code: 'EE', flag: '🇪🇪', name: 'Эстония', en: 'Estonia' },
  { code: 'LV', flag: '🇱🇻', name: 'Латвия', en: 'Latvia' },
  { code: 'LT', flag: '🇱🇹', name: 'Литва', en: 'Lithuania' },
  { code: 'US', flag: '🇺🇸', name: 'США', en: 'United States' },
  { code: 'CA', flag: '🇨🇦', name: 'Канада', en: 'Canada' },
  { code: 'TR', flag: '🇹🇷', name: 'Турция', en: 'Turkey' },
  { code: 'KZ', flag: '🇰🇿', name: 'Казахстан', en: 'Kazakhstan' },
  { code: 'AM', flag: '🇦🇲', name: 'Армения', en: 'Armenia' },
  { code: 'GE', flag: '🇬🇪', name: 'Грузия', en: 'Georgia' },
  { code: 'AE', flag: '🇦🇪', name: 'ОАЭ', en: 'UAE' },
  { code: 'SG', flag: '🇸🇬', name: 'Сингапур', en: 'Singapore' },
  { code: 'JP', flag: '🇯🇵', name: 'Япония', en: 'Japan' },
  { code: 'HK', flag: '🇭🇰', name: 'Гонконг', en: 'Hong Kong' },
  { code: 'KR', flag: '🇰🇷', name: 'Южная Корея', en: 'South Korea' },
  { code: 'IE', flag: '🇮🇪', name: 'Ирландия', en: 'Ireland' },
  { code: 'BE', flag: '🇧🇪', name: 'Бельгия', en: 'Belgium' },
  { code: 'DK', flag: '🇩🇰', name: 'Дания', en: 'Denmark' },
  { code: 'PT', flag: '🇵🇹', name: 'Португалия', en: 'Portugal' },
  { code: 'BG', flag: '🇧🇬', name: 'Болгария', en: 'Bulgaria' },
  { code: 'RO', flag: '🇷🇴', name: 'Румыния', en: 'Romania' },
  { code: 'MD', flag: '🇲🇩', name: 'Молдова', en: 'Moldova' },
  { code: 'UA', flag: '🇺🇦', name: 'Украина', en: 'Ukraine' },
  { code: 'UZ', flag: '🇺🇿', name: 'Узбекистан', en: 'Uzbekistan' },
  { code: 'IL', flag: '🇮🇱', name: 'Израиль', en: 'Israel' },
  { code: 'IN', flag: '🇮🇳', name: 'Индия', en: 'India' },
  { code: 'AU', flag: '🇦🇺', name: 'Австралия', en: 'Australia' },
  { code: 'BR', flag: '🇧🇷', name: 'Бразилия', en: 'Brazil' },
];

const COUNTRY_BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));

export function regionFlag(region?: string): string {
  const code = (region ?? '').trim().toUpperCase();
  if (code === 'UK') return '🇬🇧';
  return COUNTRY_BY_CODE.get(code)?.flag ?? '';
}

export function RegionSelect({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (code: string) => void;
  placeholder?: string;
}) {
  const { locale, t } = useI18n();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean } | null>(
    null,
  );

  const resolvedPlaceholder = placeholder ?? t('region.placeholder');
  const countryName = (c: CountryOption) => (locale === 'en' ? c.en : c.name);

  const normalized = value.trim().toUpperCase();
  const selected = COUNTRY_BY_CODE.get(normalized === 'UK' ? 'GB' : normalized) ?? null;

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - r.bottom;
    const up = spaceBelow < 290 && r.top > spaceBelow;
    const menuWidth = Math.max(r.width, 240);
    const left = Math.min(r.left, window.innerWidth - menuWidth - 12);
    setPos({
      top: up ? r.top - 6 : r.bottom + 6,
      left: Math.max(12, left),
      width: menuWidth,
      up,
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    updatePosition();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  const filtered = COUNTRIES.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.en.toLowerCase().includes(q) ||
      c.code.toLowerCase().includes(q)
    );
  });

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all duration-150 ${
          open
            ? 'border-indigo-400/55 bg-[#0d1017] ring-2 ring-indigo-500/15'
            : 'border-white/[0.07] bg-[#0f1218] hover:border-white/[0.13]'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {selected ? (
            <>
              <span className="text-sm leading-none">{selected.flag}</span>
              <span className="truncate text-[#f3f4f6]">{countryName(selected)}</span>
            </>
          ) : value.trim() ? (
            <>
              <Globe className="h-3.5 w-3.5 shrink-0 text-[#7e8599]" />
              <span className="truncate text-[#f3f4f6]">{value}</span>
            </>
          ) : (
            <>
              <Globe className="h-3.5 w-3.5 shrink-0 text-[#5c6378]" />
              <span className="truncate text-[#62697d]">{resolvedPlaceholder}</span>
            </>
          )}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#7e8599] transition-transform duration-200 ${
            open ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[70]" onMouseDown={() => setOpen(false)} />
            <div
              style={{
                position: 'fixed',
                left: pos.left,
                width: pos.width,
                ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
              }}
              className="animate-toast-enter z-[75] overflow-hidden rounded-2xl border border-white/[0.1] bg-[#181c26]/98 shadow-2xl shadow-black/80 backdrop-blur-xl"
            >
              <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-2.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-[#697084]" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('region.search')}
                  autoFocus
                  className="w-full bg-transparent text-xs text-white placeholder:text-[#62697d] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="text-[#697084] hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              <div className="max-h-56 overflow-y-auto p-1.5">
                {filtered.length === 0 ? (
                  <div className="px-3 py-4 text-center text-xs text-[#697084]">
                    {t('common.notFound')}
                  </div>
                ) : (
                  filtered.map((c) => {
                    const active = selected?.code === c.code;
                    return (
                      <button
                        key={c.code}
                        type="button"
                        onClick={() => {
                          onChange(c.code);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                          active
                            ? 'bg-indigo-500/15 font-medium text-white'
                            : 'text-[#d1d5db] hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span className="text-sm leading-none">{c.flag}</span>
                          <span className="truncate">{countryName(c)}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="text-[10.5px] text-[#697084]">{c.code}</span>
                          {active && <Check className="h-3.5 w-3.5 text-indigo-300" />}
                        </span>
                      </button>
                    );
                  })
                )}

                {value && (
                  <>
                    <div className="my-1 border-t border-white/[0.06]" />
                    <button
                      type="button"
                      onClick={() => {
                        onChange('');
                        setOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[#8b93a7] transition-colors hover:bg-white/[0.06] hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>{t('region.clear')}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </>,
          document.body,
        )}
    </>
  );
}

export function ProfileIcon({
  format,
  size = 'sm',
}: {
  format: 'caddyfile' | 'json' | 'none';
  size?: 'sm' | 'md';
}) {
  const box = size === 'md' ? 'h-8 w-8 rounded-xl' : 'h-7 w-7 rounded-lg';
  const ic = size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5';

  if (format === 'json') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-sky-400/20 bg-sky-500/12 text-sky-300 ${box}`}
      >
        <Braces className={ic} />
      </span>
    );
  }
  if (format === 'none') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-white/[0.08] bg-white/[0.04] text-[#7e8599] ${box}`}
      >
        <File className={ic} />
      </span>
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center border border-indigo-400/20 bg-indigo-500/14 text-indigo-300 ${box}`}
    >
      <Sparkle className={ic} />
    </span>
  );
}

const VARS_ORDER_PREFIX = 'raddy_vars_order:';

export function saveVarsOrder(orderKey: string, keys: string[]) {
  try {
    localStorage.setItem(VARS_ORDER_PREFIX + orderKey, JSON.stringify(keys));
  } catch {
    // ignore storage errors
  }
}

export function applySavedVarsOrder(
  rows: Array<{ key: string; value: string }>,
  orderKey?: string,
): Array<{ key: string; value: string }> {
  if (!orderKey || rows.length <= 1) return rows;
  try {
    const raw = localStorage.getItem(VARS_ORDER_PREFIX + orderKey);
    if (!raw) return rows;
    const saved = JSON.parse(raw) as unknown;
    if (!Array.isArray(saved)) return rows;
    const rank = new Map<string, number>();
    saved.forEach((k, i) => {
      if (typeof k === 'string') rank.set(k, i);
    });
    return [...rows].sort((a, b) => {
      const ra = rank.get(a.key) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.key) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  } catch {
    return rows;
  }
}

export function VarsEditor({
  rows,
  onChange,
  emptyText,
  orderKey,
}: {
  rows: Array<{ key: string; value: string }>;
  onChange: (next: Array<{ key: string; value: string }>) => void;
  emptyText?: string;
  orderKey?: string;
}) {
  const { t } = useI18n();
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<{
    fromIdx: number;
    overIdx: number;
    offsetY: number;
    rowHeight: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const startDrag = (idx: number, e: React.PointerEvent<HTMLButtonElement>) => {
    if (rows.length <= 1 || e.button !== 0) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    const rowEl = rowRefs.current[idx];
    const rowHeight = rowEl ? rowEl.getBoundingClientRect().height : 36;
    const startY = e.clientY;
    const minDy = -idx * rowHeight - 6;
    const maxDy = (rows.length - 1 - idx) * rowHeight + 6;
    let latestOver = idx;

    setDrag({ fromIdx: idx, overIdx: idx, offsetY: 0, rowHeight });
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';

    const onMove = (ev: PointerEvent) => {
      const rawDy = ev.clientY - startY;
      const dy = Math.max(minDy, Math.min(maxDy, rawDy));
      const deltaSlots = Math.round(dy / rowHeight);
      const nextOver = Math.max(0, Math.min(rows.length - 1, idx + deltaSlots));
      latestOver = nextOver;
      setDrag({ fromIdx: idx, overIdx: nextOver, offsetY: dy, rowHeight });
    };

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      dragCleanupRef.current = null;
    };

    const finish = () => {
      cleanupListeners();

      if (latestOver !== idx) {
        const next = [...rows];
        const [moved] = next.splice(idx, 1);
        next.splice(latestOver, 0, moved);
        if (orderKey) {
          saveVarsOrder(
            orderKey,
            next.map((r) => r.key.trim()).filter(Boolean),
          );
        }
        onChange(next);
      }
      setDrag(null);
    };

    dragCleanupRef.current = cleanupListeners;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-white/[0.07] px-4 py-4 text-center text-[11px] text-[#697084]">
        {emptyText ?? t('vars.empty')}
      </div>
    );
  }

  const canDrag = rows.length > 1;

  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.07] bg-[#0e1118]">
      <div className="grid grid-cols-[26px_minmax(100px,38%)_1fr_34px] border-b border-white/[0.05] bg-white/[0.02] text-[10.5px] font-medium text-[#697084]">
        <div />
        <div className="border-r border-white/[0.05] px-2.5 py-1.5">{t('vars.keyHeader')}</div>
        <div className="px-3 py-1.5">{t('vars.valueHeader')}</div>
        <div />
      </div>

      <div className="divide-y divide-white/[0.05]">
        {rows.map((row, idx) => {
          const isDragging = drag?.fromIdx === idx;
          let shiftY = 0;
          if (drag && !isDragging) {
            if (drag.fromIdx < drag.overIdx && idx > drag.fromIdx && idx <= drag.overIdx) {
              shiftY = -drag.rowHeight;
            } else if (drag.fromIdx > drag.overIdx && idx >= drag.overIdx && idx < drag.fromIdx) {
              shiftY = drag.rowHeight;
            }
          }

          const rowStyle: React.CSSProperties | undefined = drag
            ? isDragging
              ? {
                  transform: `translate3d(0, ${drag.offsetY}px, 0) scale(1.012)`,
                  transition: 'none',
                  zIndex: 20,
                  position: 'relative',
                }
              : {
                  transform: `translate3d(0, ${shiftY}px, 0)`,
                  transition: 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)',
                }
            : undefined;

          return (
            <div
              key={idx}
              ref={(el) => {
                rowRefs.current[idx] = el;
              }}
              style={rowStyle}
              className={`group grid grid-cols-[26px_minmax(100px,38%)_1fr_34px] items-center ${
                isDragging
                  ? 'rounded-lg bg-[#161b28] shadow-[0_8px_24px_rgba(0,0,0,0.55),0_0_0_1px_rgba(129,140,248,0.38)]'
                  : 'transition-colors focus-within:bg-indigo-500/[0.04]'
              }`}
            >
              <button
                type="button"
                tabIndex={-1}
                disabled={!canDrag}
                onPointerDown={(e) => startDrag(idx, e)}
                className={`flex h-full touch-none select-none items-center justify-center pl-1 transition-colors ${
                  canDrag
                    ? isDragging
                      ? 'cursor-grabbing text-indigo-300'
                      : 'cursor-grab text-[#495062] opacity-55 hover:text-[#98a0b4] group-hover:opacity-100'
                    : 'cursor-default text-[#353b4a] opacity-30'
                }`}
              >
                <GripVertical className="h-3.5 w-3.5" />
              </button>
              <input
                placeholder={t('vars.keyPlaceholder')}
                value={row.key}
                onChange={(e) => {
                  const next = rows.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r));
                  if (orderKey) {
                    saveVarsOrder(
                      orderKey,
                      next.map((r) => r.key.trim()).filter(Boolean),
                    );
                  }
                  onChange(next);
                }}
                className="w-full min-w-0 border-r border-white/[0.05] bg-transparent px-2.5 py-2 text-xs font-medium text-indigo-200 placeholder:text-[#4e5568] focus:outline-none"
              />
              <input
                placeholder={t('vars.valuePlaceholder')}
                value={row.value}
                onChange={(e) =>
                  onChange(rows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)))
                }
                className="w-full min-w-0 bg-transparent px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#4e5568] focus:outline-none"
              />
              <button
                type="button"
                title={t('vars.deleteTitle')}
                onClick={() => {
                  const next = rows.filter((_, i) => i !== idx);
                  if (orderKey) {
                    saveVarsOrder(
                      orderKey,
                      next.map((r) => r.key.trim()).filter(Boolean),
                    );
                  }
                  onChange(next);
                }}
                className="flex h-full items-center justify-center text-[#5c6378] opacity-60 transition-all hover:text-rose-300 group-hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const inputCls =
  'w-full rounded-xl border border-white/[0.07] bg-[#0f1218] px-3 py-2 text-xs text-[#f3f4f6] placeholder:text-[#5c6378] transition-all duration-150 hover:border-white/[0.12] focus:border-indigo-400/55 focus:ring-2 focus:ring-indigo-500/15 focus:outline-none';

export const btnPrimaryCls =
  'inline-flex h-[34px] items-center justify-center gap-1.5 rounded-xl border border-transparent bg-indigo-500 px-3.5 text-xs font-medium text-white shadow-sm shadow-indigo-500/20 transition-all duration-150 hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-45';

export const btnGhostCls =
  'inline-flex h-[34px] items-center justify-center gap-1.5 rounded-xl border border-white/[0.07] bg-white/[0.04] px-3.5 text-xs font-medium text-[#d1d5db] transition-all duration-150 hover:border-white/[0.12] hover:bg-white/[0.08] hover:text-white disabled:cursor-not-allowed disabled:opacity-45';

export const btnDangerCls =
  'inline-flex h-[34px] items-center justify-center gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/12 px-3.5 text-xs font-medium text-rose-300 transition-all duration-150 hover:bg-rose-500/22 disabled:cursor-not-allowed disabled:opacity-45';
