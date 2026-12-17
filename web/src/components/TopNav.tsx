import { useEffect, useState } from 'react';
import {
  Activity,
  ChevronDown,
  FileCode2,
  FolderOpen,
  History,
  Home,
  LogOut,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import { IconBtn } from './ui';

export type NavRoute = 'home' | 'nodes' | 'nodes-metrics' | 'profiles' | 'files' | 'audit';

const PRIMARY_ITEMS: Array<{ id: NavRoute; label: string; icon: React.ReactNode }> = [
  { id: 'home', label: 'Обзор', icon: <Home className="h-3.5 w-3.5" /> },
  { id: 'nodes', label: 'Ноды', icon: <Server className="h-3.5 w-3.5" /> },
  { id: 'profiles', label: 'Профили', icon: <FileCode2 className="h-3.5 w-3.5" /> },
  { id: 'nodes-metrics', label: 'Телеметрия', icon: <Activity className="h-3.5 w-3.5" /> },
];

const EXTRA_ITEMS: Array<{
  id: NavRoute;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'files',
    label: 'Файлы',
    desc: 'Списки IP, сертификаты, правила',
    icon: <FolderOpen className="h-3.5 w-3.5" />,
  },
  {
    id: 'audit',
    label: 'Аудит',
    desc: 'История деплоев и изменений',
    icon: <History className="h-3.5 w-3.5" />,
  },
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
  nodesCount: number;
  onlineCount: number;
  version: string;
  username: string;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenSearch: () => void;
  onLogout: () => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const activeExtra = EXTRA_ITEMS.find((i) => i.id === route);

  useEffect(() => {
    if (!moreOpen) return;
    const close = () => setMoreOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [moreOpen]);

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

      {/* Floating Capsule Nav + Rightmost Hover/Click "Ещё" */}
      <nav className="flex items-center gap-0.5 rounded-full border border-white/[0.06] bg-[#181b22] p-1 shadow-sm">
        {PRIMARY_ITEMS.map((item) => {
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setMoreOpen(false);
                onSelect(item.id);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all duration-150 ${
                active ? 'bg-white/[0.1] text-white' : 'text-[#838a9c] hover:text-[#d8dce6]'
              }`}
            >
              <span className={active ? 'text-indigo-300' : 'opacity-70'}>{item.icon}</span>
              <span>{item.label}</span>
            </button>
          );
        })}

        {/* Rightmost extensible menu inside the capsule */}
        <div
          className={`mist-more-wrap relative ${moreOpen ? 'is-open' : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all duration-150 ${
              activeExtra || moreOpen
                ? 'bg-white/[0.1] text-white'
                : 'text-[#838a9c] hover:text-[#d8dce6]'
            }`}
          >
            {activeExtra && <span className="text-indigo-300">{activeExtra.icon}</span>}
            <span>{activeExtra ? activeExtra.label : 'Ещё'}</span>
            <ChevronDown className="h-3 w-3 opacity-70" />
          </button>

          {/* Hover bridge padding so cursor never drops menu */}
          <div className="mist-more-menu absolute right-0 top-full z-50 w-56 pt-2">
            <div className="rounded-2xl border border-white/[0.09] bg-[#181c25]/95 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl">
              {EXTRA_ITEMS.map((sub) => {
                const subActive = route === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onSelect(sub.id);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors ${
                      subActive
                        ? 'bg-indigo-500/15 text-indigo-200'
                        : 'text-[#c8cdd8] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className={subActive ? 'text-indigo-300' : 'text-[#7e8599]'}>
                      {sub.icon}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium leading-tight">{sub.label}</div>
                      <div className="truncate text-[10.5px] text-[#6f7688]">{sub.desc}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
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
