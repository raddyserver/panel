import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Rows3,
  Search,
  Sliders,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  formatBytes,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import { CreateNodeModal } from '../components/modals/CreateNodeModal';
import { EditNodeModal, type NodeDrawerTab } from '../components/modals/EditNodeModal';
import {
  EmptyState,
  PageHeader,
  ProgressBar,
  Sparkline,
  StatusDot,
  btnGhostCls,
  btnPrimaryCls,
  formatUptime,
  regionFlag,
  type ConfirmOptions,
} from '../components/ui';

type NodesView = 'cards' | 'rows' | 'table';

function loadSavedView(): NodesView {
  try {
    const v = localStorage.getItem('raddy_nodes_view');
    if (v === 'cards' || v === 'rows' || v === 'table') return v;
  } catch {
    // ignore
  }
  return 'rows';
}

export function NodesPage({
  dashboard,
  nodes,
  templates,
  files,
  externalOpenNodeId,
  externalOpenCreate,
  onClearExternalNode,
  onClearExternalCreate,
  onOpenProfileEditor,
  onRefresh,
  onConfirm,
  notify,
}: {
  dashboard: DashboardData | null;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  externalOpenNodeId: string | null;
  externalOpenCreate?: boolean;
  onClearExternalNode: () => void;
  onClearExternalCreate?: () => void;
  onOpenProfileEditor: (profileId: string) => void;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [view, setView] = useState<NodesView>(loadSavedView);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<NodeDrawerTab>('overview');
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [reloadingAll, setReloadingAll] = useState(false);
  const [sparksByNode, setSparksByNode] = useState<Record<string, number[]>>({});

  const changeView = (next: NodesView) => {
    setView(next);
    try {
      localStorage.setItem('raddy_nodes_view', next);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (externalOpenNodeId) {
      setDrawerTab('overview');
      setEditingNodeId(externalOpenNodeId);
      onClearExternalNode();
    }
  }, [externalOpenNodeId, onClearExternalNode]);

  useEffect(() => {
    if (externalOpenCreate) {
      setCreateOpen(true);
      onClearExternalCreate?.();
    }
  }, [externalOpenCreate, onClearExternalCreate]);

  // Fetch compact real sparkline series per node
  useEffect(() => {
    let cancelled = false;
    if (nodes.length === 0) return;

    void Promise.allSettled(nodes.map((n) => api.nodeMetrics(n.id, 60))).then((results) => {
      if (cancelled) return;
      const next: Record<string, number[]> = {};
      nodes.forEach((n, idx) => {
        const res = results[idx];
        if (res.status === 'fulfilled' && res.value.length >= 2) {
          const pts = res.value;
          const step = Math.max(1, Math.floor(pts.length / 12));
          const sampled: number[] = [];
          for (let i = 0; i < pts.length; i += step) {
            const p = pts[i]?.payload;
            const loadVal =
              (p?.raddy?.pool?.active_streams ?? 0) +
              (p?.raddy?.active_connections?.https ?? 0) +
              (p?.host?.cpu_usage_percent ?? 0);
            sampled.push(Math.round(loadVal * 10) / 10);
          }
          next[n.id] = sampled.slice(-12);
        }
      });
      setSparksByNode(next);
    });

    return () => {
      cancelled = true;
    };
  }, [nodes]);

  const tplById = useMemo(() => new Map(templates.map((t) => [t.id, t.name])), [templates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return nodes;
    return nodes.filter((n) => {
      const prof = n.template_id ? (tplById.get(n.template_id) ?? '') : '';
      return (
        n.name.toLowerCase().includes(q) ||
        n.region.toLowerCase().includes(q) ||
        prof.toLowerCase().includes(q)
      );
    });
  }, [nodes, query, tplById]);

  const editingNode = nodes.find((n) => n.id === editingNodeId) ?? null;
  const fleet = dashboard?.fleet;

  const openNode = (id: string, tab: NodeDrawerTab = 'overview') => {
    setRowMenuId(null);
    setDrawerTab(tab);
    setEditingNodeId(id);
  };

  const requestReloadAll = () => {
    const online = nodes.filter((n) => n.status === 'online');
    if (online.length === 0) {
      notify('err', 'Нет онлайн-нод для перезагрузки');
      return;
    }
    onConfirm({
      title: `Перезагрузить ${online.length} онлайн-нод?`,
      description: 'Каждая онлайн-нода получит сигнал SIGUSR1 без обрыва активных туннелей.',
      confirmLabel: 'Reload всех',
      onConfirm: async () => {
        setReloadingAll(true);
        let ok = 0;
        for (const n of online) {
          try {
            const res = await api.reloadNode(n.id);
            if (res.ok) ok++;
          } catch {
            // continue
          }
        }
        setReloadingAll(false);
        notify('ok', `Перезагружено ${ok} из ${online.length} нод`);
        await onRefresh();
      },
    });
  };

  const getNodeMetrics = (node: NodeRow) => {
    const h = node.last_metrics?.host;
    const r = node.last_metrics?.raddy;
    const cpu = h?.cpu_usage_percent != null ? Math.round(h.cpu_usage_percent) : null;
    const memUsed = h?.memory_used_bytes ?? 0;
    const memTotal = h?.memory_total_bytes ?? 0;
    const memPct = memTotal > 0 ? Math.round((memUsed / memTotal) * 100) : null;
    const streams = r?.pool?.active_streams ?? 0;
    const conns =
      (r?.active_connections?.http ?? 0) +
      (r?.active_connections?.https ?? 0) +
      (r?.active_connections?.stream ?? 0) +
      (r?.active_connections?.websocket ?? 0);
    const poolConns = r?.pool?.active_conns ?? 0;
    const poolWaiters = r?.pool?.waiters ?? 0;
    const bytesIn = r?.stream?.bytes_in ?? 0;
    const bytesOut = r?.stream?.bytes_out ?? 0;
    const profileName = node.template_id ? (tplById.get(node.template_id) ?? '—') : 'Пользовательский';
    const version = node.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—';
    const uptime = formatUptime(r?.uptime_seconds ?? h?.host_uptime_secs);
    const flag = regionFlag(node.region);
    const sparkData = sparksByNode[node.id] ?? [cpu ?? 0, cpu ?? 0];
    return {
      cpu,
      memPct,
      streams: streams || conns,
      poolConns,
      poolWaiters,
      bytesIn,
      bytesOut,
      profileName,
      version,
      uptime,
      flag,
      sparkData,
    };
  };

  const renderNodeMenu = (node: NodeRow) => {
    const menuOpen = rowMenuId === node.id;
    return (
      <div className="relative flex justify-end" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          title="Действия"
          onClick={() => setRowMenuId(menuOpen ? null : node.id)}
          className={`rounded-xl p-1.5 transition-colors ${
            menuOpen
              ? 'bg-white/[0.09] text-white'
              : 'text-[#7e8599] hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setRowMenuId(null)} />
            <div className="animate-toast-enter absolute right-0 top-full z-40 mt-1.5 w-48 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#181c25]/95 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl">
              <MenuBtn
                icon={<Pencil className="h-3.5 w-3.5" />}
                label="Открыть ноду"
                onClick={() => openNode(node.id, 'overview')}
              />
              <MenuBtn
                icon={<Sliders className="h-3.5 w-3.5" />}
                label="Конфигурация"
                onClick={() => openNode(node.id, 'config')}
              />
              <div className="my-1 border-t border-white/[0.06]" />
              <MenuBtn
                icon={<Upload className="h-3.5 w-3.5" />}
                label="Deploy конфига"
                onClick={async () => {
                  setRowMenuId(null);
                  try {
                    const res = await api.deployNode(node.id);
                    notify(
                      res.ok ? 'ok' : 'err',
                      res.ok
                        ? `Задеплоена ревизия #${res.revision_num} на ${node.name}`
                        : `Ошибка деплоя на ${node.name}`,
                    );
                    await onRefresh();
                  } catch (err) {
                    notify('err', (err as Error).message);
                  }
                }}
              />
              <MenuBtn
                icon={<RotateCw className="h-3.5 w-3.5" />}
                label="Reload (SIGUSR1)"
                onClick={async () => {
                  setRowMenuId(null);
                  try {
                    const res = await api.reloadNode(node.id);
                    notify(
                      res.ok ? 'ok' : 'err',
                      res.ok ? `Перезагружена ${node.name}` : (res.error ?? 'Ошибка перезагрузки'),
                    );
                  } catch (err) {
                    notify('err', (err as Error).message);
                  }
                }}
              />
              <div className="my-1 border-t border-white/[0.06]" />
              <MenuBtn
                danger
                icon={<Trash2 className="h-3.5 w-3.5" />}
                label="Удалить"
                onClick={() => {
                  setRowMenuId(null);
                  onConfirm({
                    title: `Удалить ноду «${node.name}»?`,
                    description: 'Нода и вся история её ревизий будут удалены из панели.',
                    confirmLabel: 'Удалить',
                    danger: true,
                    onConfirm: async () => {
                      await api.deleteNode(node.id);
                      await onRefresh();
                      notify('ok', `Удалена нода ${node.name}`);
                    },
                  });
                }}
              />
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title="Ноды"
        description="Живое состояние кластера Raddy"
        actions={
          <>
            <button
              type="button"
              disabled={reloadingAll}
              onClick={requestReloadAll}
              className={btnGhostCls}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reloadingAll ? 'animate-spin' : ''}`} />
              Reload всех
            </button>
            <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              Добавить ноду
            </button>
          </>
        }
      />

      {/* Locked Summary A: Adaptive centered pill */}
      {fleet && (
        <div className="mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-x-5 gap-y-1.5 rounded-2xl border border-white/[0.06] bg-[#161922]/85 px-5 py-2.5 text-xs text-[#98a0b4] tabular-nums">
          <span className="flex items-center gap-2 font-medium text-[#f3f4f6]">
            <StatusDot status={fleet.online > 0 ? 'online' : 'unknown'} glow={fleet.online > 0} />
            {fleet.online} / {fleet.total} нод онлайн
          </span>
          <span>
            <span className="font-medium text-[#f3f4f6]">
              {(fleet.pool_active_streams || fleet.active_connections).toLocaleString()}
            </span>{' '}
            потоков
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-emerald-400">↓</span>
            <span className="text-[#f3f4f6]">{formatBytes(fleet.stream_bytes_in)}</span>
            <span className="ml-1 text-indigo-400">↑</span>
            <span className="text-[#f3f4f6]">{formatBytes(fleet.stream_bytes_out)}</span>
          </span>
        </div>
      )}

      {/* Search + Built-in 3-Mode View Switcher */}
      {nodes.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[200px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#697084]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск по имени или профилю..."
              className="w-full rounded-xl border border-white/[0.07] bg-[#171a21] py-2 pl-9 pr-8 text-xs text-[#eceef2] placeholder:text-[#697084] transition-colors focus:border-indigo-400/45 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#697084] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <ViewSwitcher view={view} onChange={changeView} />
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title={nodes.length === 0 ? 'Нод пока нет' : 'Ноды не найдены'}
          description={
            nodes.length === 0
              ? 'Добавьте первый сервер Raddy, чтобы выпустить mTLS-сертификат агента.'
              : 'Попробуйте изменить запрос поиска.'
          }
          action={
            nodes.length === 0 ? (
              <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                Добавить ноду
              </button>
            ) : undefined
          }
        />
      ) : view === 'cards' ? (
        /* VIEW 1: 2-Column Mist Glass Cards */
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filtered.map((node) => {
            const m = getNodeMetrics(node);
            const selected = editingNodeId === node.id;
            return (
              <div
                key={node.id}
                onClick={() => openNode(node.id, 'overview')}
                className={`group flex cursor-pointer flex-col justify-between gap-4 rounded-2xl border p-5 transition-all duration-150 ${
                  selected
                    ? 'border-indigo-400/50 bg-[#1b1f2b]'
                    : 'border-white/[0.06] bg-[#171a21] hover:border-indigo-400/35 hover:bg-[#1a1e27]'
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <StatusDot status={node.status} glow={node.status === 'online'} />
                    <span className="truncate text-[15px] font-medium tracking-tight text-[#f4f5f8]">
                      {m.flag ? `${m.flag} ` : ''}
                      {node.name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="rounded-lg bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#9ca3b5]">
                      {m.profileName}
                    </span>
                    {renderNodeMenu(node)}
                  </div>
                </div>

                <div className="flex items-end justify-between gap-4">
                  <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 tabular-nums">
                    <div>
                      <div className="text-[11px] text-[#697084]">Потоки / пул</div>
                      <div className="mt-0.5 flex items-baseline gap-1.5">
                        <span className="text-base font-medium text-[#f3f4f6]">
                          {m.streams.toLocaleString()}
                        </span>
                        <span
                          className={`text-[11px] ${
                            m.poolWaiters > 0 ? 'text-amber-300' : 'text-[#697084]'
                          }`}
                        >
                          {m.poolWaiters > 0 ? `${m.poolWaiters} wait` : `${m.poolConns} conns`}
                        </span>
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#697084]">Трафик ↓ / ↑</div>
                      <div className="mt-0.5 text-[13px] text-[#dce0ea]">
                        <span className="text-emerald-400/90">↓</span>
                        {formatBytes(m.bytesIn)} <span className="text-[#5c6378]">/</span>{' '}
                        <span className="text-indigo-400/90">↑</span>
                        {formatBytes(m.bytesOut)}
                      </div>
                    </div>
                  </div>
                  <div className="pb-0.5">
                    <Sparkline
                      data={m.sparkData}
                      color={node.status === 'online' ? '#818CF8' : '#FBBF24'}
                      width={76}
                      height={22}
                    />
                  </div>
                </div>

                <div className="space-y-1.5 tabular-nums">
                  <div className="flex items-center justify-between text-[11px] text-[#8b93a7]">
                    <span>
                      CPU{' '}
                      <span className="text-[#dce0ea]">
                        {m.cpu != null ? `${m.cpu}%` : '—'}
                      </span>
                    </span>
                    <span>
                      RAM{' '}
                      <span className="text-[#dce0ea]">
                        {m.memPct != null ? `${m.memPct}%` : '—'}
                      </span>
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <ProgressBar value={m.cpu ?? 0} color="indigo" />
                    <ProgressBar value={m.memPct ?? 0} color="emerald" />
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-white/[0.05] pt-3 text-[11px] text-[#7e8599] tabular-nums">
                  <span>{m.version}</span>
                  <span>up {m.uptime}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : view === 'rows' ? (
        /* VIEW 2: Wide Airy Mist Glass Rows */
        <div className="space-y-2.5">
          {filtered.map((node) => {
            const m = getNodeMetrics(node);
            const selected = editingNodeId === node.id;
            return (
              <div
                key={node.id}
                onClick={() => openNode(node.id, 'overview')}
                className={`cursor-pointer rounded-2xl border px-4 py-3.5 transition-all duration-150 sm:px-5 ${
                  selected
                    ? 'border-indigo-400/50 bg-[#1b1f2b]'
                    : 'border-white/[0.06] bg-[#171a21] hover:border-indigo-400/35 hover:bg-[#1a1e27]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-4 lg:flex-nowrap">
                  <div className="flex min-w-[185px] items-center gap-3">
                    <StatusDot status={node.status} glow={node.status === 'online'} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-[#f4f5f8]">
                        {m.flag ? `${m.flag} ` : ''}
                        {node.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[#7e8599]">
                        {m.profileName}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs tabular-nums">
                    <div className="min-w-[88px]">
                      <span className="block text-[10px] text-[#697084]">Потоки / пул</span>
                      <span className="font-medium text-[#f3f4f6]">
                        {m.streams.toLocaleString()}
                      </span>
                      <span
                        className={`ml-1.5 text-[10.5px] ${
                          m.poolWaiters > 0 ? 'text-amber-300' : 'text-[#697084]'
                        }`}
                      >
                        {m.poolWaiters > 0 ? `+${m.poolWaiters}w` : `${m.poolConns}c`}
                      </span>
                    </div>

                    <div className="min-w-[138px]">
                      <span className="block text-[10px] text-[#697084]">Трафик ↓ / ↑</span>
                      <span className="text-[#dce0ea]">
                        <span className="text-emerald-400/90">↓</span>
                        {formatBytes(m.bytesIn)} <span className="text-[#5c6378]">/</span>{' '}
                        <span className="text-indigo-400/90">↑</span>
                        {formatBytes(m.bytesOut)}
                      </span>
                    </div>

                    <div className="min-w-[92px]">
                      <span className="block text-[10px] text-[#697084]">CPU · RAM</span>
                      <span className="text-[#d1d5db]">
                        {m.cpu != null ? `${m.cpu}%` : '—'} ·{' '}
                        {m.memPct != null ? `${m.memPct}%` : '—'}
                      </span>
                    </div>

                    <div className="min-w-[96px]">
                      <span className="block text-[10px] text-[#697084]">Версия · Up</span>
                      <span className="text-[#98a0b4]">
                        {m.version} · {m.uptime}
                      </span>
                    </div>
                  </div>

                  <div className="ml-auto flex items-center gap-3">
                    <div className="hidden xl:block">
                      <Sparkline
                        data={m.sparkData}
                        color={node.status === 'online' ? '#818CF8' : '#FBBF24'}
                        width={60}
                        height={18}
                      />
                    </div>
                    {renderNodeMenu(node)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* VIEW 3: Clean Nordic-Clarity Table inside Mist Glass */
        <div className="overflow-x-auto rounded-2xl border border-white/[0.06] bg-[#171a21]">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-white/[0.06] text-[10.5px] uppercase tracking-wider text-[#6f768a]">
                <th className="px-4 py-3 font-medium">Нода</th>
                <th className="px-4 py-3 font-medium">Профиль / Версия</th>
                <th className="px-4 py-3 text-right font-medium">Потоки / Пул</th>
                <th className="px-4 py-3 text-right font-medium">Трафик ↓ / ↑</th>
                <th className="px-4 py-3 text-right font-medium">CPU · RAM</th>
                <th className="hidden px-4 py-3 text-right font-medium xl:table-cell">Тренд</th>
                <th className="px-4 py-3 text-right font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-[13px] tabular-nums">
              {filtered.map((node) => {
                const m = getNodeMetrics(node);
                const selected = editingNodeId === node.id;
                return (
                  <tr
                    key={node.id}
                    onClick={() => openNode(node.id, 'overview')}
                    className={`cursor-pointer transition-colors hover:bg-white/[0.025] ${
                      selected ? 'bg-indigo-500/[0.07]' : ''
                    }`}
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2.5">
                        <StatusDot status={node.status} glow={node.status === 'online'} />
                        <span className="font-medium text-[#f3f4f6]">
                          {m.flag ? `${m.flag} ` : ''}
                          {node.name}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="text-xs text-[#c8cdd8]">{m.profileName}</div>
                      <div className="mt-0.5 text-[11px] text-[#697084]">
                        {m.version} · up {m.uptime}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="font-medium text-[#f3f4f6]">{m.streams.toLocaleString()}</div>
                      <div
                        className={`mt-0.5 text-[11px] ${
                          m.poolWaiters > 0 ? 'text-amber-300' : 'text-[#697084]'
                        }`}
                      >
                        {m.poolWaiters > 0 ? `${m.poolWaiters} wait` : `${m.poolConns} conns`}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right text-xs text-[#dce0ea]">
                      <span className="text-emerald-400/90">↓</span>
                      {formatBytes(m.bytesIn)} <span className="text-[#5c6378]">/</span>{' '}
                      <span className="text-indigo-400/90">↑</span>
                      {formatBytes(m.bytesOut)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="text-xs text-[#d1d5db]">
                        {m.cpu != null ? `${m.cpu}%` : '—'} ·{' '}
                        {m.memPct != null ? `${m.memPct}%` : '—'}
                      </div>
                      <div className="mt-1 ml-auto w-16">
                        <ProgressBar value={m.memPct ?? 0} color="emerald" />
                      </div>
                    </td>
                    <td className="hidden px-4 py-3.5 text-right xl:table-cell">
                      <div className="inline-block">
                        <Sparkline
                          data={m.sparkData}
                          color={node.status === 'online' ? '#818CF8' : '#FBBF24'}
                          width={56}
                          height={16}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right">{renderNodeMenu(node)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <CreateNodeModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        templates={templates}
        onCreated={onRefresh}
        notify={notify}
      />

      <EditNodeModal
        node={editingNode}
        initialTab={drawerTab}
        templates={templates}
        files={files}
        onClose={() => setEditingNodeId(null)}
        onOpenProfileEditor={(pid) => {
          setEditingNodeId(null);
          onOpenProfileEditor(pid);
        }}
        onRefresh={onRefresh}
        onConfirm={onConfirm}
        notify={notify}
      />
    </div>
  );
}

function ViewSwitcher({
  view,
  onChange,
}: {
  view: NodesView;
  onChange: (next: NodesView) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Partial<Record<NodesView, HTMLButtonElement | null>>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });
  const [animate, setAnimate] = useState(false);

  const measure = useCallback(() => {
    const el = btnRefs.current[view];
    if (!el) return;
    setPill((prev) => {
      if (prev.ready && prev.left === el.offsetLeft && prev.width === el.offsetWidth) return prev;
      return { left: el.offsetLeft, width: el.offsetWidth, ready: true };
    });
  }, [view]);

  useLayoutEffect(() => {
    measure();
    if (!animate) {
      const raf = requestAnimationFrame(() => setAnimate(true));
      return () => cancelAnimationFrame(raf);
    }
  }, [measure, animate]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(wrap);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  return (
    <div
      ref={wrapRef}
      className="relative inline-flex items-center gap-0.5 rounded-xl border border-white/[0.06] bg-[#171a21] p-1"
    >
      {pill.ready && (
        <span
          aria-hidden="true"
          style={{
            width: `${pill.width}px`,
            transform: `translate3d(${pill.left}px, 0, 0)`,
            transition: animate
              ? 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1), width 280ms cubic-bezier(0.22, 1, 0.36, 1)'
              : 'none',
          }}
          className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-lg bg-white/[0.09] will-change-transform"
        />
      )}
      {(
        [
          ['cards', LayoutGrid, 'Карточки'],
          ['rows', Rows3, 'Строки'],
          ['table', Table2, 'Таблица'],
        ] as const
      ).map(([id, Icon, label]) => (
        <button
          key={id}
          ref={(el) => {
            btnRefs.current[id] = el;
          }}
          type="button"
          onClick={() => onChange(id)}
          className={`relative z-10 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors duration-200 ${
            view === id ? 'font-medium text-white' : 'text-[#7e8599] hover:text-[#d1d5db]'
          }`}
        >
          <Icon className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{label}</span>
        </button>
      ))}
    </div>
  );
}

function MenuBtn({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs transition-colors ${
        danger
          ? 'text-rose-300 hover:bg-rose-500/12'
          : 'text-[#c8cdd8] hover:bg-white/[0.06] hover:text-white'
      }`}
    >
      <span className={danger ? 'text-rose-400' : 'text-[#7e8599]'}>{icon}</span>
      {label}
    </button>
  );
}
