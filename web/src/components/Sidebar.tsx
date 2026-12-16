import {
  BarChart3,
  FileCode2,
  FolderKey,
  History,
  Home,
  LogOut,
  Server,
  Zap,
} from 'lucide-react';

export type NavRoute =
  | 'home'
  | 'nodes'
  | 'nodes-metrics'
  | 'profiles'
  | 'files'
  | 'audit';

interface SidebarProps {
  route: NavRoute;
  onSelect: (route: NavRoute) => void;
  nodesCount: number;
  onlineCount: number;
  profilesCount: number;
  username: string;
  version: string;
  onLogout: () => void;
}

export function Sidebar({
  route,
  onSelect,
  nodesCount,
  onlineCount,
  profilesCount,
  username,
  version,
  onLogout,
}: SidebarProps) {
  const sections: Array<{
    title: string;
    items: Array<{
      id: NavRoute;
      label: string;
      icon: typeof Home;
      badge?: string;
    }>;
  }> = [
    {
      title: 'Home',
      items: [{ id: 'home', label: 'Home', icon: Home }],
    },
    {
      title: 'Nodes',
      items: [
        {
          id: 'nodes',
          label: 'Management',
          icon: Server,
          badge: nodesCount > 0 ? `${onlineCount}/${nodesCount}` : undefined,
        },
        {
          id: 'nodes-metrics',
          label: 'Metrics',
          icon: BarChart3,
        },
      ],
    },
    {
      title: 'Configuration',
      items: [
        {
          id: 'profiles',
          label: 'Config Profiles',
          icon: FileCode2,
          badge: profilesCount > 0 ? String(profilesCount) : undefined,
        },
        {
          id: 'files',
          label: 'Managed Files',
          icon: FolderKey,
        },
      ],
    },
    {
      title: 'Tools',
      items: [{ id: 'audit', label: 'Audit Log', icon: History }],
    },
  ];

  return (
    <aside className="flex w-[240px] shrink-0 flex-col border-r border-white/[0.06] bg-[#0f141e]">
      <div className="flex h-14 items-center gap-2.5 border-b border-white/[0.06] px-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-blue-600 text-slate-950 shadow-md shadow-sky-500/20">
          <Zap className="h-4 w-4 stroke-[2.5]" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-semibold tracking-tight text-slate-100">Raddy</span>
            <span className="rounded bg-sky-500/15 px-1.5 py-0.2 text-[10px] font-medium text-sky-300">
              v{version}
            </span>
          </div>
          <div className="text-[11px] text-slate-500">Control Plane</div>
        </div>
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
        {sections.map((section) => (
          <div key={section.title}>
            <div className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {section.title}
            </div>
            <div className="space-y-0.5">
              {section.items.map(({ id, label, icon: Icon, badge }) => {
                const active = route === id;
                return (
                  <button
                    key={id}
                    onClick={() => onSelect(id)}
                    className={`group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition ${
                      active
                        ? 'bg-sky-500/12 text-sky-300 ring-1 ring-inset ring-sky-500/20'
                        : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-100'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 transition ${
                        active ? 'text-sky-400' : 'text-slate-500 group-hover:text-slate-300'
                      }`}
                    />
                    <span className="truncate">{label}</span>
                    {badge && (
                      <span
                        className={`ml-auto rounded-md px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                          active
                            ? 'bg-sky-500/20 text-sky-200'
                            : 'bg-white/[0.05] text-slate-400'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/[0.06] p-3">
        <div className="flex items-center justify-between rounded-xl bg-white/[0.02] px-3 py-2 ring-1 ring-inset ring-white/[0.05]">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-500/15 text-xs font-semibold uppercase text-sky-300">
              {username.slice(0, 1)}
            </div>
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-slate-200">{username}</div>
              <div className="text-[10px] text-slate-500">Administrator</div>
            </div>
          </div>
          <button
            onClick={onLogout}
            title="Sign out"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/[0.06] hover:text-rose-300"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );
}
