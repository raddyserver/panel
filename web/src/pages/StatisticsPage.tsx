import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  BarChart3,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  History,
  Layers,
  Loader2,
  Lock,
  Network,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  X,
  XCircle,
} from 'lucide-react';
import {
  api,
  formatBytes,
  formatSpeed,
  type NodeGroupRow,
  type NodeRow,
  type NodeStatsRow,
  type SiteStatsRow,
  type StatsOverviewResponse,
  type StatsPresetRangeId,
  type StatsQueryParams,
  type StatsSeriesPoint,
} from '../api';
import { getGroupColorStyle } from '../cascade';
import { NodeGroupBadge } from '../components/CascadeUi';
import {
  CpuRamBars,
  Drawer,
  PageHeader,
  ProgressBar,
  SearchInput,
  StatusDot,
  btnGhostCls,
  formatUptime,
  regionFlag,
  useEscapeLayer,
  useLiquidPill,
} from '../components/ui';
import { useI18n } from '../i18n';

export type StatsTab = 'overview' | 'nodes' | 'sites' | 'l4';

const QUICK_PRESETS: StatsPresetRangeId[] = [
  '5m',
  '15m',
  '30m',
  '1h',
  '3h',
  '6h',
  '12h',
  '24h',
  '2d',
  '7d',
  '14d',
  '30d',
  '90d',
];

export type CalendarShortcutId = 'today' | 'yesterday' | 'this_week' | 'this_month';

export type StatsTimeSelection =
  | {
      mode: 'relative';
      range: string;
    }
  | {
      mode: 'absolute';
      fromIso: string;
      toIso: string;
      shortcut?: CalendarShortcutId;
      shifted?: boolean;
    };

type NodeSortKey = 'traffic' | 'requests' | 'rps' | 'cpu' | 'errors';
type SiteSortKey = 'traffic' | 'requests' | 'rps' | 'latency' | 'errors';

const MAX_SPAN_MS = 90 * 86_400 * 1000;

function parseRelativeRangeSecs(range: string): number {
  const m = /^(\d+)([mhd])$/i.exec(range.trim());
  if (!m) return 3600;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const mult = unit === 'm' ? 60 : unit === 'h' ? 3600 : 86_400;
  return Math.min(90 * 86_400, Math.max(60, n * mult));
}

function resolveSelectionBoundsMs(sel: StatsTimeSelection, refNowMs = Date.now()): {
  fromMs: number;
  toMs: number;
  spanSecs: number;
} {
  if (sel.mode === 'absolute') {
    const f = Date.parse(sel.fromIso);
    const t = Date.parse(sel.toIso);
    if (Number.isFinite(f) && Number.isFinite(t) && t > f) {
      return { fromMs: f, toMs: t, spanSecs: Math.max(1, Math.round((t - f) / 1000)) };
    }
  }
  const secs = parseRelativeRangeSecs(sel.mode === 'relative' ? sel.range : '1h');
  return { fromMs: refNowMs - secs * 1000, toMs: refNowMs, spanSecs: secs };
}

function isHistoricalSelection(sel: StatsTimeSelection): boolean {
  if (sel.mode === 'relative') return false;
  if (sel.shortcut === 'yesterday' || sel.shifted) return true;
  if (sel.shortcut === 'today' || sel.shortcut === 'this_week' || sel.shortcut === 'this_month') {
    return false;
  }
  return true;
}

function buildCalendarShortcutBounds(shortcut: CalendarShortcutId): {
  fromIso: string;
  toIso: string;
} {
  const now = new Date();
  if (shortcut === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    // Ensure at least 1 minute span right around midnight
    const safeEnd = Math.max(now.getTime(), start.getTime() + 60_000);
    return { fromIso: start.toISOString(), toIso: new Date(safeEnd).toISOString() };
  }
  if (shortcut === 'yesterday') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
    return { fromIso: start.toISOString(), toIso: end.toISOString() };
  }
  if (shortcut === 'this_week') {
    const day = now.getDay(); // 0=Sun, 1=Mon..6=Sat
    const diffToMon = day === 0 ? 6 : day - 1;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMon, 0, 0, 0, 0);
    const safeEnd = Math.max(now.getTime(), start.getTime() + 60_000);
    return { fromIso: start.toISOString(), toIso: new Date(safeEnd).toISOString() };
  }
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const safeEnd = Math.max(now.getTime(), start.getTime() + 60_000);
  return { fromIso: start.toISOString(), toIso: new Date(safeEnd).toISOString() };
}

function toLocalDatetimeInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatHumanSpan(spanMs: number, locale: 'ru' | 'en'): string {
  const totalMin = Math.max(1, Math.round(spanMs / 60_000));
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  const parts: string[] = [];
  if (locale === 'ru') {
    if (days > 0) parts.push(`${days}д`);
    if (hours > 0) parts.push(`${hours}ч`);
    if (mins > 0 && days === 0) parts.push(`${mins}м`);
  } else {
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0) parts.push(`${hours}h`);
    if (mins > 0 && days === 0) parts.push(`${mins}m`);
  }
  return parts.join(' ') || (locale === 'ru' ? '1м' : '1m');
}

function formatAbsoluteRangeLabel(fromIso: string, toIso: string, locale: 'ru' | 'en'): string {
  const f = new Date(fromIso);
  const t = new Date(toIso);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) return 'Custom';
  const loc = locale === 'ru' ? 'ru-RU' : 'en-GB';
  const sameDay =
    f.getFullYear() === t.getFullYear() &&
    f.getMonth() === t.getMonth() &&
    f.getDate() === t.getDate();
  const fTime = f.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  const tTime = t.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  const fDate = f.toLocaleDateString(loc, { day: 'numeric', month: 'short' });
  if (sameDay) {
    return `${fDate}, ${fTime} – ${tTime}`;
  }
  const tDate = t.toLocaleDateString(loc, { day: 'numeric', month: 'short' });
  return `${fDate} ${fTime} – ${tDate} ${tTime}`;
}

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return Math.round(n).toLocaleString();
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(2)}B`;
}

function formatChartTimestamp(iso: string, spanSecs: number, locale: 'ru' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const loc = locale === 'ru' ? 'ru-RU' : 'en-GB';
  if (spanSecs <= 1800) {
    return d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  if (spanSecs <= 86_400) {
    const now = new Date();
    const isToday =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (isToday) {
      return d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString(loc, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return d.toLocaleDateString(loc, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAxisLabel(iso: string, spanSecs: number, locale: 'ru' | 'en'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const loc = locale === 'ru' ? 'ru-RU' : 'en-GB';
  if (spanSecs <= 1800) {
    return d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  if (spanSecs <= 86_400) {
    return d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  }
  if (spanSecs <= 7 * 86_400) {
    return d.toLocaleDateString(loc, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return d.toLocaleDateString(loc, { day: 'numeric', month: 'short' });
}

function StatusMixBar({
  r2,
  r3,
  r4,
  r5,
}: {
  r2: number;
  r3: number;
  r4: number;
  r5: number;
}) {
  const tot = r2 + r3 + r4 + r5;
  if (tot <= 0) {
    return <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]" />;
  }
  const p2 = (r2 / tot) * 100;
  const p3 = (r3 / tot) * 100;
  const p4 = (r4 / tot) * 100;
  const p5 = Math.max(0, 100 - p2 - p3 - p4);
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
      {p2 > 0 && <div style={{ width: `${p2}%` }} className="bg-emerald-400" />}
      {p3 > 0 && <div style={{ width: `${p3}%` }} className="bg-sky-400" />}
      {p4 > 0 && <div style={{ width: `${p4}%` }} className="bg-amber-400" />}
      {p5 > 0 && <div style={{ width: `${p5}%` }} className="bg-rose-400" />}
    </div>
  );
}

interface ChartSeriesDef {
  id: string;
  label: string;
  color: string;
  fill?: boolean;
  getValue: (pt: StatsSeriesPoint) => number;
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function InteractiveTimeSeriesChart({
  points,
  series,
  spanSecs,
  locale,
  formatValue,
  height = 188,
}: {
  points: StatsSeriesPoint[];
  series: ChartSeriesDef[];
  spanSecs: number;
  locale: 'ru' | 'en';
  formatValue: (v: number) => string;
  height?: number;
}) {
  const gradBaseId = useId().replace(/:/g, '');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(520);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 120) setWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const padLeft = 8;
  const padRight = 8;
  const padTop = 14;
  const padBottom = 24;
  const plotW = Math.max(80, width - padLeft - padRight);
  const plotH = Math.max(60, height - padTop - padBottom);

  const maxVal = useMemo(() => {
    let m = 0;
    for (const pt of points) {
      for (const s of series) {
        const v = s.getValue(pt);
        if (v > m) m = v;
      }
    }
    return m > 0 ? m * 1.12 : 1;
  }, [points, series]);

  const xForIdx = useCallback(
    (idx: number) => {
      if (points.length <= 1) return padLeft + plotW / 2;
      return padLeft + (idx / (points.length - 1)) * plotW;
    },
    [points.length, plotW],
  );

  const yForVal = useCallback(
    (v: number) => {
      const clamped = Math.max(0, Math.min(maxVal, v));
      return padTop + plotH - (clamped / maxVal) * plotH;
    },
    [maxVal, plotH],
  );

  const paths = useMemo(() => {
    return series.map((s) => {
      const coords = points.map((pt, idx) => ({
        x: xForIdx(idx),
        y: yForVal(s.getValue(pt)),
      }));
      const line = buildSmoothPath(coords);
      const area =
        s.fill !== false && coords.length >= 2
          ? `${line} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
          : '';
      return { def: s, coords, line, area };
    });
  }, [points, series, xForIdx, yForVal, plotH]);

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left - padLeft;
    const ratio = Math.max(0, Math.min(1, relX / plotW));
    const idx = Math.round(ratio * Math.max(0, points.length - 1));
    setHoverIdx(idx);
  };

  const activePt = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? xForIdx(hoverIdx) : 0;
  const tooltipWidth = 196;
  const tooltipLeft = Math.max(
    6,
    Math.min(hoverX - tooltipWidth / 2, width - tooltipWidth - 6),
  );

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      {/* Legend */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#838a9c]">
        <div className="flex flex-wrap items-center gap-3">
          {series.map((s) => {
            const latest = points.length > 0 ? s.getValue(points[points.length - 1]) : 0;
            return (
              <span key={s.id} className="inline-flex items-center gap-1.5 tabular-nums">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                <span>{s.label}</span>
                <span className="font-medium text-[#e4e7ef]">{formatValue(latest)}</span>
              </span>
            );
          })}
        </div>
        <span className="text-[10.5px] text-[#5f6679] tabular-nums">
          max {formatValue(maxVal / 1.12)}
        </span>
      </div>

      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverIdx(null)}
        className="block w-full touch-pan-y overflow-visible"
      >
        <defs>
          {paths.map(({ def }) => (
            <linearGradient
              key={def.id}
              id={`${gradBaseId}-${def.id}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop offset="0%" stopColor={def.color} stopOpacity="0.24" />
              <stop offset="100%" stopColor={def.color} stopOpacity="0.0" />
            </linearGradient>
          ))}
        </defs>

        {/* Horizontal dashed gridlines */}
        {[0, 0.5, 1].map((frac) => {
          const y = padTop + plotH * frac;
          return (
            <line
              key={frac}
              x1={padLeft}
              y1={y}
              x2={padLeft + plotW}
              y2={y}
              stroke="rgba(255,255,255,0.06)"
              strokeDasharray={frac === 1 ? undefined : '3 3'}
            />
          );
        })}

        {/* Area fills & lines */}
        {paths.map(({ def, line, area }) => (
          <g key={def.id}>
            {area && <path d={area} fill={`url(#${gradBaseId}-${def.id})`} />}
            {line && (
              <path
                d={line}
                fill="none"
                stroke={def.color}
                strokeWidth={1.85}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </g>
        ))}

        {/* Hover Crosshair & Dots */}
        {hoverIdx !== null && activePt && (
          <g>
            <line
              x1={hoverX}
              y1={padTop}
              x2={hoverX}
              y2={padTop + plotH}
              stroke="rgba(255,255,255,0.22)"
              strokeDasharray="2 2"
            />
            {paths.map(({ def, coords }) => {
              const pt = coords[hoverIdx];
              if (!pt) return null;
              return (
                <circle
                  key={def.id}
                  cx={pt.x}
                  cy={pt.y}
                  r={3.5}
                  fill={def.color}
                  stroke="#171a21"
                  strokeWidth={1.5}
                />
              );
            })}
          </g>
        )}

        {/* X-Axis Labels */}
        {points.length >= 2 && (
          <>
            <text
              x={padLeft}
              y={height - 5}
              fill="#697084"
              fontSize="10"
              textAnchor="start"
            >
              {formatAxisLabel(points[0].ts, spanSecs, locale)}
            </text>
            <text
              x={padLeft + plotW / 2}
              y={height - 5}
              fill="#697084"
              fontSize="10"
              textAnchor="middle"
            >
              {formatAxisLabel(points[Math.floor(points.length / 2)].ts, spanSecs, locale)}
            </text>
            <text
              x={padLeft + plotW}
              y={height - 5}
              fill="#697084"
              fontSize="10"
              textAnchor="end"
            >
              {formatAxisLabel(points[points.length - 1].ts, spanSecs, locale)}
            </text>
          </>
        )}
      </svg>

      {/* Floating Crosshair Tooltip */}
      {hoverIdx !== null && activePt && (
        <div
          style={{ left: tooltipLeft, width: tooltipWidth }}
          className="pointer-events-none absolute top-7 z-20 rounded-xl border border-white/[0.11] bg-[#13161e]/95 px-3 py-2 text-[11px] shadow-xl shadow-black/70 backdrop-blur-md tabular-nums"
        >
          <div className="mb-1 font-medium text-[#d8dce6]">
            {formatChartTimestamp(activePt.ts, spanSecs, locale)}
          </div>
          <div className="space-y-0.5">
            {series.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[#8c93a6]">
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span>{s.label}</span>
                </span>
                <span className="font-medium text-white">
                  {formatValue(s.getValue(activePt))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const POPOVER_PAD = 12;

function useClampedPopover(
  open: boolean,
  triggerRef: React.RefObject<HTMLElement | null>,
  desiredWidth: number,
  preferRightAlign = false,
) {
  const [pos, setPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const update = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(desiredWidth, Math.max(220, vw - POPOVER_PAD * 2));
    const rawLeft = preferRightAlign ? rect.right - width : rect.left;
    const left = Math.max(POPOVER_PAD, Math.min(rawLeft, vw - width - POPOVER_PAD));
    const spaceBelow = vh - rect.bottom - POPOVER_PAD - 8;
    const top =
      spaceBelow >= 260
        ? Math.max(POPOVER_PAD, rect.bottom + 8)
        : Math.max(POPOVER_PAD, Math.min(rect.bottom + 8, vh - Math.min(460, vh - POPOVER_PAD * 2) - POPOVER_PAD));
    const maxHeight = Math.max(200, vh - top - POPOVER_PAD);
    setPos({ top, left, width, maxHeight });
  }, [triggerRef, desiredWidth, preferRightAlign]);

  useLayoutEffect(() => {
    if (!open) return;
    update();
  }, [open, update]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, update]);

  return pos;
}

function StatsGroupDropdown({
  groups,
  nodes,
  value,
  onChange,
}: {
  groups: NodeGroupRow[];
  nodes: NodeRow[];
  value: string;
  onChange: (nextGroupId: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const triggerWrapRef = useRef<HTMLDivElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pos = useClampedPopover(open, triggerWrapRef, 296, false);

  const selected = useMemo(() => groups.find((g) => g.id === value) ?? null, [groups, value]);
  const selectedStyle = selected ? getGroupColorStyle(selected.color) : null;

  const closeAndFocus = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerBtnRef.current?.focus());
  }, []);

  useEscapeLayer(open, closeAndFocus);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerWrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    const tokens = q.split(/\s+/).filter(Boolean);
    return groups.filter((g) => {
      const haystack = [
        g.name,
        g.description ?? '',
        ...Object.keys(g.vars ?? {}),
        ...(g.secret_var_keys ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [groups, query]);

  const orderedOptionIds = useMemo(() => {
    const ids = filteredGroups.map((g) => g.id);
    return query.trim().length === 0 ? ['', ...ids] : ids;
  }, [filteredGroups, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (orderedOptionIds.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((cur) => (cur + 1) % orderedOptionIds.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((cur) => (cur - 1 + orderedOptionIds.length) % orderedOptionIds.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const targetId = orderedOptionIds[activeIdx];
      if (targetId !== undefined) {
        onChange(targetId);
        setOpen(false);
      }
    }
  };

  return (
    <div
      ref={triggerWrapRef}
      className={`inline-flex h-8 items-center rounded-xl border transition-colors ${
        open
          ? 'border-indigo-400/50 bg-[#1b1f2b] ring-2 ring-indigo-500/15'
          : selected
            ? 'border-indigo-400/30 bg-[#181c27] hover:border-indigo-400/45'
            : 'border-white/[0.08] bg-[#171a21] hover:border-white/[0.14] hover:bg-[#1b1f28]'
      }`}
    >
      <button
        ref={triggerBtnRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="inline-flex h-full items-center gap-2 px-2.5 text-xs font-medium text-[#d8dce6]"
      >
        {selected && selectedStyle ? (
          <span className={`h-2 w-2 shrink-0 rounded-full ${selectedStyle.dot}`} />
        ) : (
          <Layers className="h-3.5 w-3.5 shrink-0 text-[#838a9c]" />
        )}
        <span className={`max-w-[140px] truncate ${selected ? 'text-white' : 'text-[#d8dce6]'}`}>
          {selected ? selected.name : t('stats.allGroups')}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#7e8599] transition-transform duration-150 ${
            open ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      {selected && (
        <button
          type="button"
          aria-label={t('stats.clearGroup')}
          title={t('stats.clearGroup')}
          onClick={() => onChange('')}
          className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-[#8b93a7] transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <X className="h-3 w-3" />
        </button>
      )}

      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label={t('stats.allGroups')}
            onKeyDown={handleKeyDown}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
            }}
            className="animate-toast-enter z-[80] flex flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#181c26]/98 shadow-2xl shadow-black/80 backdrop-blur-xl"
          >
            {/* Search Box */}
            <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-2.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-[#7e8599]" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('stats.searchGroupsPlaceholder')}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                className="w-full min-w-0 bg-transparent text-xs text-white placeholder:text-[#6f7688] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  className="rounded p-0.5 text-[#7e8599] hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {/* Options List */}
            <div className="flex-1 overflow-y-auto p-1.5">
              {query.trim().length === 0 && (
                <>
                  <button
                    type="button"
                    role="option"
                    aria-selected={value === ''}
                    onMouseEnter={() => setActiveIdx(0)}
                    onClick={() => {
                      onChange('');
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                      value === ''
                        ? 'bg-indigo-500/16 font-medium text-white'
                        : activeIdx === 0
                          ? 'bg-white/[0.06] text-white'
                          : 'text-[#c9cedc] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Layers className="h-3.5 w-3.5 shrink-0 text-[#7e8599]" />
                      <span className="truncate">{t('stats.allGroups')}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-[#8b93a7] tabular-nums">
                        {nodes.length}
                      </span>
                      {value === '' && <Check className="h-3.5 w-3.5 text-indigo-300" />}
                    </span>
                  </button>

                  {filteredGroups.length > 0 && (
                    <div className="my-1 border-t border-white/[0.06]" />
                  )}
                </>
              )}

              {filteredGroups.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-[#6f7688]">
                  {t('common.nothingFound')}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {filteredGroups.map((g) => {
                    const optIdx = orderedOptionIds.indexOf(g.id);
                    const active = g.id === value;
                    const highlighted = activeIdx === optIdx;
                    const style = getGroupColorStyle(g.color);
                    const count = nodes.filter((n) => n.group_id === g.id).length;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onMouseEnter={() => {
                          if (optIdx >= 0) setActiveIdx(optIdx);
                        }}
                        onClick={() => {
                          onChange(g.id);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                          active
                            ? 'bg-indigo-500/16 font-medium text-white'
                            : highlighted
                              ? 'bg-white/[0.06] text-white'
                              : 'text-[#c9cedc] hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2.5">
                            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${style.dot}`} />
                            <span className="truncate">{g.name}</span>
                          </div>
                          {g.description && (
                            <div className="mt-0.5 truncate pl-5 text-[10.5px] font-normal text-[#7e8599]">
                              {g.description}
                            </div>
                          )}
                        </div>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-[#8b93a7] tabular-nums">
                            {count}
                          </span>
                          {active && <Check className="h-3.5 w-3.5 text-indigo-300" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

function StatsNodeDropdown({
  nodes,
  groups,
  statsNodes,
  value,
  onChange,
}: {
  nodes: NodeRow[];
  groups: NodeGroupRow[];
  statsNodes: NodeStatsRow[];
  value: string;
  onChange: (nextNodeId: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const triggerWrapRef = useRef<HTMLDivElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pos = useClampedPopover(open, triggerWrapRef, 368, false);

  const selectedNode = useMemo(() => nodes.find((n) => n.id === value) ?? null, [nodes, value]);
  const selectedFlag = selectedNode ? regionFlag(selectedNode.region) : '';

  const statsByNodeId = useMemo(
    () => new Map(statsNodes.map((sn) => [sn.node_id, sn])),
    [statsNodes],
  );
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const closeAndFocus = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerBtnRef.current?.focus());
  }, []);

  useEscapeLayer(open, closeAndFocus);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerWrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const filteredNodes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return nodes;
    const tokens = q.split(/\s+/).filter(Boolean);
    return nodes.filter((n) => {
      const grp = n.group_id ? groupById.get(n.group_id) : undefined;
      const grpName = n.group_name || grp?.name || '';
      const haystack = [
        n.name,
        n.host,
        `${n.host}:${n.agent_port}`,
        n.region,
        grpName,
        grp?.description ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [nodes, query, groupById]);

  const sections = useMemo(() => {
    if (groups.length === 0) {
      return [{ id: 'all', title: null as string | null, color: null as string | null, items: filteredNodes }];
    }
    const out: Array<{ id: string; title: string | null; color: string | null; items: NodeRow[] }> = [];
    for (const g of groups) {
      const members = filteredNodes.filter((n) => n.group_id === g.id);
      if (members.length > 0) {
        out.push({ id: g.id, title: g.name, color: g.color, items: members });
      }
    }
    const ungrouped = filteredNodes.filter((n) => !n.group_id || !groupById.has(n.group_id));
    if (ungrouped.length > 0) {
      out.push({
        id: 'ungrouped',
        title: out.length > 0 ? t('cascade.ungrouped') : null,
        color: null,
        items: ungrouped,
      });
    }
    return out;
  }, [groups, filteredNodes, groupById, t]);

  const orderedOptionIds = useMemo(() => {
    const flatNodes = sections.flatMap((sec) => sec.items.map((n) => n.id));
    return query.trim().length === 0 ? ['', ...flatNodes] : flatNodes;
  }, [sections, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const onlineCount = useMemo(
    () => nodes.filter((n) => n.status === 'online').length,
    [nodes],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (orderedOptionIds.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((cur) => (cur + 1) % orderedOptionIds.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((cur) => (cur - 1 + orderedOptionIds.length) % orderedOptionIds.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const targetId = orderedOptionIds[activeIdx];
      if (targetId !== undefined) {
        onChange(targetId);
        setOpen(false);
      }
    }
  };

  return (
    <div
      ref={triggerWrapRef}
      className={`inline-flex h-8 items-center rounded-xl border transition-colors ${
        open
          ? 'border-indigo-400/50 bg-[#1b1f2b] ring-2 ring-indigo-500/15'
          : selectedNode
            ? 'border-indigo-400/30 bg-[#181c27] hover:border-indigo-400/45'
            : 'border-white/[0.08] bg-[#171a21] hover:border-white/[0.14] hover:bg-[#1b1f28]'
      }`}
    >
      <button
        ref={triggerBtnRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-full items-center gap-2 px-2.5 text-xs font-medium text-[#d8dce6]"
      >
        {selectedNode ? (
          <>
            <StatusDot status={selectedNode.status} />
            <span className="max-w-[160px] truncate text-white">
              {selectedFlag ? `${selectedFlag} ` : ''}
              {selectedNode.name}
            </span>
          </>
        ) : (
          <>
            <Server className="h-3.5 w-3.5 shrink-0 text-[#838a9c]" />
            <span>{t('stats.allNodesCount', { count: nodes.length })}</span>
          </>
        )}
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#7e8599] transition-transform duration-150 ${
            open ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      {selectedNode && (
        <button
          type="button"
          aria-label={t('stats.clearNode')}
          title={t('stats.clearNode')}
          onClick={() => onChange('')}
          className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-md text-[#8b93a7] transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <X className="h-3 w-3" />
        </button>
      )}

      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label={t('stats.allNodes')}
            onKeyDown={handleKeyDown}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
            }}
            className="animate-toast-enter z-[80] flex flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#181c26]/98 shadow-2xl shadow-black/80 backdrop-blur-xl"
          >
            {/* Search Box */}
            <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-2.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-[#7e8599]" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('stats.searchNodesPlaceholder')}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                className="w-full min-w-0 bg-transparent text-xs text-white placeholder:text-[#6f7688] focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                  className="rounded p-0.5 text-[#7e8599] hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {/* Options List */}
            <div className="flex-1 overflow-y-auto p-1.5">
              {query.trim().length === 0 && (
                <button
                  type="button"
                  role="option"
                  aria-selected={value === ''}
                  onMouseEnter={() => setActiveIdx(0)}
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                    value === ''
                      ? 'bg-indigo-500/16 font-medium text-white'
                      : activeIdx === 0
                        ? 'bg-white/[0.06] text-white'
                        : 'text-[#d1d5e0] hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Server className="h-3.5 w-3.5 shrink-0 text-[#838a9c]" />
                    <span>{t('stats.allNodes')}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="rounded-md bg-emerald-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-300 tabular-nums">
                      {t('stats.onlineOfTotal', { online: onlineCount, total: nodes.length })}
                    </span>
                    {value === '' && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
                  </span>
                </button>
              )}

              {filteredNodes.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-[#6f7688]">
                  {t('common.nothingFound')}
                </div>
              ) : (
                sections.map((sec, sIdx) => (
                  <div key={sec.id} className={sIdx > 0 || query.trim().length === 0 ? 'mt-1.5' : ''}>
                    {sec.title && (
                      <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] font-medium text-[#7e8599]">
                        <span className="flex items-center gap-1.5">
                          {sec.color ? (
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${getGroupColorStyle(sec.color).dot}`}
                            />
                          ) : (
                            <span className="h-1.5 w-1.5 rounded-full bg-[#5f6679]" />
                          )}
                          <span>{sec.title}</span>
                        </span>
                        <span className="tabular-nums">{sec.items.length}</span>
                      </div>
                    )}

                    <div className="space-y-0.5">
                      {sec.items.map((n) => {
                        const optIdx = orderedOptionIds.indexOf(n.id);
                        const selected = value === n.id;
                        const highlighted = activeIdx === optIdx;
                        const flag = regionFlag(n.region);
                        const sn = statsByNodeId.get(n.id);
                        const rps = sn?.live_rps ?? n.last_metrics?.rates?.http_rps ?? 0;
                        const bps =
                          sn != null
                            ? sn.live_bps_in + sn.live_bps_out
                            : (n.last_metrics?.rates?.http_rx_bps ?? 0) +
                              (n.last_metrics?.rates?.http_tx_bps ?? 0) +
                              (n.last_metrics?.raddy?.stream?.bytes_in_per_sec ?? 0) +
                              (n.last_metrics?.raddy?.stream?.bytes_out_per_sec ?? 0);
                        const ver = n.raddy_version?.replace(/^raddy\s+/i, 'v') ?? null;

                        return (
                          <button
                            key={n.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => {
                              if (optIdx >= 0) setActiveIdx(optIdx);
                            }}
                            onClick={() => {
                              onChange(n.id);
                              setOpen(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                              selected
                                ? 'bg-indigo-500/16 text-white'
                                : highlighted
                                  ? 'bg-white/[0.06] text-white'
                                  : 'text-[#d8dce6] hover:bg-white/[0.06] hover:text-white'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <StatusDot status={n.status} />
                                <span className="truncate text-xs font-medium text-white">
                                  {flag ? `${flag} ` : ''}
                                  {n.name}
                                </span>
                                {n.region && (
                                  <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#8b93a7]">
                                    {n.region}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 truncate pl-4 text-[11px] text-[#7e8599] tabular-nums">
                                <span className="code-font">
                                  {n.host}:{n.agent_port}
                                </span>
                                {ver ? ` · ${ver}` : ''}
                                {n.status === 'online' && (rps > 0 || bps > 0)
                                  ? ` · ${rps > 0 ? `${rps.toFixed(1)} rps` : formatSpeed(bps)}`
                                  : ''}
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {n.status === 'online' && bps > 0 && rps > 0 && (
                                <span className="hidden text-[10.5px] text-emerald-300/90 tabular-nums sm:inline">
                                  {formatSpeed(bps)}
                                </span>
                              )}
                              {selected && <Check className="h-3.5 w-3.5 text-indigo-300" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

function StatsTimeRangePicker({
  selection,
  displayLabel,
  onSelect,
}: {
  selection: StatsTimeSelection;
  displayLabel: string;
  onSelect: (next: StatsTimeSelection) => void;
}) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerWrapRef = useRef<HTMLDivElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const pos = useClampedPopover(open, triggerWrapRef, 568, true);

  const [relAmount, setRelAmount] = useState('45');
  const [relUnit, setRelUnit] = useState<'m' | 'h' | 'd'>('m');
  const [absFromInput, setAbsFromInput] = useState('');
  const [absToInput, setAbsToInput] = useState('');

  const closeAndFocus = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerBtnRef.current?.focus());
  }, []);

  useEscapeLayer(open, closeAndFocus);

  useEffect(() => {
    if (!open) return;
    const { fromMs, toMs } = resolveSelectionBoundsMs(selection);
    setAbsFromInput(toLocalDatetimeInputValue(fromMs));
    setAbsToInput(toLocalDatetimeInputValue(toMs));
    if (selection.mode === 'relative') {
      const m = /^(\d+)([mhd])$/i.exec(selection.range);
      if (m) {
        setRelAmount(m[1]);
        setRelUnit(m[2].toLowerCase() as 'm' | 'h' | 'd');
      }
    }
  }, [open, selection]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerWrapRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const atNow = useMemo(() => {
    if (selection.mode === 'relative') return true;
    const toMs = Date.parse(selection.toIso);
    return !Number.isFinite(toMs) || toMs >= Date.now() - 2000;
  }, [selection]);

  const handleStep = (dir: -1 | 1) => {
    const nowMs = Date.now();
    const { fromMs, toMs } = resolveSelectionBoundsMs(selection, nowMs);
    const spanMs = Math.max(60_000, toMs - fromMs);
    if (dir < 0) {
      const nextTo = fromMs;
      const nextFrom = nextTo - spanMs;
      onSelect({
        mode: 'absolute',
        fromIso: new Date(nextFrom).toISOString(),
        toIso: new Date(nextTo).toISOString(),
        shifted: true,
      });
    } else if (!atNow) {
      const rawNextTo = toMs + spanMs;
      const clampedTo = Math.min(nowMs, rawNextTo);
      const nextFrom = clampedTo - spanMs;
      onSelect({
        mode: 'absolute',
        fromIso: new Date(nextFrom).toISOString(),
        toIso: new Date(clampedTo).toISOString(),
        shifted: clampedTo < nowMs - 2000,
      });
    }
  };

  const absValidation = useMemo(() => {
    const fMs = Date.parse(absFromInput);
    const tMs = Date.parse(absToInput);
    if (!absFromInput || !absToInput || Number.isNaN(fMs) || Number.isNaN(tMs)) {
      return { ok: false as const, error: t('stats.errInvalidDate') };
    }
    if (fMs >= tMs) {
      return { ok: false as const, error: t('stats.errFromAfterTo') };
    }
    const spanMs = tMs - fMs;
    if (spanMs > MAX_SPAN_MS) {
      return { ok: false as const, error: t('stats.errMax90d') };
    }
    return {
      ok: true as const,
      fromIso: new Date(fMs).toISOString(),
      toIso: new Date(tMs).toISOString(),
      spanText: formatHumanSpan(spanMs, locale),
    };
  }, [absFromInput, absToInput, locale, t]);

  const handleApplyRelative = (e: React.FormEvent) => {
    e.preventDefault();
    const rawN = Math.max(1, Math.floor(Number(relAmount) || 1));
    const mult = relUnit === 'm' ? 60 : relUnit === 'h' ? 3600 : 86_400;
    const totalSecs = rawN * mult;
    let nextRange = `${rawN}${relUnit}`;
    if (totalSecs < 60) nextRange = '1m';
    if (totalSecs > 90 * 86_400) nextRange = '90d';
    onSelect({ mode: 'relative', range: nextRange });
    setOpen(false);
  };

  const handleApplyAbsolute = (e: React.FormEvent) => {
    e.preventDefault();
    if (!absValidation.ok) return;
    onSelect({
      mode: 'absolute',
      fromIso: absValidation.fromIso,
      toIso: absValidation.toIso,
    });
    setOpen(false);
  };

  const calendarShortcuts: Array<{ id: CalendarShortcutId; label: string }> = [
    { id: 'today', label: t('stats.calToday') },
    { id: 'yesterday', label: t('stats.calYesterday') },
    { id: 'this_week', label: t('stats.calThisWeek') },
    { id: 'this_month', label: t('stats.calThisMonth') },
  ];

  return (
    <div
      ref={triggerWrapRef}
      className={`inline-flex h-8 items-center rounded-xl border transition-colors ${
        open
          ? 'border-indigo-400/50 bg-[#1b1f2b] ring-2 ring-indigo-500/15'
          : selection.mode === 'absolute'
            ? 'border-indigo-400/30 bg-[#181c27]'
            : 'border-white/[0.08] bg-[#171a21]'
      }`}
    >
      <button
        type="button"
        title={t('stats.stepBack')}
        aria-label={t('stats.stepBack')}
        onClick={() => handleStep(-1)}
        className="inline-flex h-full w-7 items-center justify-center rounded-l-xl border-r border-white/[0.06] text-[#8b93a7] transition-colors hover:bg-white/[0.06] hover:text-white"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </button>

      <button
        ref={triggerBtnRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-full items-center gap-2 px-2.5 text-xs font-medium text-white transition-colors hover:bg-white/[0.04] tabular-nums"
      >
        {selection.mode === 'absolute' ? (
          <Calendar className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
        ) : (
          <Clock className="h-3.5 w-3.5 shrink-0 text-indigo-300" />
        )}
        <span className="max-w-[210px] truncate">{displayLabel}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#7e8599] transition-transform duration-150 ${
            open ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      <button
        type="button"
        disabled={atNow}
        title={t('stats.stepForward')}
        aria-label={t('stats.stepForward')}
        onClick={() => handleStep(1)}
        className="inline-flex h-full w-7 items-center justify-center rounded-r-xl border-l border-white/[0.06] text-[#8b93a7] transition-colors hover:bg-white/[0.06] hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label={t('stats.customRangeTitle')}
            style={{
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
            }}
            className="animate-toast-enter z-[80] overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#181c26]/98 shadow-2xl shadow-black/80 backdrop-blur-xl"
          >
            <div className="grid grid-cols-1 divide-y divide-white/[0.07] sm:grid-cols-[216px_1fr] sm:divide-x sm:divide-y-0">
              {/* Left Column: Quick Presets & Calendar Shortcuts */}
              <div className="space-y-3.5 p-3.5">
                <div>
                  <div className="mb-2 text-[11px] font-medium text-[#8b93a7]">
                    {t('stats.quickRangesTitle')}
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-3">
                    {QUICK_PRESETS.map((p) => {
                      const active = selection.mode === 'relative' && selection.range === p;
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => {
                            onSelect({ mode: 'relative', range: p });
                            setOpen(false);
                          }}
                          className={`h-7 rounded-lg border text-xs font-medium transition-colors tabular-nums ${
                            active
                              ? 'border-indigo-400/50 bg-indigo-500/22 text-white'
                              : 'border-white/[0.06] bg-[#11141c] text-[#b9c0d0] hover:border-white/[0.14] hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          {p}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="border-t border-white/[0.06] pt-3">
                  <div className="mb-1.5 text-[11px] font-medium text-[#8b93a7]">
                    {t('stats.calendarTitle')}
                  </div>
                  <div className="grid grid-cols-2 gap-1 sm:grid-cols-1">
                    {calendarShortcuts.map((sc) => {
                      const active =
                        selection.mode === 'absolute' && selection.shortcut === sc.id;
                      return (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => {
                            const bounds = buildCalendarShortcutBounds(sc.id);
                            onSelect({
                              mode: 'absolute',
                              fromIso: bounds.fromIso,
                              toIso: bounds.toIso,
                              shortcut: sc.id,
                            });
                            setOpen(false);
                          }}
                          className={`flex items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs transition-colors ${
                            active
                              ? 'bg-indigo-500/20 font-medium text-white'
                              : 'text-[#c9cedc] hover:bg-white/[0.06] hover:text-white'
                          }`}
                        >
                          <span>{sc.label}</span>
                          {active && <Check className="h-3.5 w-3.5 text-indigo-300" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Right Column: Custom Relative & Absolute From / To */}
              <div className="space-y-4 p-3.5">
                <div className="text-xs font-medium text-white">{t('stats.customRangeTitle')}</div>

                {/* Quick Custom Relative: Last [N] [min | hours | days] */}
                <form onSubmit={handleApplyRelative} className="space-y-2">
                  <div className="text-[11px] text-[#8b93a7]">
                    {t('stats.customRelativeLabel')}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-[#98a0b4]">{t('stats.lastWord')}</span>
                    <input
                      type="number"
                      min={1}
                      max={129600}
                      value={relAmount}
                      onChange={(e) => setRelAmount(e.target.value)}
                      aria-label={t('stats.customRelativeLabel')}
                      className="h-8 w-16 rounded-xl border border-white/[0.08] bg-[#0f1218] px-2.5 text-xs text-white tabular-nums focus:border-indigo-400/50 focus:outline-none"
                    />
                    <div className="inline-flex h-8 items-center rounded-xl border border-white/[0.08] bg-[#0f1218] p-0.5 text-[11px]">
                      {(
                        [
                          { id: 'm', label: t('stats.unitMin') },
                          { id: 'h', label: t('stats.unitHours') },
                          { id: 'd', label: t('stats.unitDays') },
                        ] as const
                      ).map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => setRelUnit(u.id)}
                          className={`h-full rounded-lg px-2 font-medium transition-colors ${
                            relUnit === u.id
                              ? 'bg-indigo-500/25 text-white'
                              : 'text-[#838a9c] hover:text-white'
                          }`}
                        >
                          {u.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="submit"
                      className="h-8 rounded-xl border border-indigo-400/35 bg-indigo-500/16 px-3 text-xs font-medium text-indigo-100 transition-colors hover:bg-indigo-500/26"
                    >
                      {t('stats.applyBtn')}
                    </button>
                  </div>
                </form>

                {/* Absolute From / To */}
                <form
                  onSubmit={handleApplyAbsolute}
                  className="space-y-2.5 border-t border-white/[0.06] pt-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#8b93a7]">
                      {t('stats.absoluteRangeLabel')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAbsToInput(toLocalDatetimeInputValue(Date.now()))}
                      className="rounded-md border border-white/[0.08] bg-[#11141c] px-2 py-0.5 text-[10.5px] font-medium text-indigo-200 transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/14"
                    >
                      {t('stats.nowBtn')}
                    </button>
                  </div>

                  <div className="space-y-2">
                    <div>
                      <label className="mb-1 block text-[11px] text-[#7e8599]">
                        {t('stats.fromLabel')}
                      </label>
                      <input
                        type="datetime-local"
                        value={absFromInput}
                        onChange={(e) => setAbsFromInput(e.target.value)}
                        aria-label={t('stats.fromLabel')}
                        style={{ colorScheme: 'dark' }}
                        className="h-8 w-full rounded-xl border border-white/[0.08] bg-[#0f1218] px-2.5 text-xs text-white tabular-nums focus:border-indigo-400/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] text-[#7e8599]">
                        {t('stats.toLabel')}
                      </label>
                      <input
                        type="datetime-local"
                        value={absToInput}
                        onChange={(e) => setAbsToInput(e.target.value)}
                        aria-label={t('stats.toLabel')}
                        style={{ colorScheme: 'dark' }}
                        className="h-8 w-full rounded-xl border border-white/[0.08] bg-[#0f1218] px-2.5 text-xs text-white tabular-nums focus:border-indigo-400/50 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="min-h-[18px] text-[11px] tabular-nums">
                    {absValidation.ok ? (
                      <span className="text-emerald-300/90">
                        {t('stats.spanPreview', { span: absValidation.spanText })}
                      </span>
                    ) : (
                      <span className="text-rose-300">{absValidation.error}</span>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={!absValidation.ok}
                    className="inline-flex h-8 w-full items-center justify-center rounded-xl bg-indigo-500 px-3 text-xs font-medium text-white transition-colors hover:bg-indigo-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {t('stats.applyRangeBtn')}
                  </button>
                </form>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

function SubTabBar({
  value,
  onChange,
  sitesCount,
  nodesCount,
}: {
  value: StatsTab;
  onChange: (next: StatsTab) => void;
  sitesCount: number;
  nodesCount: number;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<StatsTab>(value);
  const tabs: Array<{ id: StatsTab; label: string; badge?: number }> = [
    { id: 'overview', label: t('stats.tabOverview') },
    { id: 'nodes', label: t('stats.tabNodes'), badge: nodesCount },
    { id: 'sites', label: t('stats.tabSites'), badge: sitesCount },
    { id: 'l4', label: t('stats.tabL4') },
  ];

  return (
    <div className="max-w-full overflow-x-auto">
      <div
        ref={containerRef}
        className="relative inline-flex min-w-max items-center gap-0.5 rounded-2xl border border-white/[0.06] bg-[#171a21] p-1"
      >
        <span
          ref={pillRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-xl bg-white/[0.1] opacity-0 will-change-transform"
        />
        {tabs.map((tab) => (
          <button
            key={tab.id}
            ref={registerItem(tab.id)}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`relative z-10 inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-medium transition-colors ${
              value === tab.id ? 'text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
            }`}
          >
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-[#98a0b4] tabular-nums">
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

export function StatisticsPage({
  nodes,
  nodeGroups,
  externalNodeId = null,
  onClearExternalNodeId,
  onOpenNode,
}: {
  nodes: NodeRow[];
  nodeGroups: NodeGroupRow[];
  externalNodeId?: string | null;
  onClearExternalNodeId?: () => void;
  onOpenNode: (nodeId: string) => void;
}) {
  const { locale, t } = useI18n();
  const [tab, setTab] = useState<StatsTab>('overview');
  const [timeSelection, setTimeSelection] = useState<StatsTimeSelection>({
    mode: 'relative',
    range: '1h',
  });
  const [lastRelativeRange, setLastRelativeRange] = useState<string>('1h');
  const [groupId, setGroupId] = useState<string>('');
  const [nodeId, setNodeId] = useState<string>(externalNodeId ?? '');
  const [liveEnabled, setLiveEnabled] = useState(true);

  const [data, setData] = useState<StatsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [thirdChartMode, setThirdChartMode] = useState<'auto' | 'latency' | 'resources'>('auto');

  const [nodeSort, setNodeSort] = useState<NodeSortKey>('traffic');
  const [siteSort, setSiteSort] = useState<SiteSortKey>('traffic');
  const [siteQuery, setSiteQuery] = useState('');

  // Site Detail Drawer state
  const [drillSiteName, setDrillSiteName] = useState<string | null>(null);
  const [drillSeries, setDrillSeries] = useState<StatsSeriesPoint[] | null>(null);
  const [drillSiteRow, setDrillSiteRow] = useState<SiteStatsRow | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);

  const isHistorical = useMemo(() => isHistoricalSelection(timeSelection), [timeSelection]);

  const handleSelectTime = useCallback((next: StatsTimeSelection) => {
    setTimeSelection(next);
    if (next.mode === 'relative') {
      setLastRelativeRange(next.range);
    }
    if (isHistoricalSelection(next)) {
      setLiveEnabled(false);
    }
  }, []);

  const handleBackToLive = useCallback(() => {
    setTimeSelection({ mode: 'relative', range: lastRelativeRange });
    setLiveEnabled(true);
  }, [lastRelativeRange]);

  const displayRangeLabel = useMemo(() => {
    if (timeSelection.mode === 'relative') {
      return t('stats.lastPrefix', { range: timeSelection.range });
    }
    switch (timeSelection.shortcut) {
      case 'today':
        return t('stats.calToday');
      case 'yesterday':
        return t('stats.calYesterday');
      case 'this_week':
        return t('stats.calThisWeek');
      case 'this_month':
        return t('stats.calThisMonth');
      default:
        return formatAbsoluteRangeLabel(timeSelection.fromIso, timeSelection.toIso, locale);
    }
  }, [timeSelection, locale, t]);

  const activeSpanSecs = useMemo(() => {
    if (data?.from && data?.to) {
      const f = Date.parse(data.from);
      const to = Date.parse(data.to);
      if (Number.isFinite(f) && Number.isFinite(to) && to > f) {
        return Math.max(1, Math.round((to - f) / 1000));
      }
    }
    return resolveSelectionBoundsMs(timeSelection).spanSecs;
  }, [data?.from, data?.to, timeSelection]);

  const buildQueryParams = useCallback(
    (site?: string | null): StatsQueryParams => {
      if (timeSelection.mode === 'relative') {
        return {
          range: timeSelection.range,
          group_id: groupId || null,
          node_id: nodeId || null,
          site: site ?? null,
        };
      }
      const bounds =
        timeSelection.shortcut &&
        timeSelection.shortcut !== 'yesterday' &&
        !timeSelection.shifted
          ? buildCalendarShortcutBounds(timeSelection.shortcut)
          : { fromIso: timeSelection.fromIso, toIso: timeSelection.toIso };
      return {
        from: bounds.fromIso,
        to: bounds.toIso,
        group_id: groupId || null,
        node_id: nodeId || null,
        site: site ?? null,
      };
    },
    [timeSelection, groupId, nodeId],
  );

  useEffect(() => {
    if (externalNodeId) {
      setNodeId(externalNodeId);
      setGroupId('');
      onClearExternalNodeId?.();
    }
  }, [externalNodeId, onClearExternalNodeId]);

  const fetchOverview = useCallback(
    async (signal?: AbortSignal, showSpinner = false) => {
      if (showSpinner) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const res = await api.statsOverview(buildQueryParams(null), signal);
        if (!signal?.aborted) {
          setData(res);
          setLoadError(null);
        }
      } catch (err) {
        if (!signal?.aborted && showSpinner) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!signal?.aborted && showSpinner) {
          setLoading(false);
        }
      }
    },
    [buildQueryParams],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchOverview(controller.signal, true);
    return () => controller.abort();
  }, [fetchOverview]);

  useEffect(() => {
    if (!liveEnabled || isHistorical) return;
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void fetchOverview(undefined, false);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [liveEnabled, isHistorical, fetchOverview]);

  // Fetch Site Drilldown time-series whenever `drillSiteName` or filters change
  useEffect(() => {
    if (!drillSiteName) {
      setDrillSeries(null);
      setDrillSiteRow(null);
      return;
    }
    const controller = new AbortController();
    setDrillLoading(true);
    void api
      .statsSites(buildQueryParams(drillSiteName), controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setDrillSeries(res.series);
        setDrillSiteRow(
          res.selected_site ?? res.sites.find((s) => s.site === drillSiteName) ?? null,
        );
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setDrillLoading(false);
      });
    return () => controller.abort();
  }, [drillSiteName, buildQueryParams]);

  const selectableNodes = useMemo(
    () => (groupId ? nodes.filter((n) => n.group_id === groupId) : nodes),
    [nodes, groupId],
  );

  const summary = data?.summary;
  const series = data?.series ?? [];
  const hasLatencyData = useMemo(
    () =>
      (summary?.avg_latency_ms ?? 0) > 0 ||
      series.some((pt) => pt.avg_ms > 0 || pt.p95_ms > 0),
    [summary?.avg_latency_ms, series],
  );
  const effectiveThirdMode =
    thirdChartMode === 'auto' ? (hasLatencyData ? 'latency' : 'resources') : thirdChartMode;

  const sortedNodes = useMemo<NodeStatsRow[]>(() => {
    const list = [...(data?.nodes ?? [])];
    list.sort((a, b) => {
      switch (nodeSort) {
        case 'requests':
          return b.total_requests - a.total_requests;
        case 'rps':
          return b.live_rps - a.live_rps;
        case 'cpu':
          return b.cpu_pct - a.cpu_pct;
        case 'errors':
          return b.req_5xx + b.upstream_errors - (a.req_5xx + a.upstream_errors);
        default:
          return b.total_bytes_in + b.total_bytes_out - (a.total_bytes_in + a.total_bytes_out);
      }
    });
    return list;
  }, [data?.nodes, nodeSort]);

  const filteredSites = useMemo<SiteStatsRow[]>(() => {
    const q = siteQuery.trim().toLowerCase();
    const list = (data?.sites ?? []).filter((s) => !q || s.site.toLowerCase().includes(q));
    list.sort((a, b) => {
      switch (siteSort) {
        case 'requests':
          return b.total_requests - a.total_requests;
        case 'rps':
          return b.live_rps - a.live_rps;
        case 'latency':
          return b.p95_ms - a.p95_ms;
        case 'errors':
          return b.req_5xx + b.upstream_errors - (a.req_5xx + a.upstream_errors);
        default:
          return b.total_bytes - a.total_bytes;
      }
    });
    return list;
  }, [data?.sites, siteQuery, siteSort]);

  const rpsChartSeries = useMemo<ChartSeriesDef[]>(
    () => [
      { id: '2xx', label: '2xx', color: '#34D399', getValue: (p) => p.rps_2xx },
      { id: '3xx', label: '3xx', color: '#38BDF8', fill: false, getValue: (p) => p.rps_3xx },
      { id: '4xx', label: '4xx', color: '#FBBF24', fill: false, getValue: (p) => p.rps_4xx },
      { id: '5xx', label: '5xx', color: '#FB7185', fill: false, getValue: (p) => p.rps_5xx },
    ],
    [],
  );

  const bandwidthChartSeries = useMemo<ChartSeriesDef[]>(
    () => [
      { id: 'in', label: t('home.in'), color: '#34D399', getValue: (p) => p.total_bps_in },
      { id: 'out', label: t('home.out'), color: '#818CF8', getValue: (p) => p.total_bps_out },
    ],
    [t],
  );

  const latencyChartSeries = useMemo<ChartSeriesDef[]>(
    () => [
      { id: 'avg', label: 'Avg', color: '#38BDF8', getValue: (p) => p.avg_ms },
      { id: 'p95', label: 'p95', color: '#A78BFA', getValue: (p) => p.p95_ms },
    ],
    [],
  );

  const resourceChartSeries = useMemo<ChartSeriesDef[]>(
    () => [
      { id: 'cpu', label: 'CPU', color: '#818CF8', getValue: (p) => p.cpu_avg },
      { id: 'mem', label: 'RAM', color: '#34D399', getValue: (p) => p.mem_pct },
    ],
    [],
  );

  const successPct = useMemo(() => {
    if (!summary || summary.total_requests <= 0) return 100;
    return Number(
      (((summary.req_2xx + summary.req_3xx) / summary.total_requests) * 100).toFixed(2),
    );
  }, [summary]);

  const activeDrillSite =
    drillSiteRow ??
    (drillSiteName ? (data?.sites.find((s) => s.site === drillSiteName) ?? null) : null);

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title={t('stats.title')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isHistorical ? (
              <div className="inline-flex h-8 items-center rounded-xl border border-amber-400/25 bg-amber-500/10 text-xs">
                <span className="inline-flex items-center gap-1.5 px-2.5 font-medium text-amber-200">
                  <History className="h-3.5 w-3.5 text-amber-300" />
                  <span>{t('stats.historicalBadge')}</span>
                </span>
                <button
                  type="button"
                  onClick={handleBackToLive}
                  className="inline-flex h-full items-center gap-1.5 rounded-r-xl border-l border-amber-400/20 bg-white/[0.04] px-2.5 font-medium text-white transition-colors hover:bg-white/[0.1]"
                >
                  <Play className="h-3 w-3 text-emerald-300" />
                  <span>{t('stats.backToLive')}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setLiveEnabled((v) => !v)}
                className={`inline-flex h-8 items-center gap-2 rounded-xl border px-3 text-xs font-medium transition-colors ${
                  liveEnabled
                    ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/16'
                    : 'border-white/[0.08] bg-[#171a21] text-[#8b93a7] hover:text-white'
                }`}
              >
                {liveEnabled ? (
                  <>
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                    <span>{t('stats.live5s')}</span>
                    <Pause className="h-3 w-3 opacity-70" />
                  </>
                ) : (
                  <>
                    <Play className="h-3 w-3" />
                    <span>{t('stats.paused')}</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchOverview(undefined, true)}
              className={`${btnGhostCls} !h-8 !px-3`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{t('nav.refresh')}</span>
            </button>
          </div>
        }
      />

      {/* Sticky Mist Glass Filter & Sub-Tab Strip */}
      <div className="sticky top-2 z-30 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-[#151820]/90 p-2.5 shadow-lg shadow-black/40 backdrop-blur-xl">
        <SubTabBar
          value={tab}
          onChange={setTab}
          sitesCount={data?.sites.length ?? 0}
          nodesCount={data?.nodes.length ?? nodes.length}
        />

        <div className="flex flex-wrap items-center gap-2">
          {nodeGroups.length > 0 && (
            <StatsGroupDropdown
              groups={nodeGroups}
              nodes={nodes}
              value={groupId}
              onChange={(nextGid) => {
                setGroupId(nextGid);
                if (nextGid && nodeId) {
                  const curNode = nodes.find((n) => n.id === nodeId);
                  if (curNode && curNode.group_id !== nextGid) {
                    setNodeId('');
                  }
                }
              }}
            />
          )}

          {selectableNodes.length > 0 && (
            <StatsNodeDropdown
              nodes={selectableNodes}
              groups={groupId ? nodeGroups.filter((g) => g.id === groupId) : nodeGroups}
              statsNodes={data?.nodes ?? []}
              value={nodeId}
              onChange={setNodeId}
            />
          )}

          {(groupId || nodeId) && (
            <button
              type="button"
              onClick={() => {
                setGroupId('');
                setNodeId('');
              }}
              className="inline-flex h-8 items-center gap-1 rounded-xl border border-indigo-400/30 bg-indigo-500/12 px-2.5 text-xs font-medium text-indigo-200 transition-colors hover:bg-indigo-500/20"
            >
              <X className="h-3 w-3" />
              <span>{t('stats.clearFilters')}</span>
            </button>
          )}

          <StatsTimeRangePicker
            selection={timeSelection}
            displayLabel={displayRangeLabel}
            onSelect={handleSelectTime}
          />
        </div>
      </div>

      {!data && loading ? (
        <div className="flex min-h-[300px] items-center justify-center gap-2 text-xs text-[#7e8599]">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-300" />
          <span>{t('common.loading')}</span>
        </div>
      ) : !data && loadError ? (
        <div className="flex min-h-[260px] items-center justify-center">
          <div className="w-full max-w-md space-y-3 rounded-2xl border border-white/[0.07] bg-[#171a21] p-6 text-center text-xs">
            <div className="text-sm font-medium text-white">{t('stats.loadFailed')}</div>
            <p className="break-words text-rose-200/90">{loadError}</p>
            <div className="pt-1">
              <button
                type="button"
                onClick={() => void fetchOverview(undefined, true)}
                className={`${btnGhostCls} !h-8 !px-3.5`}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{t('nav.refresh')}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        summary && (
          <>
            {/* ============================================================== */}
            {/* TAB 1: OVERVIEW                                                */}
            {/* ============================================================== */}
            {tab === 'overview' && (
              <div className="space-y-5">
                {/* 5 KPI Cards */}
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-5">
                  {/* 1. HTTP Requests & Live RPS */}
                  <div className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-[#7e8599]">
                      <span>{t('stats.kpiRequests')}</span>
                      <Activity className="h-3.5 w-3.5 text-emerald-300/80" />
                    </div>
                    <div className="mt-2.5 text-2xl font-medium tracking-tight text-white">
                      {formatCompactCount(summary.total_requests)}
                    </div>
                    <div className="mt-1.5 text-[11px] text-[#8b93a7]">
                      {t('stats.liveRpsSub', {
                        live: summary.live_rps.toFixed(1),
                        avg: summary.avg_rps.toFixed(1),
                      })}
                    </div>
                  </div>

                  {/* 2. Total Bandwidth (HTTP + L4) */}
                  <div className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-[#7e8599]">
                      <span>{t('stats.kpiBandwidth')}</span>
                      <BarChart3 className="h-3.5 w-3.5 text-indigo-300/85" />
                    </div>
                    <div className="mt-2.5 text-2xl font-medium tracking-tight text-white">
                      {formatBytes(summary.total_bytes_in + summary.total_bytes_out)}
                    </div>
                    <div className="mt-1.5 text-[11px] text-[#8b93a7]">
                      {t('stats.bandwidthSub', {
                        rx: formatSpeed(summary.live_bps_in),
                        tx: formatSpeed(summary.live_bps_out),
                      })}
                    </div>
                  </div>

                  {/* 3. Latency Avg / p95 */}
                  <div className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-[#7e8599]">
                      <span>{t('stats.kpiLatency')}</span>
                      <Globe className="h-3.5 w-3.5 text-sky-300/85" />
                    </div>
                    <div className="mt-2.5 text-2xl font-medium tracking-tight text-white">
                      {summary.avg_latency_ms > 0 ? (
                        <>
                          {summary.avg_latency_ms.toFixed(1)}{' '}
                          <span className="text-base font-normal text-[#7e8599]">
                            / {summary.p95_latency_ms.toFixed(1)} ms
                          </span>
                        </>
                      ) : (
                        '—'
                      )}
                    </div>
                    <div className="mt-1.5 text-[11px] text-[#8b93a7]">
                      {summary.avg_latency_ms > 0
                        ? t('stats.latencySub', {
                            p50: summary.p50_latency_ms.toFixed(1),
                            p95: summary.p95_latency_ms.toFixed(1),
                            p99: summary.p99_latency_ms.toFixed(1),
                          })
                        : t('stats.noLatencyYet')}
                    </div>
                  </div>

                  {/* 4. Response Statuses Mix */}
                  <div className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-[#7e8599]">
                      <span>{t('stats.kpiStatusMix')}</span>
                      <span
                        className={`text-[11px] font-medium ${
                          summary.error_5xx_pct > 1 ? 'text-rose-300' : 'text-emerald-300'
                        }`}
                      >
                        {successPct}% ok
                      </span>
                    </div>
                    <div className="mt-3">
                      <StatusMixBar
                        r2={summary.req_2xx}
                        r3={summary.req_3xx}
                        r4={summary.req_4xx}
                        r5={summary.req_5xx}
                      />
                    </div>
                    <div className="mt-2 text-[11px] text-[#8b93a7]">
                      {t('stats.errors5xxSub', {
                        err: summary.error_5xx_pct.toFixed(2),
                        c4: summary.client_4xx_pct.toFixed(2),
                      })}
                    </div>
                  </div>

                  {/* 5. Active Connections & Security */}
                  <div className="flex flex-col justify-between rounded-2xl border border-white/[0.06] bg-[#171a21] p-4 tabular-nums sm:col-span-2 xl:col-span-1">
                    <div className="flex items-center justify-between text-[11.5px] font-medium text-[#7e8599]">
                      <span>{t('stats.kpiConnsSec')}</span>
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-300/80" />
                    </div>
                    <div className="mt-2.5 flex items-baseline gap-2 text-2xl font-medium tracking-tight text-white">
                      <span>{summary.active_connections.total.toLocaleString()}</span>
                      <span className="text-xs font-normal text-[#6f7688]">
                        ({summary.online_nodes}/{summary.total_nodes} online)
                      </span>
                    </div>
                    <div className="mt-1.5 truncate text-[11px] text-[#8b93a7]">
                      {t('stats.blocksSub', {
                        waf: summary.security.waf_blocked,
                        rl: summary.security.rate_limited,
                        ue: summary.security.upstream_errors,
                      })}
                    </div>
                  </div>
                </div>

                {/* Primary Charts Grid */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* Chart 1: Requests/sec by Status Class */}
                  <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
                    <h3 className="mb-3 text-sm font-medium text-white">
                      {t('stats.chartRpsTitle')}
                    </h3>
                    <InteractiveTimeSeriesChart
                      points={series}
                      series={rpsChartSeries}
                      spanSecs={activeSpanSecs}
                      locale={locale}
                      formatValue={(v) => `${v.toFixed(v >= 10 ? 1 : 2)} rps`}
                    />
                  </div>

                  {/* Chart 2: Traffic Bandwidth In / Out */}
                  <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
                    <h3 className="mb-3 text-sm font-medium text-white">
                      {t('stats.chartBandwidthTitle')}
                    </h3>
                    <InteractiveTimeSeriesChart
                      points={series}
                      series={bandwidthChartSeries}
                      spanSecs={activeSpanSecs}
                      locale={locale}
                      formatValue={formatSpeed}
                    />
                  </div>
                </div>

                {/* Chart 3: Latency Avg & p95 OR Resource Utilization (CPU & RAM %) */}
                <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-medium text-white">
                      {effectiveThirdMode === 'latency'
                        ? t('stats.chartLatencyTitle')
                        : t('stats.chartResourcesTitle')}
                    </h3>
                    <div className="inline-flex rounded-xl border border-white/[0.06] bg-[#11141c] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setThirdChartMode('latency')}
                        className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                          effectiveThirdMode === 'latency'
                            ? 'bg-white/[0.11] text-white'
                            : 'text-[#7e8599] hover:text-white'
                        }`}
                      >
                        {t('stats.modeLatency')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setThirdChartMode('resources')}
                        className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                          effectiveThirdMode === 'resources'
                            ? 'bg-white/[0.11] text-white'
                            : 'text-[#7e8599] hover:text-white'
                        }`}
                      >
                        {t('stats.modeResources')}
                      </button>
                    </div>
                  </div>
                  <InteractiveTimeSeriesChart
                    points={series}
                    series={
                      effectiveThirdMode === 'latency' ? latencyChartSeries : resourceChartSeries
                    }
                    spanSecs={activeSpanSecs}
                    locale={locale}
                    formatValue={(v) =>
                      effectiveThirdMode === 'latency' ? `${v.toFixed(1)} ms` : `${v.toFixed(1)}%`
                    }
                    height={176}
                  />
                </div>

                {/* Top 5 Sites & Top 5 Nodes Mini-Leaderboards */}
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* Top 5 Sites */}
                  <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
                    <div className="mb-3.5 flex items-center justify-between">
                      <h3 className="text-sm font-medium text-white">
                        {t('stats.topSitesTitle')}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setTab('sites')}
                        className="text-xs font-medium text-indigo-300 transition-colors hover:text-indigo-200"
                      >
                        {t('stats.viewAllSites')} →
                      </button>
                    </div>

                    {data.sites.length === 0 ? (
                      <div className="py-6 text-center text-xs text-[#6f7688]">
                        {t('stats.noSitesYet')}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {data.sites.slice(0, 5).map((s) => (
                          <button
                            key={s.site}
                            type="button"
                            onClick={() => setDrillSiteName(s.site)}
                            className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.05] bg-[#11141c] px-3.5 py-2.5 text-left text-xs transition-colors hover:border-indigo-400/35 hover:bg-[#151924]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                {s.tls ? (
                                  <Lock className="h-3 w-3 shrink-0 text-emerald-400" />
                                ) : (
                                  <Unlock className="h-3 w-3 shrink-0 text-[#697084]" />
                                )}
                                <span className="truncate font-medium text-[#f1f3f7]">
                                  {s.site}
                                </span>
                                <span className="shrink-0 text-[10.5px] text-[#6f7688] tabular-nums">
                                  {s.traffic_share_pct}%
                                </span>
                              </div>
                              <div className="mt-1.5">
                                <ProgressBar value={s.traffic_share_pct} color="indigo" />
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <div className="font-medium text-white">
                                {formatBytes(s.total_bytes)}
                              </div>
                              <div className="text-[11px] text-[#7e8599]">
                                {s.live_rps.toFixed(1)} rps
                                {s.p95_ms > 0 ? ` · p95 ${s.p95_ms.toFixed(1)}ms` : ''}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Top 5 Nodes */}
                  <div className="rounded-2xl border border-white/[0.06] bg-[#171a21] p-5">
                    <div className="mb-3.5 flex items-center justify-between">
                      <h3 className="text-sm font-medium text-white">
                        {t('stats.topNodesTitle')}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setTab('nodes')}
                        className="text-xs font-medium text-indigo-300 transition-colors hover:text-indigo-200"
                      >
                        {t('stats.viewAllNodes')} →
                      </button>
                    </div>

                    {data.nodes.length === 0 ? (
                      <div className="py-6 text-center text-xs text-[#6f7688]">
                        {t('stats.noNodesYet')}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {data.nodes.slice(0, 5).map((n) => {
                          const flag = regionFlag(n.region);
                          return (
                            <button
                              key={n.node_id}
                              type="button"
                              onClick={() => setNodeId(n.node_id === nodeId ? '' : n.node_id)}
                              className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                                nodeId === n.node_id
                                  ? 'border-indigo-400/45 bg-indigo-500/10'
                                  : 'border-white/[0.05] bg-[#11141c] hover:border-indigo-400/35 hover:bg-[#151924]'
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <StatusDot status={n.status} glow={n.status === 'online'} />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 truncate font-medium text-[#f1f3f7]">
                                    <span className="truncate">
                                      {flag ? `${flag} ` : ''}
                                      {n.name}
                                    </span>
                                    <NodeGroupBadge
                                      name={n.group_name}
                                      color={n.group_color}
                                      compact
                                    />
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-[#7e8599] tabular-nums">
                                    CPU {n.cpu_pct}% · RAM {n.mem_pct}% · {n.active_conns} conns
                                  </div>
                                </div>
                              </div>
                              <div className="shrink-0 text-right tabular-nums">
                                <div className="font-medium text-white">
                                  {formatBytes(n.total_bytes_in + n.total_bytes_out)}
                                </div>
                                <div className="text-[11px] text-[#7e8599]">
                                  {n.live_rps.toFixed(1)} rps ·{' '}
                                  {formatSpeed(n.live_bps_in + n.live_bps_out)}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* TAB 2: NODES & GROUPS                                          */}
            {/* ============================================================== */}
            {tab === 'nodes' && (
              <div className="space-y-5">
                {/* Group Rollup Cards */}
                {data.groups.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-medium tracking-wide text-[#838a9c] uppercase">
                      {t('stats.groupsSectionTitle')}
                    </h3>
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                      {data.groups.map((g) => {
                        const st = getGroupColorStyle(g.color);
                        const active = g.group_id !== null && groupId === g.group_id;
                        return (
                          <div
                            key={g.group_id ?? '__ungrouped'}
                            onClick={() => {
                              if (g.group_id) {
                                setGroupId(active ? '' : g.group_id);
                                setNodeId('');
                              }
                            }}
                            className={`rounded-2xl border p-4 text-xs transition-colors tabular-nums ${
                              g.group_id ? 'cursor-pointer' : ''
                            } ${
                              active
                                ? 'border-indigo-400/45 bg-[#1b1f2b]'
                                : 'border-white/[0.06] bg-[#171a21] hover:border-white/[0.12]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 font-medium ${st.badge}`}
                              >
                                <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                                <span>{g.name}</span>
                              </span>
                              <span className="text-[11px] text-[#7e8599]">
                                {g.online_count}/{g.node_count} online
                              </span>
                            </div>

                            <div className="mt-3 grid grid-cols-3 gap-2">
                              <div>
                                <div className="text-[10.5px] text-[#697084]">Traffic</div>
                                <div className="mt-0.5 font-medium text-white">
                                  {formatBytes(g.total_bytes_in + g.total_bytes_out)}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10.5px] text-[#697084]">Live RPS</div>
                                <div className="mt-0.5 font-medium text-white">
                                  {g.live_rps.toFixed(1)}
                                </div>
                              </div>
                              <div>
                                <div className="text-[10.5px] text-[#697084]">CPU / RAM</div>
                                <div className="mt-0.5 font-medium text-white">
                                  {g.cpu_avg_pct}% / {g.mem_pct}%
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Per-Node Sortable Table */}
                <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-5 py-3.5">
                    <div className="flex items-center gap-2">
                      <Server className="h-4 w-4 text-indigo-300" />
                      <h3 className="text-sm font-medium text-white">
                        {t('stats.nodesTableTitle')}
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-[11px]">
                      {(
                        [
                          ['traffic', t('stats.sortTraffic')],
                          ['requests', t('stats.sortRequests')],
                          ['rps', t('stats.sortRps')],
                          ['cpu', t('stats.sortCpu')],
                          ['errors', t('stats.sortErrors')],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setNodeSort(k)}
                          className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                            nodeSort === k
                              ? 'bg-white/[0.11] text-white'
                              : 'text-[#7e8599] hover:text-white'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-white/[0.06] text-[11px] text-[#7e8599]">
                          <th className="px-5 py-3 font-medium">{t('stats.colNode')}</th>
                          <th className="px-4 py-3 font-medium">{t('stats.colResources')}</th>
                          <th className="px-4 py-3 text-right font-medium">
                            {t('stats.colRpsReqs')}
                          </th>
                          <th className="px-4 py-3 text-right font-medium">
                            {t('stats.colTraffic')}
                          </th>
                          <th className="px-4 py-3 text-right font-medium">
                            {t('stats.colErrors')}
                          </th>
                          <th className="px-4 py-3 text-right font-medium">
                            {t('stats.colConns')}
                          </th>
                          <th className="px-4 py-3 text-right font-medium">
                            {t('stats.colUptime')}
                          </th>
                          <th className="px-4 py-3 text-right font-medium" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05]">
                        {sortedNodes.map((n) => {
                          const flag = regionFlag(n.region);
                          const selected = nodeId === n.node_id;
                          return (
                            <tr
                              key={n.node_id}
                              onClick={() => setNodeId(selected ? '' : n.node_id)}
                              className={`cursor-pointer transition-colors hover:bg-white/[0.025] ${
                                selected ? 'bg-indigo-500/[0.08]' : ''
                              }`}
                            >
                              <td className="px-5 py-3.5">
                                <div className="flex items-center gap-2.5">
                                  <StatusDot status={n.status} glow={n.status === 'online'} />
                                  <div>
                                    <div className="flex items-center gap-1.5 font-medium text-[#f3f4f6]">
                                      <span>
                                        {flag ? `${flag} ` : ''}
                                        {n.name}
                                      </span>
                                      <NodeGroupBadge
                                        name={n.group_name}
                                        color={n.group_color}
                                        compact
                                      />
                                    </div>
                                    <div className="mt-0.5 text-[11px] text-[#697084]">
                                      {n.host} · {n.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—'}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3.5">
                                <CpuRamBars
                                  cpu={Math.round(n.cpu_pct)}
                                  memPct={Math.round(n.mem_pct)}
                                  className="w-[104px]"
                                />
                                <div className="mt-1 text-[10.5px] text-[#697084]">
                                  {formatBytes(n.mem_used_bytes)} / {formatBytes(n.mem_total_bytes)}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-right">
                                <div className="font-medium text-white">
                                  {n.live_rps.toFixed(1)} rps
                                </div>
                                <div className="mt-0.5 text-[11px] text-[#7e8599]">
                                  {formatCompactCount(n.total_requests)} reqs
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-right">
                                <div className="font-medium text-white">
                                  {formatBytes(n.total_bytes_in + n.total_bytes_out)}
                                </div>
                                <div className="mt-0.5 text-[11px] text-[#7e8599]">
                                  <span className="text-emerald-400">↓</span>
                                  {formatSpeed(n.live_bps_in)}{' '}
                                  <span className="text-indigo-400">↑</span>
                                  {formatSpeed(n.live_bps_out)}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-right">
                                <span
                                  className={
                                    n.req_5xx > 0 || n.upstream_errors > 0
                                      ? 'font-medium text-rose-300'
                                      : 'text-[#7e8599]'
                                  }
                                >
                                  {n.error_5xx_pct.toFixed(2)}%
                                </span>
                                <div className="mt-0.5 text-[11px] text-[#697084]">
                                  {n.req_5xx} 5xx · {n.upstream_errors} up
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-right font-medium text-[#dce0ea]">
                                {n.active_conns}
                              </td>
                              <td className="px-4 py-3.5 text-right text-[#98a0b4]">
                                {formatUptime(n.since_reload_secs, locale)}
                              </td>
                              <td
                                className="px-4 py-3.5 text-right"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  title={t('stats.openNodeDrawer')}
                                  onClick={() => onOpenNode(n.node_id)}
                                  className="rounded-lg p-1.5 text-[#7e8599] transition-colors hover:bg-white/[0.07] hover:text-white"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* TAB 3: PER-SITE LEADERBOARD & DRILLDOWN                        */}
            {/* ============================================================== */}
            {tab === 'sites' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <SearchInput
                    value={siteQuery}
                    onChange={setSiteQuery}
                    placeholder={t('stats.sitesSearchPlaceholder')}
                    className="min-w-[220px] max-w-sm flex-1"
                  />

                  <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.06] bg-[#171a21] p-1 text-[11px]">
                    {(
                      [
                        ['traffic', t('stats.sortTraffic')],
                        ['requests', t('stats.sortRequests')],
                        ['rps', t('stats.sortRps')],
                        ['latency', t('stats.sortLatency')],
                        ['errors', t('stats.sortErrors')],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setSiteSort(k)}
                        className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                          siteSort === k
                            ? 'bg-white/[0.11] text-white'
                            : 'text-[#7e8599] hover:text-white'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                  {filteredSites.length === 0 ? (
                    <div className="px-5 py-12 text-center text-xs text-[#6f7688]">
                      {t('stats.noSitesYet')}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-white/[0.06] text-[11px] text-[#7e8599]">
                            <th className="px-5 py-3 font-medium">{t('stats.colSite')}</th>
                            <th className="px-3 py-3 text-center font-medium">
                              {t('stats.colNodesCount')}
                            </th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colRpsReqs')}
                            </th>
                            <th className="w-[130px] px-4 py-3 font-medium">
                              {t('stats.colStatusBars')}
                            </th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colTraffic')}
                            </th>
                            <th className="w-[120px] px-4 py-3 font-medium">
                              {t('stats.colShare')}
                            </th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colLatency')}
                            </th>
                            <th className="px-5 py-3 text-right font-medium">
                              {t('stats.colSecurity')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.05]">
                          {filteredSites.map((s) => {
                            const certDays =
                              s.cert_expiry_secs !== null
                                ? Math.max(0, Math.floor(s.cert_expiry_secs / 86400))
                                : null;
                            return (
                              <tr
                                key={s.site}
                                onClick={() => setDrillSiteName(s.site)}
                                className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                              >
                                <td className="px-5 py-3.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {s.tls ? (
                                      <Lock className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                                    ) : (
                                      <Unlock className="h-3.5 w-3.5 shrink-0 text-[#697084]" />
                                    )}
                                    <span className="font-medium text-white">{s.site}</span>
                                    {certDays !== null ? (
                                      <span
                                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                                          certDays < 14
                                            ? 'border-amber-400/30 bg-amber-500/12 text-amber-200'
                                            : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-300'
                                        }`}
                                      >
                                        {t('stats.certDays', { days: certDays })}
                                      </span>
                                    ) : !s.tls ? (
                                      <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#8b93a7]">
                                        {t('stats.httpOnly')}
                                      </span>
                                    ) : null}
                                    {s.telemetry_source !== 'native' && (
                                      <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-[#8b93a7]">
                                        {s.telemetry_source === 'node_inferred'
                                          ? t('stats.inferredBadge')
                                          : t('stats.configuredBadge')}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-3 py-3.5 text-center text-[#c8cdd8]">
                                  {s.nodes_serving}
                                </td>
                                <td className="px-4 py-3.5 text-right">
                                  <div className="font-medium text-white">
                                    {s.live_rps.toFixed(1)} rps
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-[#7e8599]">
                                    {formatCompactCount(s.total_requests)} reqs
                                  </div>
                                </td>
                                <td className="px-4 py-3.5">
                                  <StatusMixBar
                                    r2={s.req_2xx}
                                    r3={s.req_3xx}
                                    r4={s.req_4xx}
                                    r5={s.req_5xx}
                                  />
                                  <div className="mt-1 flex justify-between text-[10px] text-[#6f7688]">
                                    <span>2xx {formatCompactCount(s.req_2xx)}</span>
                                    {s.req_5xx > 0 ? (
                                      <span className="text-rose-300">5xx {s.req_5xx}</span>
                                    ) : (
                                      <span>4xx {formatCompactCount(s.req_4xx)}</span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-4 py-3.5 text-right">
                                  <div className="font-medium text-white">
                                    {formatBytes(s.total_bytes)}
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-[#7e8599]">
                                    ↓{formatBytes(s.bytes_in)} · ↑{formatBytes(s.bytes_out)}
                                  </div>
                                </td>
                                <td className="px-4 py-3.5">
                                  <div className="mb-1 text-right text-[11px] text-[#98a0b4]">
                                    {s.traffic_share_pct}%
                                  </div>
                                  <ProgressBar value={s.traffic_share_pct} color="indigo" />
                                </td>
                                <td className="px-4 py-3.5 text-right">
                                  {s.avg_ms > 0 || s.p95_ms > 0 ? (
                                    <>
                                      <div className="font-medium text-white">
                                        {s.avg_ms.toFixed(1)} ms
                                      </div>
                                      <div className="mt-0.5 text-[11px] text-violet-300/90">
                                        p95 {s.p95_ms.toFixed(1)} ms
                                      </div>
                                    </>
                                  ) : (
                                    <span className="text-[#697084]">—</span>
                                  )}
                                </td>
                                <td className="px-5 py-3.5 text-right">
                                  <span
                                    className={
                                      s.waf_blocked > 0 || s.rate_limited > 0
                                        ? 'text-amber-200'
                                        : 'text-[#6f7688]'
                                    }
                                  >
                                    {s.rate_limited} / {s.waf_blocked}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* TAB 4: LAYER 4 & SECURITY                                      */}
            {/* ============================================================== */}
            {tab === 'l4' && (
              <div className="space-y-5">
                {/* 3 Gauges & Protection Cards */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {/* Upstream Pool */}
                  <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 text-xs tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">{t('stats.poolCardTitle')}</span>
                      <Layers className="h-4 w-4 text-indigo-300" />
                    </div>
                    <div className="flex items-baseline justify-between">
                      <span className="text-[11px] text-[#7e8599]">{t('stats.poolHitRate')}</span>
                      <span className="text-xl font-medium text-white">
                        {summary.pool.hit_rate_pct.toFixed(1)}%
                      </span>
                    </div>
                    <ProgressBar value={summary.pool.hit_rate_pct} color="indigo" />
                    <div className="text-[11px] text-[#8b93a7]">
                      {t('stats.poolHitsDials', {
                        hits: summary.pool.hits.toLocaleString(),
                        dials: summary.pool.dials.toLocaleString(),
                      })}
                    </div>
                    <div className="grid grid-cols-3 gap-2 border-t border-white/[0.05] pt-2.5 text-[11px]">
                      <div>
                        <div className="text-[#697084]">Streams</div>
                        <div className="font-medium text-white">{summary.pool.active_streams}</div>
                      </div>
                      <div>
                        <div className="text-[#697084]">Conns</div>
                        <div className="font-medium text-white">{summary.pool.active_conns}</div>
                      </div>
                      <div>
                        <div className="text-[#697084]">Waiters</div>
                        <div
                          className={`font-medium ${
                            summary.pool.waiters > 0 ? 'text-amber-300' : 'text-white'
                          }`}
                        >
                          {summary.pool.waiters}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Static File Cache */}
                  <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 text-xs tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">{t('stats.cacheCardTitle')}</span>
                      <Activity className="h-4 w-4 text-emerald-300" />
                    </div>
                    <div className="flex items-baseline justify-between">
                      <span className="text-[11px] text-[#7e8599]">{t('stats.cacheHitRate')}</span>
                      <span className="text-xl font-medium text-white">
                        {summary.static_cache.hit_rate_pct.toFixed(1)}%
                      </span>
                    </div>
                    <ProgressBar value={summary.static_cache.hit_rate_pct} color="emerald" />
                    <div className="text-[11px] text-[#8b93a7]">
                      {t('stats.cacheHitsMisses', {
                        hits: summary.static_cache.hits.toLocaleString(),
                        misses: summary.static_cache.misses.toLocaleString(),
                      })}
                    </div>
                    <div className="grid grid-cols-2 gap-2 border-t border-white/[0.05] pt-2.5 text-[11px]">
                      <div>
                        <div className="text-[#697084]">HTTPS / HTTP</div>
                        <div className="font-medium text-white">
                          {summary.active_connections.https} / {summary.active_connections.http}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#697084]">L4 / WS</div>
                        <div className="font-medium text-white">
                          {summary.active_connections.stream} /{' '}
                          {summary.active_connections.websocket}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Edge Protection & Rejections */}
                  <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#171a21] p-5 text-xs tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-white">
                        {t('stats.securityCardTitle')}
                      </span>
                      <ShieldAlert className="h-4 w-4 text-amber-300" />
                    </div>
                    {(
                      [
                        [t('stats.wafBlocked'), summary.security.waf_blocked, 'text-rose-300'],
                        [t('stats.wafDetected'), summary.security.waf_detected, 'text-amber-200'],
                        [t('stats.rateLimited'), summary.security.rate_limited, 'text-amber-300'],
                        [
                          t('stats.perIpRejected'),
                          summary.security.per_ip_rejected,
                          'text-sky-200',
                        ],
                        [
                          t('stats.udpDropped'),
                          summary.security.udp_sessions_dropped ?? 0,
                          'text-amber-300',
                        ],
                        [
                          t('stats.upstreamErrors'),
                          summary.security.upstream_errors,
                          'text-rose-300',
                        ],
                      ] as const
                    ).map(([lbl, count, accent]) => (
                      <div
                        key={lbl}
                        className="flex items-center justify-between border-b border-white/[0.04] pb-1.5 last:border-b-0 last:pb-0"
                      >
                        <span className="text-[#8b93a7]">{lbl}</span>
                        <span className={`font-medium ${count > 0 ? accent : 'text-[#d8dce6]'}`}>
                          {count.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Layer 4 Stream Routes Table */}
                <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                  <div className="flex items-center gap-2 border-b border-white/[0.06] px-5 py-3.5">
                    <Network className="h-4 w-4 text-indigo-300" />
                    <h3 className="text-sm font-medium text-white">
                      {t('stats.streamsTableTitle')}
                    </h3>
                  </div>
                  {data.streams.length === 0 ? (
                    <div className="px-5 py-10 text-center text-xs text-[#6f7688]">
                      {t('stats.noStreamsYet')}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-white/[0.06] text-[11px] text-[#7e8599]">
                            <th className="px-5 py-3 font-medium">{t('stats.colListener')}</th>
                            <th className="px-4 py-3 font-medium">{t('stats.colSni')}</th>
                            <th className="px-4 py-3 font-medium">{t('stats.colMode')}</th>
                            <th className="px-4 py-3 text-center font-medium">
                              {t('stats.colNodesCount')}
                            </th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colConns')}
                            </th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colTraffic')}
                            </th>
                            <th className="px-5 py-3 text-right font-medium">
                              {t('stats.colDialErrors')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.05]">
                          {data.streams.map((st) => (
                            <tr key={`${st.listener}|${st.sni}|${st.mode}`}>
                              <td className="code-font px-5 py-3 font-medium text-white">
                                {st.listener}
                              </td>
                              <td className="code-font px-4 py-3 text-[#d8dce6]">{st.sni}</td>
                              <td className="px-4 py-3">
                                <span
                                  className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium ${
                                    st.mode === 'quic_passthrough'
                                      ? 'border-sky-400/25 bg-sky-500/10 text-sky-200'
                                      : st.mode === 'udp'
                                        ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                                        : 'border-indigo-400/25 bg-indigo-500/10 text-indigo-200'
                                  }`}
                                >
                                  {st.mode === 'quic_passthrough'
                                    ? 'QUIC SNI'
                                    : st.mode === 'udp'
                                      ? 'UDP'
                                      : st.mode === 'tls_passthrough'
                                        ? 'TLS SNI'
                                        : st.mode === 'tls_terminate'
                                          ? 'TLS Terminate'
                                          : st.mode === 'tcp'
                                            ? 'TCP'
                                            : st.mode}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-center text-[#98a0b4]">
                                {st.nodes_serving}
                              </td>
                              <td className="px-4 py-3 text-right">
                                <span className="font-medium text-white">{st.active_conns}</span>
                                <span className="text-[#697084]">
                                  {' '}
                                  / {formatCompactCount(st.total_conns)}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="font-medium text-white">
                                  {formatBytes(st.total_bytes)}
                                </div>
                                {((st.live_bps_in ?? 0) > 0 || (st.live_bps_out ?? 0) > 0) && (
                                  <div className="text-[11px] text-[#c8cdd8]">
                                    <span className="text-emerald-400">↓</span>
                                    {formatSpeed(st.live_bps_in ?? 0)} ·{' '}
                                    <span className="text-indigo-300">↑</span>
                                    {formatSpeed(st.live_bps_out ?? 0)}
                                  </div>
                                )}
                                <div className="text-[11px] text-[#7e8599]">
                                  ↓{formatBytes(st.bytes_in)} · ↑{formatBytes(st.bytes_out)}
                                </div>
                              </td>
                              <td
                                className={`px-5 py-3 text-right font-medium ${
                                  st.dial_errors > 0 ? 'text-rose-300' : 'text-[#6f7688]'
                                }`}
                              >
                                {st.dial_errors}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* L4 Upstream Backends Health & EWMA Latency Matrix */}
                <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21]">
                  <div className="flex items-center gap-2 border-b border-white/[0.06] px-5 py-3.5">
                    <Server className="h-4 w-4 text-emerald-300" />
                    <h3 className="text-sm font-medium text-white">
                      {t('stats.backendsTableTitle')}
                    </h3>
                  </div>
                  {data.l4_backends.length === 0 ? (
                    <div className="px-5 py-10 text-center text-xs text-[#6f7688]">
                      {t('stats.noBackendsYet')}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-white/[0.06] text-[11px] text-[#7e8599]">
                            <th className="px-5 py-3 font-medium">{t('stats.colNode')}</th>
                            <th className="px-4 py-3 font-medium">{t('stats.colListener')}</th>
                            <th className="px-4 py-3 font-medium">{t('stats.colUpstream')}</th>
                            <th className="px-4 py-3 font-medium">{t('stats.colHealth')}</th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colEwma')}
                            </th>
                            <th className="px-4 py-3 text-right font-medium">
                              {t('stats.colConns')}
                            </th>
                            <th className="px-5 py-3 text-right font-medium">
                              {t('stats.colDialErrors')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.05]">
                          {data.l4_backends.map((b, idx) => {
                            const flag = regionFlag(b.region);
                            return (
                              <tr key={`${b.node_id}-${b.listener}-${b.upstream}-${idx}`}>
                                <td className="px-5 py-3 font-medium text-white">
                                  {flag ? `${flag} ` : ''}
                                  {b.node_name}
                                </td>
                                <td className="code-font px-4 py-3 text-[#98a0b4]">
                                  {b.listener}
                                </td>
                                <td className="code-font px-4 py-3 font-medium text-[#e4e7ef]">
                                  {b.upstream}
                                </td>
                                <td className="px-4 py-3">
                                  {b.healthy ? (
                                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300">
                                      <CheckCircle2 className="h-3 w-3" />
                                      {t('stats.healthy')}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 rounded-md border border-rose-400/30 bg-rose-500/12 px-2 py-0.5 text-[10.5px] font-medium text-rose-300">
                                      <XCircle className="h-3 w-3" />
                                      {t('stats.unhealthy')}
                                    </span>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-right font-medium text-sky-200">
                                  {b.latency_ms.toFixed(2)} ms
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <span className="font-medium text-white">{b.active_conns}</span>
                                  <span className="text-[#697084]">
                                    {' '}
                                    / {formatCompactCount(b.total_conns)}
                                  </span>
                                </td>
                                <td
                                  className={`px-5 py-3 text-right font-medium ${
                                    b.dial_errors > 0 ? 'text-rose-300' : 'text-[#6f7688]'
                                  }`}
                                >
                                  {b.dial_errors}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )
      )}

      {/* ================================================================== */}
      {/* SITE DRILLDOWN DRAWER                                              */}
      {/* ================================================================== */}
      <Drawer
        open={Boolean(drillSiteName)}
        onClose={() => setDrillSiteName(null)}
        size="md"
        title={drillSiteName ?? ''}
        subtitle={t('stats.siteDrawerSub', { range: displayRangeLabel })}
        headerLeading={
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-500/12 text-indigo-300">
            {activeDrillSite?.tls ? (
              <Lock className="h-4 w-4 text-emerald-300" />
            ) : (
              <Globe className="h-4 w-4" />
            )}
          </span>
        }
        footer={
          <div className="flex w-full justify-end">
            <button
              type="button"
              onClick={() => setDrillSiteName(null)}
              className={btnGhostCls}
            >
              {t('common.close')}
            </button>
          </div>
        }
      >
        {activeDrillSite && (
          <div className="animate-page-enter space-y-4 text-xs tabular-nums">
            {/* Site Summary Strip */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-3.5">
                <div className="text-[11px] text-[#7e8599]">{t('stats.kpiRequests')}</div>
                <div className="mt-1 text-lg font-medium text-white">
                  {formatCompactCount(activeDrillSite.total_requests)}
                </div>
                <div className="text-[10.5px] text-emerald-300">
                  {activeDrillSite.live_rps.toFixed(1)} rps live
                </div>
              </div>
              <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-3.5">
                <div className="text-[11px] text-[#7e8599]">{t('stats.kpiBandwidth')}</div>
                <div className="mt-1 text-lg font-medium text-white">
                  {formatBytes(activeDrillSite.total_bytes)}
                </div>
                <div className="text-[10.5px] text-[#8b93a7]">
                  {activeDrillSite.traffic_share_pct}% share
                </div>
              </div>
              <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-3.5">
                <div className="text-[11px] text-[#7e8599]">Avg / p95</div>
                <div className="mt-1 text-lg font-medium text-white">
                  {activeDrillSite.avg_ms > 0
                    ? `${activeDrillSite.avg_ms.toFixed(1)} / ${activeDrillSite.p95_ms.toFixed(1)}ms`
                    : '—'}
                </div>
                <div className="text-[10.5px] text-[#8b93a7]">
                  p99 {activeDrillSite.p99_ms.toFixed(1)}ms
                </div>
              </div>
              <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-3.5">
                <div className="text-[11px] text-[#7e8599]">5xx / WAF / 429</div>
                <div className="mt-1 text-lg font-medium text-white">
                  {activeDrillSite.req_5xx} / {activeDrillSite.waf_blocked} /{' '}
                  {activeDrillSite.rate_limited}
                </div>
                <div className="text-[10.5px] text-[#8b93a7]">
                  {activeDrillSite.error_5xx_pct.toFixed(2)}% 5xx
                </div>
              </div>
            </div>

            {/* Site Time-Series Charts */}
            {drillLoading && !drillSeries ? (
              <div className="flex h-40 items-center justify-center text-xs text-[#7e8599]">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-300" />
                {t('common.loading')}
              </div>
            ) : (
              drillSeries && (
                <>
                  <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                    <div className="mb-2 font-medium text-[#eceef2]">
                      {t('stats.chartRpsTitle')}
                    </div>
                    <InteractiveTimeSeriesChart
                      points={drillSeries}
                      series={rpsChartSeries}
                      spanSecs={activeSpanSecs}
                      locale={locale}
                      formatValue={(v) => `${v.toFixed(2)} rps`}
                      height={165}
                    />
                  </div>

                  <div className="rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
                    <div className="mb-2 font-medium text-[#eceef2]">
                      {t('stats.chartBandwidthTitle')}
                    </div>
                    <InteractiveTimeSeriesChart
                      points={drillSeries}
                      series={bandwidthChartSeries}
                      spanSecs={activeSpanSecs}
                      locale={locale}
                      formatValue={formatSpeed}
                      height={165}
                    />
                  </div>
                </>
              )
            )}

            {/* Per-Node Traffic Split */}
            <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
              <div className="font-medium text-[#eceef2]">
                {t('stats.siteNodeSplitTitle')} ({activeDrillSite.node_splits.length})
              </div>
              <div className="space-y-2">
                {activeDrillSite.node_splits.map((sp) => {
                  const flag = regionFlag(sp.region);
                  return (
                    <div
                      key={sp.node_id}
                      className="rounded-xl border border-white/[0.05] bg-[#0e1118] p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-white">
                            {flag ? `${flag} ` : ''}
                            {sp.node_name}
                          </span>
                          <NodeGroupBadge
                            name={sp.group_name}
                            color={sp.group_color}
                            compact
                          />
                        </div>
                        <div className="flex items-center gap-3 text-[11px] text-[#98a0b4]">
                          <span>{formatCompactCount(sp.requests)} reqs</span>
                          <span>{sp.live_rps.toFixed(1)} rps</span>
                          <span>{formatBytes(sp.bytes_in + sp.bytes_out)}</span>
                          {sp.p95_ms > 0 && (
                            <span className="text-violet-300">p95 {sp.p95_ms.toFixed(1)}ms</span>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setNodeId(sp.node_id);
                              setDrillSiteName(null);
                            }}
                            className="text-indigo-300 hover:text-indigo-200"
                          >
                            {t('stats.filterByNode')}
                          </button>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <div className="flex-1">
                          <ProgressBar value={sp.share_pct} color="indigo" />
                        </div>
                        <span className="w-11 text-right text-[11px] text-[#8b93a7]">
                          {sp.share_pct}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
