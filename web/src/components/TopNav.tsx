import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart3,
  ChevronDown,
  FileCode2,
  FolderOpen,
  Globe,
  Grid2x2,
  Home,
  KeyRound,
  Layers,
  LogOut,
  Search,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { useI18n, type TranslationKey } from '../i18n';
import { RaddyLogo } from './RaddyLogo';
import { IconBtn, useEscapeLayer, useLiquidPill } from './ui';

export type NavRoute = 'home' | 'nodes' | 'stats' | 'profiles' | 'files' | 'certs';

export interface OtherMenuItem {
  id: string;
  icon: ReactNode;
  labelKey: TranslationKey;
  descriptionKey?: TranslationKey;
  onSelect: () => void;
}

const NAV_ITEMS: Array<{ id: NavRoute; labelKey: TranslationKey; icon: ReactNode }> = [
  { id: 'home', labelKey: 'nav.home', icon: <Home className="h-3.5 w-3.5" /> },
  { id: 'nodes', labelKey: 'nav.nodes', icon: <Server className="h-3.5 w-3.5" /> },
  { id: 'stats', labelKey: 'nav.stats', icon: <BarChart3 className="h-3.5 w-3.5" /> },
  { id: 'profiles', labelKey: 'nav.profiles', icon: <FileCode2 className="h-3.5 w-3.5" /> },
  { id: 'files', labelKey: 'nav.files', icon: <FolderOpen className="h-3.5 w-3.5" /> },
  { id: 'certs', labelKey: 'nav.certs', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
];

const MENU_MAX_WIDTH = 268;
const VIEWPORT_PAD = 12;

export function TopNav({
  route,
  onSelect,
  version,
  username,
  apiMcpOpen = false,
  globalVarsOpen = false,
  nodeGroupsOpen = false,
  onOpenSearch,
  onOpenGlobalVars,
  onOpenNodeGroups,
  onOpenApiMcp,
  onLogout,
}: {
  route: NavRoute;
  onSelect: (route: NavRoute) => void;
  version: string;
  username: string;
  apiMcpOpen?: boolean;
  globalVarsOpen?: boolean;
  nodeGroupsOpen?: boolean;
  onOpenSearch: () => void;
  onOpenGlobalVars: () => void;
  onOpenNodeGroups: () => void;
  onOpenApiMcp: () => void;
  onLogout: () => void;
}) {
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<NavRoute>(route);

  const [otherOpen, setOtherOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const OTHER_MENU_ITEMS: OtherMenuItem[] = useMemo(
    () => [
      {
        id: 'global-vars',
        icon: <Globe className="h-3.5 w-3.5" />,
        labelKey: 'nav.globalVars',
        descriptionKey: 'palette.globalVarsSub',
        onSelect: onOpenGlobalVars,
      },
      {
        id: 'node-groups',
        icon: <Layers className="h-3.5 w-3.5" />,
        labelKey: 'nav.nodeGroups',
        descriptionKey: 'palette.nodeGroupsSub',
        onSelect: onOpenNodeGroups,
      },
      {
        id: 'api-mcp',
        icon: <KeyRound className="h-3.5 w-3.5" />,
        labelKey: 'nav.apiMcp',
        descriptionKey: 'palette.apiMcpSub',
        onSelect: onOpenApiMcp,
      },
    ],
    [onOpenGlobalVars, onOpenNodeGroups, onOpenApiMcp],
  );

  const updateMenuPosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const width = Math.min(MENU_MAX_WIDTH, Math.max(200, vw - VIEWPORT_PAD * 2));
    const left = Math.max(VIEWPORT_PAD, Math.min(rect.left, vw - width - VIEWPORT_PAD));
    const top = Math.max(VIEWPORT_PAD, rect.bottom + 8);
    setMenuPos({ top, left, width });
  }, []);

  useLayoutEffect(() => {
    if (!otherOpen) return;
    updateMenuPosition();
  }, [otherOpen, updateMenuPosition]);

  useEffect(() => {
    if (!otherOpen) return;
    const handleReposition = () => updateMenuPosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [otherOpen, updateMenuPosition]);

  useEffect(() => {
    if (!otherOpen) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOtherOpen(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [otherOpen]);

  const closeAndRestoreFocus = useCallback(() => {
    setOtherOpen(false);
    requestAnimationFrame(() => {
      triggerRef.current?.focus();
    });
  }, []);

  useEscapeLayer(otherOpen, closeAndRestoreFocus);

  const handleSelectRoute = (next: NavRoute) => {
    if (otherOpen) setOtherOpen(false);
    onSelect(next);
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const otherHighlighted = otherOpen || apiMcpOpen || globalVarsOpen || nodeGroupsOpen;

  return (
    <header className="relative z-40 mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-5 pt-5 pb-2 sm:px-8">
      {/* Brand (04 · Mist Glass) */}
      <button
        type="button"
        onClick={() => handleSelectRoute('home')}
        className="flex items-center gap-2.5 text-left transition-opacity hover:opacity-90"
      >
        <RaddyLogo className="h-6 w-auto shrink-0" />
        <span className="text-sm font-medium tracking-tight text-white">raddy</span>
      </button>

      {/* Floating Capsule Nav with A2 Liquid Stretch Pill */}
      <nav
        aria-label={t('nav.aria')}
        className="order-3 w-full max-w-full overflow-x-auto md:order-none md:w-auto"
      >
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
                onClick={() => handleSelectRoute(item.id)}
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

          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={otherOpen}
            aria-controls={otherOpen ? menuId : undefined}
            onClick={() => setOtherOpen((prev) => !prev)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && !otherOpen) {
                e.preventDefault();
                setOtherOpen(true);
                requestAnimationFrame(() => {
                  menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
                });
              }
            }}
            className={`relative z-10 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-200 ${
              otherHighlighted
                ? 'bg-white/[0.08] text-white'
                : 'text-[#838a9c] hover:text-[#d8dce6]'
            }`}
          >
            <span
              className={`transition-colors duration-200 ${
                otherHighlighted ? 'text-indigo-300' : 'opacity-70'
              }`}
            >
              <Grid2x2 className="h-3.5 w-3.5" />
            </span>
            <span>{t('nav.other')}</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform duration-200 ${
                otherOpen ? 'rotate-180 text-indigo-300' : 'opacity-65'
              }`}
            />
          </button>
        </div>
      </nav>

      {/* Right utilities */}
      <div className="flex items-center gap-2">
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

      {otherOpen &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={t('nav.other')}
            onKeyDown={handleMenuKeyDown}
            style={{
              position: 'fixed',
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
            }}
            className="animate-toast-enter z-[75] rounded-2xl border border-white/[0.08] bg-[#181b22]/95 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl"
          >
            {OTHER_MENU_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOtherOpen(false);
                  item.onSelect();
                }}
                className="group flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-white/[0.07] focus:bg-white/[0.07] focus:outline-none"
              >
                <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-indigo-400/20 bg-indigo-500/12 text-indigo-300 transition-colors group-hover:border-indigo-400/35 group-hover:bg-indigo-500/18">
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-[#f1f3f7] group-hover:text-white">
                    {t(item.labelKey)}
                  </span>
                  {item.descriptionKey && (
                    <span className="mt-0.5 block truncate text-[11px] leading-snug text-[#7e8599] group-hover:text-[#98a0b4]">
                      {t(item.descriptionKey)}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </header>
  );
}
