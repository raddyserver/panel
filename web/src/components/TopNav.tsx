import { useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  FileCode2,
  FolderKey,
  History,
  LogOut,
  RefreshCw,
  Server,
  Sparkles,
  Star,
  Wrench,
  Zap,
} from 'lucide-react';
import { IconSquareBtn } from './ui';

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
  const [openMenu, setOpenMenu] = useState<'nodes' | 'tools' | null>(null);

  const isNodesActive = route === 'nodes' || route === 'nodes-metrics';
  const isToolsActive = route === 'audit';

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#14171d]/95 backdrop-blur-md">
      {/* Row 1: Brand + Utility Pills (exactly like Remnawave top bar) */}
      <div className="mx-auto flex h-13 max-w-[1440px] items-center justify-between px-4 sm:px-6">
        <button
          type="button"
          onClick={() => onSelect('nodes')}
          className="flex items-center gap-2.5 text-left"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-teal-400 to-sky-500 text-zinc-950 shadow-sm shadow-teal-500/20">
            <Zap className="h-4 w-4 stroke-[2.5]" />
          </div>
          <span className="text-[15px] font-bold tracking-tight text-zinc-100">RADDY</span>
        </button>

        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1b1f27] px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 sm:inline-flex">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-400" />
            v{version}
          </div>
          <div className="hidden items-center rounded-lg border border-white/[0.08] bg-[#1b1f27] px-2.5 py-1.5 text-[11px] text-zinc-400 md:inline-flex">
            {username}
          </div>
          <IconSquareBtn
            size="sm"
            tone="gray"
            title="Refresh"
            onClick={onRefresh}
            icon={<RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />}
          />
          <IconSquareBtn
            size="sm"
            tone="gray"
            title="Sign out"
            onClick={onLogout}
            icon={<LogOut className="h-3.5 w-3.5" />}
          />
        </div>
      </div>

      {/* Row 2: Horizontal Primary Navigation Tabs with teal active underline */}
      <div className="mx-auto flex max-w-[1440px] items-center gap-1 px-4 sm:px-6">
        <NavItem
          active={route === 'home'}
          icon={<Star className="h-3.5 w-3.5" />}
          label="Home"
          onClick={() => {
            setOpenMenu(null);
            onSelect('home');
          }}
        />

        {/* Nodes dropdown */}
        <div className="relative">
          <NavItem
            active={isNodesActive}
            icon={<Server className="h-3.5 w-3.5" />}
            label="Nodes"
            hasDropdown
            onClick={() => setOpenMenu((m) => (m === 'nodes' ? null : 'nodes'))}
          />
          {openMenu === 'nodes' && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setOpenMenu(null)} />
              <div className="absolute left-0 top-full z-40 mt-1 w-48 overflow-hidden rounded-xl border border-white/[0.09] bg-[#181c23] p-1 shadow-xl shadow-black/70">
                <DropdownItem
                  active={route === 'nodes'}
                  icon={<Server className="h-3.5 w-3.5" />}
                  label="Management"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelect('nodes');
                  }}
                />
                <DropdownItem
                  active={route === 'nodes-metrics'}
                  icon={<BarChart3 className="h-3.5 w-3.5" />}
                  label="Metrics"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelect('nodes-metrics');
                  }}
                />
              </div>
            </>
          )}
        </div>

        <NavItem
          active={route === 'profiles'}
          icon={<Sparkles className="h-3.5 w-3.5" />}
          label="Config Profiles"
          onClick={() => {
            setOpenMenu(null);
            onSelect('profiles');
          }}
        />

        <NavItem
          active={route === 'files'}
          icon={<FolderKey className="h-3.5 w-3.5" />}
          label="Files"
          onClick={() => {
            setOpenMenu(null);
            onSelect('files');
          }}
        />

        {/* Tools dropdown */}
        <div className="relative">
          <NavItem
            active={isToolsActive}
            icon={<Wrench className="h-3.5 w-3.5" />}
            label="Tools"
            hasDropdown
            onClick={() => setOpenMenu((m) => (m === 'tools' ? null : 'tools'))}
          />
          {openMenu === 'tools' && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setOpenMenu(null)} />
              <div className="absolute left-0 top-full z-40 mt-1 w-48 overflow-hidden rounded-xl border border-white/[0.09] bg-[#181c23] p-1 shadow-xl shadow-black/70">
                <DropdownItem
                  active={route === 'audit'}
                  icon={<History className="h-3.5 w-3.5" />}
                  label="Audit Log"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelect('audit');
                  }}
                />
                <DropdownItem
                  active={false}
                  icon={<FileCode2 className="h-3.5 w-3.5" />}
                  label="Config Profiles"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelect('profiles');
                  }}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function NavItem({
  active,
  icon,
  label,
  hasDropdown,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  hasDropdown?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative inline-flex items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium transition ${
        active ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
      }`}
    >
      <span className={active ? 'text-teal-400' : 'text-zinc-500'}>{icon}</span>
      <span>{label}</span>
      {hasDropdown && <ChevronDown className="h-3 w-3 opacity-60" />}
      {active && (
        <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-teal-400" />
      )}
    </button>
  );
}

function DropdownItem({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
        active
          ? 'bg-teal-500/12 text-teal-300'
          : 'text-zinc-300 hover:bg-white/[0.05] hover:text-zinc-100'
      }`}
    >
      <span className={active ? 'text-teal-400' : 'text-zinc-500'}>{icon}</span>
      {label}
    </button>
  );
}
