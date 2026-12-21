import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  BarChart3,
  FileCode2,
  FolderOpen,
  Globe,
  Home,
  KeyRound,
  Layers,
  Lock,
  Search,
  Server,
  ShieldCheck,
} from 'lucide-react';
import type {
  CertificateRow,
  GlobalVarRow,
  ManagedFileRow,
  NodeGroupRow,
  NodeRow,
  TemplateRow,
} from '../api';
import { SECRET_VAR_MASK, getGroupColorStyle } from '../cascade';
import { useI18n } from '../i18n';
import type { NavRoute } from './TopNav';
import { StatusDot, regionFlag, useBodyScrollLock, useEscapeLayer } from './ui';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  sub?: string;
  keywords?: string[];
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  nodes,
  nodeGroups,
  globalVars,
  templates,
  files,
  certificates,
  onNavigate,
  onOpenNode,
  onOpenProfile,
  onOpenFile,
  onOpenCert,
  onOpenGlobalVars,
  onOpenNodeGroups,
  onOpenApiMcp,
}: {
  open: boolean;
  onClose: () => void;
  nodes: NodeRow[];
  nodeGroups: NodeGroupRow[];
  globalVars: GlobalVarRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  certificates: CertificateRow[];
  onNavigate: (route: NavRoute) => void;
  onOpenNode: (nodeId: string) => void;
  onOpenProfile: (profileId: string) => void;
  onOpenFile: (fileId: string) => void;
  onOpenCert: (certId: string) => void;
  onOpenGlobalVars: (varKey?: string) => void;
  onOpenNodeGroups: (groupId?: string) => void;
  onOpenApiMcp: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useBodyScrollLock(open);
  useEscapeLayer(open, onClose);

  const items = useMemo<CommandItem[]>(() => {
    const groupById = new Map(nodeGroups.map((g) => [g.id, g]));

    const pages: CommandItem[] = [
      {
        id: 'nav-home',
        group: t('palette.groupPages'),
        label: t('nav.home'),
        sub: t('palette.homeSub'),
        keywords: ['overview', 'dashboard', 'home', 'обзор', 'главная', 'дашборд'],
        icon: <Home className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('home'),
      },
      {
        id: 'nav-nodes',
        group: t('palette.groupPages'),
        label: t('nav.nodes'),
        sub: t('palette.nodesSub', { count: nodes.length }),
        keywords: ['nodes', 'servers', 'fleet', 'ноды', 'серверы'],
        icon: <Server className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('nodes'),
      },
      {
        id: 'nav-stats',
        group: t('palette.groupPages'),
        label: t('nav.stats'),
        sub: t('palette.statsSub'),
        keywords: [
          'statistics',
          'stats',
          'analytics',
          'metrics',
          'rps',
          'traffic',
          'статистика',
          'аналитика',
          'метрики',
          'трафик',
        ],
        icon: <BarChart3 className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('stats'),
      },
      {
        id: 'nav-profiles',
        group: t('palette.groupPages'),
        label: t('nav.profiles'),
        sub: t('palette.profilesSub', { count: templates.length }),
        keywords: ['profiles', 'templates', 'raddyfile', 'configs', 'профили', 'шаблоны', 'конфиги'],
        icon: <FileCode2 className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('profiles'),
      },
      {
        id: 'nav-files',
        group: t('palette.groupPages'),
        label: t('nav.files'),
        sub: t('palette.filesSub', { count: files.length }),
        keywords: ['files', 'managed files', 'snippets', 'файлы'],
        icon: <FolderOpen className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('files'),
      },
      {
        id: 'nav-certs',
        group: t('palette.groupPages'),
        label: t('nav.certs'),
        sub: t('palette.certsSub', { count: certificates.length }),
        keywords: ['certificates', 'certs', 'tls', 'ssl', 'acme', 'сертификаты'],
        icon: <ShieldCheck className="h-3.5 w-3.5 text-[#7e8599]" />,
        run: () => onNavigate('certs'),
      },
      {
        id: 'action-global-vars',
        group: t('palette.groupPages'),
        label: t('nav.globalVars'),
        sub: t('palette.globalVarsSub'),
        keywords: [
          'global variables',
          'global vars',
          'variables',
          'vars',
          'secrets',
          'cascade',
          'глобальные переменные',
          'переменные',
          'секреты',
        ],
        icon: <Globe className="h-3.5 w-3.5 text-sky-300" />,
        run: () => onOpenGlobalVars(),
      },
      {
        id: 'action-node-groups',
        group: t('palette.groupPages'),
        label: t('nav.nodeGroups'),
        sub: t('palette.nodeGroupsSub'),
        keywords: [
          'node groups',
          'node group',
          'groups',
          'group',
          'tiers',
          'группы нод',
          'группа нод',
          'группы',
          'группа',
        ],
        icon: <Layers className="h-3.5 w-3.5 text-emerald-300" />,
        run: () => onOpenNodeGroups(),
      },
      {
        id: 'action-api-mcp',
        group: t('palette.groupPages'),
        label: t('nav.apiMcp'),
        sub: t('palette.apiMcpSub'),
        keywords: ['api', 'mcp', 'tokens', 'bearer', 'claude', 'cursor', 'токены', 'ключи'],
        icon: <KeyRound className="h-3.5 w-3.5 text-indigo-300" />,
        run: () => onOpenApiMcp(),
      },
    ];

    const nodeGroupItems: CommandItem[] = nodeGroups.map((g) => {
      const style = getGroupColorStyle(g.color);
      const plainKeys = Object.keys(g.vars ?? {});
      const secretKeys = g.secret_var_keys ?? [];
      const varTotal = plainKeys.length + secretKeys.length;
      const subParts = [t('groups.nodesCount', { count: g.node_count })];
      if (g.description) subParts.push(g.description);
      if (varTotal > 0) subParts.push(`${varTotal} vars`);
      return {
        id: `node-group-${g.id}`,
        group: t('nav.nodeGroups'),
        label: g.name,
        sub: subParts.join(' · '),
        keywords: [
          'node group',
          'node groups',
          'group',
          'группа нод',
          'группы нод',
          'группа',
          g.color,
          g.description ?? '',
          ...plainKeys,
          ...secretKeys,
        ],
        icon: <span className={`h-2.5 w-2.5 rounded-full ${style.dot}`} />,
        run: () => onOpenNodeGroups(g.id),
      };
    });

    const nodeItems: CommandItem[] = nodes.map((n) => {
      const flag = regionFlag(n.region);
      const grp = n.group_id ? groupById.get(n.group_id) : undefined;
      const grpName = n.group_name || grp?.name || '';
      const subParts = [`${n.host}:${n.agent_port}`];
      if (n.region) subParts.push(n.region);
      if (grpName) subParts.push(grpName);
      return {
        id: `node-${n.id}`,
        group: t('nav.nodes'),
        label: flag ? `${flag} ${n.name}` : n.name,
        sub: subParts.join(' · '),
        keywords: [grpName, grp?.description ?? '', ...(n.tags ?? [])],
        icon: <StatusDot status={n.status} />,
        run: () => onOpenNode(n.id),
      };
    });

    const profileItems: CommandItem[] = templates.map((tpl) => ({
      id: `profile-${tpl.id}`,
      group: t('nav.profiles'),
      label: tpl.name,
      sub: tpl.format === 'json' ? 'raddy.json' : 'Raddyfile',
      keywords: [tpl.description ?? ''],
      icon: <FileCode2 className="h-3.5 w-3.5 text-[#7e8599]" />,
      run: () => onOpenProfile(tpl.id),
    }));

    const globalVarItems: CommandItem[] = globalVars.map((gv) => {
      const valPreview = gv.is_secret ? SECRET_VAR_MASK : gv.value || '""';
      return {
        id: `global-var-${gv.key}`,
        group: t('nav.globalVars'),
        label: `{{${gv.key}}}`,
        sub: `${valPreview}${gv.description ? ` · ${gv.description}` : ''}`,
        keywords: [
          'global variable',
          'global var',
          'глобальная переменная',
          'переменная',
          gv.key,
          gv.description ?? '',
          ...(gv.is_secret ? [] : [gv.value]),
        ],
        icon: gv.is_secret ? (
          <Lock className="h-3.5 w-3.5 text-amber-300/85" />
        ) : (
          <Globe className="h-3.5 w-3.5 text-sky-300/85" />
        ),
        run: () => onOpenGlobalVars(gv.key),
      };
    });

    const fileItems: CommandItem[] = files.map((f) => ({
      id: `file-${f.id}`,
      group: t('nav.files'),
      label: f.name,
      sub: `managed/${f.rel_path}`,
      icon: <FolderOpen className="h-3.5 w-3.5 text-[#7e8599]" />,
      run: () => onOpenFile(f.id),
    }));

    const certItems: CommandItem[] = certificates.map((c) => ({
      id: `cert-${c.id}`,
      group: t('nav.certs'),
      label: c.name,
      sub: c.domains.join(', '),
      icon: <ShieldCheck className="h-3.5 w-3.5 text-emerald-300/80" />,
      run: () => onOpenCert(c.id),
    }));

    const all = [
      ...pages,
      ...nodeGroupItems,
      ...nodeItems,
      ...profileItems,
      ...globalVarItems,
      ...fileItems,
      ...certItems,
    ];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    const tokens = q.split(/\s+/).filter(Boolean);
    return all.filter((item) => {
      const haystack = [
        item.label,
        item.sub ?? '',
        item.group,
        ...(item.keywords ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [
    nodes,
    nodeGroups,
    globalVars,
    templates,
    files,
    certificates,
    query,
    onNavigate,
    onOpenNode,
    onOpenProfile,
    onOpenFile,
    onOpenCert,
    onOpenGlobalVars,
    onOpenNodeGroups,
    onOpenApiMcp,
    t,
  ]);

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
    itemRefs.current[selected]?.scrollIntoView({ block: 'nearest' });
  }, [open, selected]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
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
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('nav.quickJump')}
        className="animate-toast-enter w-full max-w-lg overflow-hidden rounded-2xl border border-white/[0.09] bg-[#171a21] shadow-2xl shadow-black/80"
      >
        <div className="flex items-center gap-2.5 border-b border-white/[0.06] px-4 py-3.5">
          <Search className="h-4 w-4 text-[#7e8599]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('palette.placeholder')}
            autoFocus
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            className="w-full bg-transparent text-xs text-white placeholder:text-[#6f7688] focus:outline-none"
          />
          <kbd className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-[#7e8599]">
            ESC
          </kbd>
        </div>

        <div className="max-h-96 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#6f7688]">
              {t('common.nothingFound')}
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === selected;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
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
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex w-4 shrink-0 items-center justify-center">
                      {item.icon}
                    </span>
                    <span className="max-w-[170px] shrink-0 truncate font-medium sm:max-w-[260px]">
                      {item.label}
                    </span>
                    {item.sub && (
                      <span className="min-w-0 flex-1 truncate text-[11px] text-[#7e8599]">
                        {item.sub}
                      </span>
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
