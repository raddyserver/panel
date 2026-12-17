import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowRight,
  FileCode2,
  FolderOpen,
  History,
  Home,
  Search,
  Server,
} from 'lucide-react';
import type { ManagedFileRow, NodeRow, TemplateRow } from '../api';
import type { NavRoute } from './TopNav';
import { StatusDot } from './ui';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  nodes,
  templates,
  files,
  onNavigate,
  onOpenNode,
  onOpenProfile,
  onOpenFile,
}: {
  open: boolean;
  onClose: () => void;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  onNavigate: (route: NavRoute) => void;
  onOpenNode: (nodeId: string) => void;
  onOpenProfile: (profileId: string) => void;
  onOpenFile: (fileId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);

  const items = useMemo<CommandItem[]>(() => {
    const pages: CommandItem[] = [
      {
        id: 'nav-home',
        group: 'Разделы',
        label: 'Обзор',
        sub: 'Сводка кластера',
        icon: <Home className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('home'),
      },
      {
        id: 'nav-nodes',
        group: 'Разделы',
        label: 'Ноды',
        sub: `${nodes.length} серверов`,
        icon: <Server className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('nodes'),
      },
      {
        id: 'nav-metrics',
        group: 'Разделы',
        label: 'Телеметрия',
        sub: 'Пул, щит и L4',
        icon: <Activity className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('nodes-metrics'),
      },
      {
        id: 'nav-profiles',
        group: 'Разделы',
        label: 'Профили',
        sub: `${templates.length} профилей`,
        icon: <FileCode2 className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('profiles'),
      },
      {
        id: 'nav-files',
        group: 'Разделы',
        label: 'Файлы',
        sub: `${files.length} файлов`,
        icon: <FolderOpen className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('files'),
      },
      {
        id: 'nav-audit',
        group: 'Разделы',
        label: 'Аудит',
        sub: 'Журнал событий',
        icon: <History className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('audit'),
      },
    ];

    const nodeItems: CommandItem[] = nodes.map((n) => ({
      id: `node-${n.id}`,
      group: 'Ноды',
      label: n.name,
      sub: `${n.host}:${n.agent_port}${n.region ? ` · ${n.region}` : ''}`,
      icon: <StatusDot status={n.status} />,
      run: () => onOpenNode(n.id),
    }));

    const profileItems: CommandItem[] = templates.map((t) => ({
      id: `profile-${t.id}`,
      group: 'Профили',
      label: t.name,
      sub: t.format === 'json' ? 'raddy.json' : 'Raddyfile',
      icon: <FileCode2 className="h-3.5 w-3.5 text-[#7e8599]" />,
      run: () => onOpenProfile(t.id),
    }));

    const fileItems: CommandItem[] = files.map((f) => ({
      id: `file-${f.id}`,
      group: 'Файлы',
      label: f.name,
      sub: `managed/${f.rel_path}`,
      icon: <FolderOpen className="h-3.5 w-3.5 text-[#7e8599]" />,
      run: () => onOpenFile(f.id),
    }));

    const all = [...nodeItems, ...profileItems, ...fileItems, ...pages];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.sub?.toLowerCase().includes(q) ?? false) ||
        item.group.toLowerCase().includes(q),
    );
  }, [nodes, templates, files, query, onNavigate, onOpenNode, onOpenProfile, onOpenFile]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelected(0);
    }
  }, [open]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelected((s) => (items.length ? (s + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelected((s) => (items.length ? (s - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[selected]) {
        e.preventDefault();
        items[selected].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, selected, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-[#090b10]/70 px-4 pt-[14vh] backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-toast-enter w-full max-w-lg overflow-hidden rounded-2xl border border-white/[0.09] bg-[#171a21] shadow-2xl shadow-black/80">
        <div className="flex items-center gap-2.5 border-b border-white/[0.06] px-4 py-3.5">
          <Search className="h-4 w-4 text-[#7e8599]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Перейти к ноде, профилю, файлу или разделу..."
            autoFocus
            className="w-full bg-transparent text-xs text-white placeholder:text-[#6f7688] focus:outline-none"
          />
          <kbd className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-[#7e8599]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#6f7688]">Ничего не найдено</div>
          ) : (
            items.map((item, idx) => {
              const active = idx === selected;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelected(idx)}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                    active ? 'bg-indigo-500/15 text-white' : 'text-[#c8cdd8] hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex w-4 shrink-0 items-center justify-center">
                      {item.icon}
                    </span>
                    <span className="truncate font-medium">{item.label}</span>
                    {item.sub && (
                      <span className="truncate text-[11px] text-[#7e8599]">{item.sub}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[10px] text-[#697084]">{item.group}</span>
                    {active && <ArrowRight className="h-3 w-3 text-indigo-300" />}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
