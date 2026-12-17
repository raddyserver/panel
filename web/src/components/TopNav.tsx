import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileCode2, FolderOpen, Home, LogOut, RefreshCw, Search, Server } from 'lucide-react';
import { IconBtn } from './ui';

export type NavRoute = 'home' | 'nodes' | 'profiles' | 'files';

const NAV_ITEMS: Array<{ id: NavRoute; label: string; icon: React.ReactNode }> = [
  { id: 'home', label: 'Обзор', icon: <Home className="h-3.5 w-3.5" /> },
  { id: 'nodes', label: 'Ноды', icon: <Server className="h-3.5 w-3.5" /> },
  { id: 'profiles', label: 'Профили', icon: <FileCode2 className="h-3.5 w-3.5" /> },
  { id: 'files', label: 'Файлы', icon: <FolderOpen className="h-3.5 w-3.5" /> },
];

export function TopNav({
  route,
  onSelect,
  version,
  username,
  refreshing,
  onRefresh,
  onOpenSearch,
  onLogout,
}: {
  route: NavRoute;
  onSelect: (route: NavRoute) => void;
  version: string;
  username: string;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenSearch: () => void;
  onLogout: () => void;
}) {
  const navRef = useRef<HTMLElement | null>(null);
  const btnRefs = useRef<Partial<Record<NavRoute, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });
  const [animate, setAnimate] = useState(false);

  const measure = useCallback(() => {
    const el = btnRefs.current[route];
    if (!el) return;
    setPill((prev) => {
      if (prev.ready && prev.left === el.offsetLeft && prev.width === el.offsetWidth) {
        return prev;
      }
      return { left: el.offsetLeft, width: el.offsetWidth, ready: true };
    });
  }, [route]);

  useLayoutEffect(() => {
    measure();
    // Enable smooth glide after initial measurement is committed
    if (!animate) {
      const raf = requestAnimationFrame(() => setAnimate(true));
      return () => cancelAnimationFrame(raf);
    }
  }, [measure, animate]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(nav);
    window.addEventListener('resize', measure);
    document.fonts?.ready.then(() => measure());
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  return (
    <header className="relative z-40 mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 pt-5 pb-2 sm:px-8">
      {/* Brand (04 · Mist Glass) */}
      <button
        type="button"
        onClick={() => onSelect('nodes')}
        className="flex items-center gap-2.5 text-left transition-opacity hover:opacity-90"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-xl border border-indigo-400/30 bg-indigo-500/20 text-xs font-semibold text-indigo-300">
          R
        </span>
        <span className="text-sm font-medium tracking-tight text-white">raddy</span>
      </button>

      {/* Floating Capsule Nav with Sliding Oval Pill */}
      <nav
        ref={navRef}
        className="relative flex items-center gap-0.5 rounded-full border border-white/[0.06] bg-[#181b22] p-1 shadow-sm"
      >
        {pill.ready && (
          <span
            aria-hidden="true"
            style={{
              width: `${pill.width}px`,
              transform: `translate3d(${pill.left}px, 0, 0)`,
              transition: animate
                ? 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1), width 300ms cubic-bezier(0.22, 1, 0.36, 1)'
                : 'none',
            }}
            className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-white/[0.11] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] will-change-transform"
          />
        )}

        {NAV_ITEMS.map((item) => {
          const active = route === item.id;
          return (
            <button
              key={item.id}
              ref={(el) => {
                btnRefs.current[item.id] = el;
              }}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`relative z-10 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-200 ${
                active ? 'text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
              }`}
            >
              <span
                className={`transition-colors duration-200 ${
                  active ? 'text-indigo-300' : 'opacity-70'
                }`}
              >
                {item.icon}
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right utilities */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenSearch}
          title="Быстрый переход (⌘K)"
          className="hidden items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5 text-xs text-[#838a9c] transition-colors hover:border-white/[0.12] hover:text-white sm:inline-flex"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="text-[11px] text-[#6f7688]">⌘K</span>
        </button>

        <IconBtn
          size="sm"
          title="Обновить данные"
          onClick={onRefresh}
          icon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />}
        />

        <span className="hidden text-xs text-[#6f7688] tabular-nums lg:inline">v{version}</span>

        <button
          type="button"
          onClick={onLogout}
          title={`Выйти (${username})`}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 text-xs text-[#98a0b4] transition-colors hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-white"
        >
          <span className="hidden max-w-[80px] truncate md:inline">{username}</span>
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
