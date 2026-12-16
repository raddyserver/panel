import { LogOut, RefreshCw, Search } from 'lucide-react';
import { IconBtn } from './ui';

export type NavRoute = 'home' | 'nodes' | 'nodes-metrics' | 'profiles' | 'files' | 'audit';

const NAV_ITEMS: Array<{ id: NavRoute; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'nodes', label: 'Nodes' },
  { id: 'nodes-metrics', label: 'Metrics' },
  { id: 'profiles', label: 'Config Profiles' },
  { id: 'files', label: 'Files' },
  { id: 'audit', label: 'Audit' },
];

export function TopNav({
  route,
  onSelect,
  nodesCount,
  onlineCount,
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
  return (
    <header className="sticky top-0 z-40 border-b border-[#20242d] bg-[#12151b]/95 backdrop-blur-sm">
      <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-4 px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onSelect('nodes')}
            className="text-sm font-semibold tracking-tight text-zinc-100 transition-colors hover:text-white"
          >
            raddy
          </button>
          <span className="font-mono text-[11px] text-zinc-500">v{version}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSearch}
            className="hidden items-center gap-2 rounded-lg border border-[#242832] bg-[#161920] px-2.5 py-1 text-xs text-zinc-500 transition-colors hover:border-[#323846] hover:text-zinc-300 sm:inline-flex"
          >
            <Search className="h-3 w-3" />
            <span>Quick jump</span>
            <kbd className="rounded border border-[#2a2f3a] bg-[#101217] px-1 font-mono text-[10px] text-zinc-500">
              ⌘K
            </kbd>
          </button>

          <span className="hidden text-xs text-zinc-500 md:inline">{username}</span>

          <IconBtn
            size="sm"
            title="Refresh data"
            onClick={onRefresh}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />}
          />
          <IconBtn
            size="sm"
            title="Sign out"
            onClick={onLogout}
            icon={<LogOut className="h-3.5 w-3.5" />}
          />
        </div>
      </div>

      {/* Flat, transparent navigation — zero hidden dropdowns, every screen 1 click away */}
      <nav className="mx-auto flex max-w-[1400px] items-center gap-1 overflow-x-auto px-4 sm:px-6">
        {NAV_ITEMS.map((item) => {
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`relative inline-flex shrink-0 items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors duration-150 ${
                active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <span>{item.label}</span>
              {item.id === 'nodes' && nodesCount > 0 && (
                <span className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  {onlineCount}/{nodesCount}
                </span>
              )}
              <span
                className={`absolute inset-x-2 bottom-0 h-[2px] rounded-full transition-all duration-150 ${
                  active ? 'bg-zinc-100 opacity-100' : 'bg-zinc-100 opacity-0'
                }`}
              />
            </button>
          );
        })}
      </nav>
    </header>
  );
}
