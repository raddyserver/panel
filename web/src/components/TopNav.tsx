import { useState } from 'react';
import { ChevronDown, LogOut, RefreshCw } from 'lucide-react';
import { IconBtn } from './ui';

export type NavRoute =
  | 'home'
  | 'nodes'
  | 'nodes-metrics'
  | 'profiles'
  | 'files'
  | 'audit';

export function TopNav({
  route,
  onSelect,
  version,
  username,
  refreshing,
  onRefresh,
  onLogout,
}: {
  route: NavRoute;
  onSelect: (route: NavRoute) => void;
  version: string;
  username: string;
  refreshing: boolean;
  onRefresh: () => void;
  onLogout: () => void;
}) {
  const [nodesMenuOpen, setNodesMenuOpen] = useState(false);
  const isNodes = route === 'nodes' || route === 'nodes-metrics';

  return (
    <header className="sticky top-0 z-40 border-b border-[#20242d] bg-[#12151b]">
      <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onSelect('nodes')}
            className="text-sm font-semibold tracking-tight text-zinc-100"
          >
            raddy
          </button>
          <span className="font-mono text-[11px] text-zinc-500">v{version}</span>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden text-xs text-zinc-500 sm:inline">{username}</span>
          <IconBtn
            size="sm"
            title="Refresh"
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

      <div className="mx-auto flex max-w-[1400px] items-center gap-1 px-4 sm:px-6">
        <TabBtn
          active={route === 'home'}
          label="Home"
          onClick={() => {
            setNodesMenuOpen(false);
            onSelect('home');
          }}
        />

        <div className="relative">
          <TabBtn
            active={isNodes}
            label="Nodes"
            dropdown
            onClick={() => setNodesMenuOpen((v) => !v)}
          />
          {nodesMenuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setNodesMenuOpen(false)} />
              <div className="absolute left-0 top-full z-40 mt-1 w-40 overflow-hidden rounded-lg border border-[#262b36] bg-[#161920] p-1 shadow-xl shadow-black/60">
                <button
                  type="button"
                  onClick={() => {
                    setNodesMenuOpen(false);
                    onSelect('nodes');
                  }}
                  className={`block w-full rounded-md px-2.5 py-1.5 text-left text-xs ${
                    route === 'nodes'
                      ? 'bg-[#232732] font-medium text-zinc-100'
                      : 'text-zinc-400 hover:bg-[#1e222b] hover:text-zinc-200'
                  }`}
                >
                  Management
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNodesMenuOpen(false);
                    onSelect('nodes-metrics');
                  }}
                  className={`block w-full rounded-md px-2.5 py-1.5 text-left text-xs ${
                    route === 'nodes-metrics'
                      ? 'bg-[#232732] font-medium text-zinc-100'
                      : 'text-zinc-400 hover:bg-[#1e222b] hover:text-zinc-200'
                  }`}
                >
                  Metrics
                </button>
              </div>
            </>
          )}
        </div>

        <TabBtn
          active={route === 'profiles'}
          label="Config Profiles"
          onClick={() => {
            setNodesMenuOpen(false);
            onSelect('profiles');
          }}
        />
        <TabBtn
          active={route === 'files'}
          label="Files"
          onClick={() => {
            setNodesMenuOpen(false);
            onSelect('files');
          }}
        />
        <TabBtn
          active={route === 'audit'}
          label="Audit Log"
          onClick={() => {
            setNodesMenuOpen(false);
            onSelect('audit');
          }}
        />
      </div>
    </header>
  );
}

function TabBtn({
  active,
  label,
  dropdown,
  onClick,
}: {
  active: boolean;
  label: string;
  dropdown?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative inline-flex items-center gap-1 px-3 py-2 text-xs font-medium transition ${
        active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
      }`}
    >
      <span>{label}</span>
      {dropdown && <ChevronDown className="h-3 w-3 opacity-60" />}
      {active && <span className="absolute inset-x-2 bottom-0 h-[2px] bg-zinc-100" />}
    </button>
  );
}
