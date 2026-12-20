import {
  FileCode2,
  FolderOpen,
  Home,
  KeyRound,
  LogOut,
  Search,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { useI18n, type TranslationKey } from '../i18n';
import { RaddyLogo } from './RaddyLogo';
import { IconBtn, useLiquidPill } from './ui';

export type NavRoute = 'home' | 'nodes' | 'profiles' | 'files' | 'certs';

const NAV_ITEMS: Array<{ id: NavRoute; labelKey: TranslationKey; icon: React.ReactNode }> = [
  { id: 'home', labelKey: 'nav.home', icon: <Home className="h-3.5 w-3.5" /> },
  { id: 'nodes', labelKey: 'nav.nodes', icon: <Server className="h-3.5 w-3.5" /> },
  { id: 'profiles', labelKey: 'nav.profiles', icon: <FileCode2 className="h-3.5 w-3.5" /> },
  { id: 'files', labelKey: 'nav.files', icon: <FolderOpen className="h-3.5 w-3.5" /> },
  { id: 'certs', labelKey: 'nav.certs', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
];

export function TopNav({
  route,
  onSelect,
  version,
  username,
  onOpenSearch,
  onOpenApiMcp,
  onLogout,
}: {
  route: NavRoute;
  onSelect: (route: NavRoute) => void;
  version: string;
  username: string;
  onOpenSearch: () => void;
  onOpenApiMcp: () => void;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<NavRoute>(route);

  return (
    <header className="relative z-40 mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 pt-5 pb-2 sm:px-8">
      {/* Brand (04 · Mist Glass) */}
      <button
        type="button"
        onClick={() => onSelect('home')}
        className="flex items-center gap-2.5 text-left transition-opacity hover:opacity-90"
      >
        <RaddyLogo className="h-6 w-auto shrink-0" />
        <span className="text-sm font-medium tracking-tight text-white">raddy</span>
      </button>

      {/* Floating Capsule Nav with A2 Liquid Stretch Pill */}
      <nav aria-label={t('nav.aria')} className="order-3 w-full max-w-full overflow-x-auto md:order-none md:w-auto">
        <div
          ref={containerRef}
          className="relative inline-flex min-w-max items-center gap-0.5 rounded-full border border-white/[0.06] bg-[#181b22] p-1 shadow-sm"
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
          onClick={onOpenApiMcp}
          title={t('nav.apiMcp')}
          aria-label={t('nav.apiMcp')}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 text-xs text-[#98a0b4] transition-colors hover:border-indigo-400/35 hover:bg-indigo-500/10 hover:text-white"
        >
          <KeyRound className="h-3.5 w-3.5 text-indigo-300" />
          <span className="hidden sm:inline">{t('nav.apiMcp')}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSearch}
          title={t('nav.quickJump')}
          aria-label={t('nav.quickJump')}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2.5 text-xs text-[#838a9c] transition-colors hover:border-white/[0.12] hover:bg-white/[0.07] hover:text-white"
        >
          <Search className="h-3.5 w-3.5" />
          <span className="hidden text-[11px] leading-none text-[#6f7688] sm:inline">⌘K</span>
        </button>

        <span className="hidden text-xs text-[#6f7688] tabular-nums lg:inline">v{version}</span>

        <IconBtn
          size="sm"
          title={t('nav.logout', { username })}
          onClick={onLogout}
          icon={<LogOut className="h-3.5 w-3.5" />}
        />
      </div>
    </header>
  );
}
