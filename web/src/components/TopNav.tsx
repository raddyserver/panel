import { FileCode2, FolderOpen, Home, LogOut, RefreshCw, Search, Server } from 'lucide-react';
import { useI18n, type TranslationKey } from '../i18n';
import { LangSwitcher, useLiquidPill } from './ui';

export type NavRoute = 'home' | 'nodes' | 'profiles' | 'files';

const NAV_ITEMS: Array<{ id: NavRoute; labelKey: TranslationKey; icon: React.ReactNode }> = [
  { id: 'home', labelKey: 'nav.home', icon: <Home className="h-3.5 w-3.5" /> },
  { id: 'nodes', labelKey: 'nav.nodes', icon: <Server className="h-3.5 w-3.5" /> },
  { id: 'profiles', labelKey: 'nav.profiles', icon: <FileCode2 className="h-3.5 w-3.5" /> },
  { id: 'files', labelKey: 'nav.files', icon: <FolderOpen className="h-3.5 w-3.5" /> },
];

export function TopNav({
  route,
  onSelect,
  version,
  username,
  refreshing,
  liveTick,
  onRefresh,
  onOpenSearch,
  onLogout,
}: {
  route: NavRoute;
  onSelect: (route: NavRoute) => void;
  version: string;
  username: string;
  refreshing: boolean;
  liveTick: number;
  onRefresh: () => void;
  onOpenSearch: () => void;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<NavRoute>(route);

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

      {/* Floating Capsule Nav with A2 Liquid Stretch Pill */}
      <nav aria-label={t('nav.aria')}>
        <div
          ref={containerRef}
          className="relative flex items-center gap-0.5 rounded-full border border-white/[0.06] bg-[#181b22] p-1 shadow-sm"
        >
          <span
            ref={pillRef}
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-white/[0.11] opacity-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] will-change-transform"
          />

          {NAV_ITEMS.map((item) => {
            const active = route === item.id;
            return (
              <button
                key={item.id}
                ref={registerItem(item.id)}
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
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Right utilities */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenSearch}
          title={t('nav.quickJump')}
          className="hidden items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5 text-xs text-[#838a9c] transition-colors hover:border-white/[0.12] hover:text-white sm:inline-flex"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="text-[11px] text-[#6f7688]">⌘K</span>
        </button>

        <button
          type="button"
          onClick={onRefresh}
          title={`${t('nav.refresh')} · Live 2s`}
          className="group relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/[0.06] bg-white/[0.03] text-[#8b93a7] transition-all duration-150 hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-white"
        >
          <svg
            viewBox="0 0 24 24"
            className="pointer-events-none absolute inset-0.5 h-7 w-7 -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r="10.5"
              fill="none"
              stroke="rgba(255,255,255,0.05)"
              strokeWidth="1.25"
            />
            {liveTick > 0 && (
              <circle
                key={liveTick}
                cx="12"
                cy="12"
                r="10.5"
                fill="none"
                stroke="rgba(129,140,248,0.65)"
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeDasharray="65.973"
                className="animate-live-ring"
              />
            )}
          </svg>
          <RefreshCw
            className={`relative h-3.5 w-3.5 transition-transform duration-300 ${
              refreshing ? 'animate-spin text-indigo-300' : 'group-hover:rotate-45'
            }`}
          />
          <span className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-2 w-2 items-center justify-center">
            {liveTick > 0 && (
              <span
                key={liveTick}
                className="animate-live-ripple absolute inset-0 rounded-full bg-emerald-400/75"
              />
            )}
            <span className="relative h-1.5 w-1.5 rounded-full bg-emerald-400 ring-2 ring-[#111318]" />
          </span>
        </button>

        <LangSwitcher />

        <span className="hidden text-xs text-[#6f7688] tabular-nums lg:inline">v{version}</span>

        <button
          type="button"
          onClick={onLogout}
          title={t('nav.logout', { username })}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 text-xs text-[#98a0b4] transition-colors hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-white"
        >
          <span className="hidden max-w-[80px] truncate md:inline">{username}</span>
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
}
