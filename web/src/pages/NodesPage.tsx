import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart3,
  GripVertical,
  Layers,
  LayoutGrid,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Rows3,
  Sliders,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  api,
  formatSpeed,
  runWithConcurrency,
  type CertificateRow,
  type DashboardData,
  type GlobalVarRow,
  type ManagedFileRow,
  type NodeGroupRow,
  type NodeRow,
  type TemplateRow,
} from '../api';
import { getGroupColorStyle } from '../cascade';
import { NodeGroupBadge } from '../components/CascadeUi';
import { useSortableGrid } from '../components/useSortableGrid';
import { CreateNodeModal } from '../components/modals/CreateNodeModal';
import { EditNodeModal, type NodeDrawerTab } from '../components/modals/EditNodeModal';
import {
  AnimatedNumber,
  CpuRamBars,
  EmptyState,
  PageHeader,
  ProgressBar,
  SearchInput,
  Sparkline,
  StatusDot,
  btnGhostCls,
  btnPrimaryCls,
  formatUptime,
  regionFlag,
  useEscapeLayer,
  useLiquidPill,
  type ConfirmOptions,
} from '../components/ui';
import { useI18n } from '../i18n';

type NodesView = 'cards' | 'rows' | 'table';

const SPARKLINE_LEN = 14;

function padSparkline(values: number[], targetLen = SPARKLINE_LEN): number[] {
  if (values.length === 0) return Array<number>(targetLen).fill(0);
  if (values.length >= targetLen) return values.slice(-targetLen);
  const padVal = values[0];
  return [...Array<number>(targetLen - values.length).fill(padVal), ...values];
}

function loadSavedView(): NodesView {
  try {
    const v = localStorage.getItem('raddy_nodes_view');
    if (v === 'cards' || v === 'rows' || v === 'table') return v;
  } catch {
    // ignore
  }
  return 'cards';
}

export function NodesPage({
  dashboard,
  nodes,
  templates,
  files,
  certificates,
  globalVars,
  nodeGroups,
  liveTick = 0,
  externalOpenNodeId,
  externalOpenCreate,
  onClearExternalNode,
  onClearExternalCreate,
  onOpenProfileEditor,
  onOpenNodeGroups,
  onOpenStats,
  onReorderNodes,
  onRefresh,
  onConfirm,
  notify,
}: {
  dashboard: DashboardData | null;
  nodes: NodeRow[];
  templates: TemplateRow[];
  files: ManagedFileRow[];
  certificates: CertificateRow[];
  globalVars: GlobalVarRow[];
  nodeGroups: NodeGroupRow[];
  liveTick?: number;
  externalOpenNodeId: string | null;
  externalOpenCreate?: boolean;
  onClearExternalNode: () => void;
  onClearExternalCreate?: () => void;
  onOpenProfileEditor: (profileId: string) => void;
  onOpenNodeGroups?: () => void;
  onOpenStats?: (nodeId: string) => void;
  onReorderNodes?: (ids: string[]) => Promise<void>;
  onRefresh: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [view, setView] = useState<NodesView>(loadSavedView);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [deployingGroup, setDeployingGroup] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<NodeDrawerTab>('overview');
  const [rowMenuState, setRowMenuState] = useState<{
    nodeId: string;
    triggerEl: HTMLButtonElement;
  } | null>(null);
  const [rowMenuPos, setRowMenuPos] = useState<{ top: number; left: number; up: boolean } | null>(
    null,
  );
  const [reloadingAll, setReloadingAll] = useState(false);
  const [syncingDrifted, setSyncingDrifted] = useState(false);

  const closeRowMenu = useCallback(() => {
    setRowMenuState(null);
    setRowMenuPos(null);
  }, []);

  useEscapeLayer(Boolean(rowMenuState), closeRowMenu);

  const updateRowMenuPosition = useCallback(() => {
    if (!rowMenuState) return;
    const r = rowMenuState.triggerEl.getBoundingClientRect();
    const menuWidth = 204;
    const spaceBelow = window.innerHeight - r.bottom;
    const up = spaceBelow < 248 && r.top > spaceBelow;
    const left = Math.max(12, Math.min(r.right - menuWidth, window.innerWidth - menuWidth - 12));
    setRowMenuPos({
      top: up ? r.top - 6 : r.bottom + 6,
      left,
      up,
    });
  }, [rowMenuState]);

  useEffect(() => {
    if (!rowMenuState) return;
    updateRowMenuPosition();
    window.addEventListener('resize', updateRowMenuPosition);
    window.addEventListener('scroll', updateRowMenuPosition, true);
    return () => {
      window.removeEventListener('resize', updateRowMenuPosition);
      window.removeEventListener('scroll', updateRowMenuPosition, true);
    };
  }, [rowMenuState, updateRowMenuPosition]);
  const [sparksByNode, setSparksByNode] = useState<Record<string, number[]>>({});
  const fetchedSparkIdsRef = useRef<Set<string>>(new Set());
  const lastSeenByNodeRef = useRef<Record<string, string>>({});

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

  // Fetch initial 1h sparkline history once per node with bounded concurrency & AbortController,
  // then append live readings into a fixed-length ring buffer so sparklines always scroll smoothly.
  useEffect(() => {
    const controller = new AbortController();
    const missing = nodes.filter(
      (n) => n.enabled && Boolean(n.last_seen_at) && !fetchedSparkIdsRef.current.has(n.id),
    );
    if (missing.length > 0 && !document.hidden) {
      void runWithConcurrency(
        missing,
        4,
        (n) => api.nodeMetrics(n.id, 60, controller.signal),
        controller.signal,
      ).then((results) => {
        if (controller.signal.aborted) return;
        const updates: Record<string, number[]> = {};
        missing.forEach((n, idx) => {
          const res = results[idx];
          if (res.status === 'fulfilled') {
            fetchedSparkIdsRef.current.add(n.id);
            if (res.value.length >= 2) {
              const pts = res.value;
              const step = Math.max(1, Math.floor(pts.length / SPARKLINE_LEN));
              const sampled: number[] = [];
              for (let i = 0; i < pts.length; i += step) {
                const p = pts[i]?.payload;
                const st = p?.raddy?.stream;
                const rt = p?.rates;
                let ptIn = (st?.bytes_in_per_sec ?? 0) + (rt?.http_rx_bps ?? 0);
                let ptOut = (st?.bytes_out_per_sec ?? 0) + (rt?.http_tx_bps ?? 0);
                if (ptIn === 0 && ptOut === 0 && i > 0 && st) {
                  const prevSt = pts[i - 1]?.payload?.raddy?.stream;
                  const dt =
                    (new Date(pts[i].recorded_at).getTime() -
                      new Date(pts[i - 1].recorded_at).getTime()) /
                    1000;
                  if (prevSt && dt >= 0.5 && dt <= 600) {
                    if (st.bytes_in >= prevSt.bytes_in) {
                      ptIn = Math.round((st.bytes_in - prevSt.bytes_in) / dt);
                    }
                    if (st.bytes_out >= prevSt.bytes_out) {
                      ptOut = Math.round((st.bytes_out - prevSt.bytes_out) / dt);
                    }
                  }
                }
                sampled.push(ptIn + ptOut);
              }
              updates[n.id] = padSparkline(sampled);
            }
          }
        });
        if (Object.keys(updates).length > 0) {
          setSparksByNode((prev) => ({ ...prev, ...updates }));
        }
      });
    }

    // Append fresh speed readings whenever a node's last_seen_at advances
    const fresh: Record<string, number> = {};
    for (const n of nodes) {
      const seen = n.last_seen_at ?? '';
      if (!seen || lastSeenByNodeRef.current[n.id] === seen) continue;
      lastSeenByNodeRef.current[n.id] = seen;
      const st = n.last_metrics?.raddy?.stream;
      const rt = n.last_metrics?.rates;
      const speedBps =
        n.status === 'online'
          ? (st?.bytes_in_per_sec ?? 0) +
            (st?.bytes_out_per_sec ?? 0) +
            (rt?.http_rx_bps ?? 0) +
            (rt?.http_tx_bps ?? 0)
          : 0;
      fresh[n.id] = speedBps;
    }
    if (Object.keys(fresh).length > 0) {
      setSparksByNode((prev) => {
        const next = { ...prev };
        for (const [id, val] of Object.entries(fresh)) {
          const existing = next[id];
          next[id] =
            existing && existing.length >= SPARKLINE_LEN
              ? [...existing.slice(-(SPARKLINE_LEN - 1)), val]
              : padSparkline(existing ? [...existing, val] : [val]);
        }
        return next;
      });
    }

    return () => {
      controller.abort();
    };
  }, [nodes]);

  const tplById = useMemo(() => new Map(templates.map((t) => [t.id, t.name])), [templates]);

  useEffect(() => {
    if (
      groupFilter !== 'all' &&
      groupFilter !== 'ungrouped' &&
      !nodeGroups.some((g) => g.id === groupFilter)
    ) {
      setGroupFilter('all');
    }
  }, [groupFilter, nodeGroups]);

  const ungroupedCount = useMemo(
    () => nodes.filter((n) => !n.group_id).length,
    [nodes],
  );

  const activeFilterGroup = useMemo(
    () =>
      groupFilter !== 'all' && groupFilter !== 'ungrouped'
        ? (nodeGroups.find((g) => g.id === groupFilter) ?? null)
        : null,
    [groupFilter, nodeGroups],
  );

  const handleDeployActiveGroup = async () => {
    if (!activeFilterGroup || deployingGroup) return;
    setDeployingGroup(true);
    try {
      const res = await api.deployNodeGroup(activeFilterGroup.id);
      await onRefresh();
      notify(
        res.ok ? 'ok' : 'err',
        t('groups.deployDoneToast', {
          name: activeFilterGroup.name,
          deployed: res.deployed,
          total: res.total,
        }),
      );
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setDeployingGroup(false);
    }
  };

  const groupById = useMemo(
    () => new Map(nodeGroups.map((g) => [g.id, g])),
    [nodeGroups],
  );

  const matchesNodeSearch = useCallback(
    (n: NodeRow, tokens: string[]) => {
      if (tokens.length === 0) return true;
      const prof = n.template_id ? (tplById.get(n.template_id) ?? '') : '';
      const grp = n.group_id ? groupById.get(n.group_id) : undefined;
      const grpName = n.group_name || grp?.name || '';
      const haystack = [
        n.name,
        n.host,
        `${n.host}:${n.agent_port}`,
        n.region,
        prof,
        grpName,
        grp?.description ?? '',
        ...(n.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    },
    [tplById, groupById],
  );

  const queryTokens = useMemo(
    () => query.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [query],
  );

  const filtered = useMemo(() => {
    const byGroup = nodes.filter((n) => {
      if (groupFilter === 'all') return true;
      if (groupFilter === 'ungrouped') return !n.group_id;
      return n.group_id === groupFilter;
    });
    if (queryTokens.length === 0) return byGroup;
    return byGroup.filter((n) => matchesNodeSearch(n, queryTokens));
  }, [nodes, groupFilter, queryTokens, matchesNodeSearch]);

  const otherGroupsMatchCount = useMemo(() => {
    if (filtered.length > 0 || queryTokens.length === 0 || groupFilter === 'all') {
      return 0;
    }
    return nodes.filter((n) => matchesNodeSearch(n, queryTokens)).length;
  }, [filtered.length, queryTokens, groupFilter, nodes, matchesNodeSearch]);

  const canReorder = Boolean(onReorderNodes) && queryTokens.length === 0 && filtered.length > 1;

  const handleCommitReorder = useCallback(
    (orderedSubsetIds: string[]) => {
      if (!onReorderNodes) return;
      if (orderedSubsetIds.length === nodes.length) {
        void onReorderNodes(orderedSubsetIds);
        return;
      }
      const subsetSet = new Set(orderedSubsetIds);
      let cursor = 0;
      const fullIds = nodes.map((n) =>
        subsetSet.has(n.id) ? orderedSubsetIds[cursor++] : n.id,
      );
      void onReorderNodes(fullIds);
    },
    [nodes, onReorderNodes],
  );

  const {
    displayItems,
    draggingId,
    dragOffset,
    registerItem,
    getItemHandlers,
    getHandleProps,
  } = useSortableGrid({
    items: filtered,
    enabled: canReorder,
    mode: view === 'cards' ? 'grid' : 'vertical',
    onCommit: handleCommitReorder,
  });

  useEffect(() => {
    if (draggingId) closeRowMenu();
  }, [draggingId, closeRowMenu]);

  const editingNode = nodes.find((n) => n.id === editingNodeId) ?? null;
  const fleet = dashboard?.fleet;

  const openNode = (id: string, tab: NodeDrawerTab = 'overview') => {
    closeRowMenu();
    setDrawerTab(tab);
    setEditingNodeId(id);
  };

  const driftedCount = useMemo(
    () => fleet?.drifted ?? nodes.filter((n) => n.drifted).length,
    [fleet?.drifted, nodes],
  );

  const requestSyncDrifted = () => {
    if (driftedCount <= 0) return;
    onConfirm({
      title: t('nodes.syncDriftedConfirmTitle', { count: driftedCount }),
      description: t('nodes.syncDriftedConfirmDesc'),
      confirmLabel: t('nodes.syncDrifted', { count: driftedCount }),
      onConfirm: async () => {
        setSyncingDrifted(true);
        try {
          const res = await api.syncDriftedNodes();
          notify(
            res.ok ? 'ok' : 'err',
            t('nodes.syncDriftedDone', { synced: res.synced, total: res.total }),
          );
          await onRefresh();
        } finally {
          setSyncingDrifted(false);
        }
      },
    });
  };

  const requestReloadAll = () => {
    const online = nodes.filter((n) => n.status === 'online');
    if (online.length === 0) {
      notify('err', t('nodes.noOnlineToReload'));
      return;
    }
    onConfirm({
      title: t('nodes.reloadAllConfirmTitle', { count: online.length }),
      description: t('nodes.reloadAllConfirmDesc'),
      confirmLabel: t('nodes.reloadAll'),
      onConfirm: async () => {
        setReloadingAll(true);
        try {
          const settled = await Promise.allSettled(online.map((n) => api.reloadNode(n.id)));
          const ok = settled.filter((r) => r.status === 'fulfilled' && r.value.ok).length;
          notify(
            ok === online.length ? 'ok' : 'err',
            t('nodes.reloadedResult', { ok, total: online.length }),
          );
          await onRefresh();
        } finally {
          setReloadingAll(false);
        }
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
    const rt = node.last_metrics?.rates;
    const bpsIn =
      node.status === 'online'
        ? (r?.stream?.bytes_in_per_sec ?? 0) + (rt?.http_rx_bps ?? 0)
        : 0;
    const bpsOut =
      node.status === 'online'
        ? (r?.stream?.bytes_out_per_sec ?? 0) + (rt?.http_tx_bps ?? 0)
        : 0;
    const profileName = node.template_id
      ? (tplById.get(node.template_id) ?? '—')
      : t('nodes.customProfile');
    const version = node.raddy_version?.replace(/^raddy\s+/i, 'v') ?? '—';
    const uptime = formatUptime(r?.since_reload_seconds ?? r?.uptime_seconds, locale);
    const flag = regionFlag(node.region);
    const sparkData = sparksByNode[node.id] ?? padSparkline([bpsIn + bpsOut]);
    return {
      cpu,
      memPct,
      streams: streams || conns,
      poolConns,
      poolWaiters,
      bpsIn,
      bpsOut,
      profileName,
      version,
      uptime,
      flag,
      sparkData,
    };
  };

  const activeMenuNode = rowMenuState
    ? (nodes.find((n) => n.id === rowMenuState.nodeId) ?? null)
    : null;

  const renderNodeMenu = (node: NodeRow) => {
    const menuOpen = rowMenuState?.nodeId === node.id;
    return (
      <div
        className="relative flex items-center justify-end"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          title={t('nodes.actions')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => {
            if (menuOpen) {
              closeRowMenu();
            } else {
              setRowMenuState({ nodeId: node.id, triggerEl: e.currentTarget });
            }
          }}
          className={`rounded-xl p-1.5 transition-colors ${
            menuOpen
              ? 'bg-white/[0.09] text-white'
              : 'text-[#7e8599] hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </div>
    );
  };

  const renderDragHandle = (nodeId: string, isDragging: boolean) => {
    if (!canReorder) return null;
    return (
      <span
        {...getHandleProps(nodeId)}
        title={t('nodes.dragToReorder')}
        aria-hidden="true"
        className="-ml-1.5 inline-flex h-7 w-6 shrink-0 touch-none items-center justify-center rounded-lg text-[#555c70] transition-colors hover:bg-white/[0.05] hover:text-[#aeb6c9]"
      >
        <GripVertical
          className={`h-3.5 w-3.5 transition-opacity ${
            isDragging
              ? 'text-indigo-300 opacity-100'
              : 'opacity-55 md:opacity-35 md:group-hover:opacity-90'
          }`}
        />
      </span>
    );
  };

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title={t('nodes.title')}
        actions={
          <>
            {driftedCount > 0 && (
              <button
                type="button"
                disabled={syncingDrifted}
                onClick={requestSyncDrifted}
                className={`${btnGhostCls} border-amber-400/25 bg-amber-500/10 text-amber-200 hover:bg-amber-500/18`}
              >
                <Upload className={`h-3.5 w-3.5 ${syncingDrifted ? 'animate-spin' : ''}`} />
                {t('nodes.syncDrifted', { count: driftedCount })}
              </button>
            )}
            <button
              type="button"
              disabled={reloadingAll}
              onClick={requestReloadAll}
              className={btnGhostCls}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reloadingAll ? 'animate-spin' : ''}`} />
              {t('nodes.reloadAll')}
            </button>
            <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
              <Plus className="h-3.5 w-3.5" />
              {t('nodes.addNode')}
            </button>
          </>
        }
      />

      {/* Locked Summary A: Adaptive centered pill */}
      {fleet && (
        <div className="mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-x-5 gap-y-1.5 rounded-2xl border border-white/[0.06] bg-[#161922]/85 px-5 py-2.5 text-xs text-[#98a0b4] tabular-nums">
          <span className="flex items-center gap-2 font-medium text-[#f3f4f6]">
            <StatusDot
              status={
                fleet.online > 0
                  ? 'online'
                  : fleet.degraded > 0
                    ? 'degraded'
                    : fleet.offline > 0
                      ? 'offline'
                      : 'unknown'
              }
              glow={fleet.online > 0 || fleet.degraded > 0}
              pulseKey={liveTick}
            />
            {t('nodes.summaryOnline', { online: fleet.online, total: fleet.total })}
          </span>
          <span>
            <AnimatedNumber
              value={fleet.pool_active_streams || fleet.active_connections}
              className="font-medium text-[#f3f4f6]"
            />{' '}
            {t('nodes.summaryStreams')}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-emerald-400">↓</span>
            <AnimatedNumber
              value={(fleet.stream_bps_in ?? 0) + (fleet.http_bps_in ?? 0)}
              format={formatSpeed}
              className="text-[#f3f4f6]"
            />
            <span className="ml-1 text-indigo-400">↑</span>
            <AnimatedNumber
              value={(fleet.stream_bps_out ?? 0) + (fleet.http_bps_out ?? 0)}
              format={formatSpeed}
              className="text-[#f3f4f6]"
            />
          </span>
        </div>
      )}

      {/* Search + Group Filter Pills + Built-in 3-Mode View Switcher */}
      {nodes.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={t('nodes.searchPlaceholder')}
              className="min-w-[220px] max-w-sm flex-1"
            />

            <ViewSwitcher view={view} onChange={changeView} />
          </div>

          {nodeGroups.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setGroupFilter('all')}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    groupFilter === 'all'
                      ? 'border-white/[0.18] bg-white/[0.11] text-white'
                      : 'border-white/[0.06] bg-[#171a21] text-[#8b93a7] hover:border-white/[0.12] hover:text-white'
                  }`}
                >
                  <span>{t('cascade.allGroups')}</span>
                  <span className="text-[10.5px] opacity-70 tabular-nums">{nodes.length}</span>
                </button>

                {nodeGroups.map((g) => {
                  const active = groupFilter === g.id;
                  const st = getGroupColorStyle(g.color);
                  const count = nodes.filter((n) => n.group_id === g.id).length;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setGroupFilter(g.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? st.activePill
                          : 'border-white/[0.06] bg-[#171a21] text-[#8b93a7] hover:border-white/[0.12] hover:text-white'
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${st.dot}`} />
                      <span>{g.name}</span>
                      <span className="text-[10.5px] opacity-75 tabular-nums">{count}</span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setGroupFilter('ungrouped')}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    groupFilter === 'ungrouped'
                      ? 'border-white/[0.18] bg-white/[0.11] text-white'
                      : 'border-white/[0.06] bg-[#171a21] text-[#8b93a7] hover:border-white/[0.12] hover:text-white'
                  }`}
                >
                  <span>{t('cascade.ungrouped')}</span>
                  <span className="text-[10.5px] opacity-70 tabular-nums">{ungroupedCount}</span>
                </button>

                {onOpenNodeGroups && (
                  <button
                    type="button"
                    onClick={onOpenNodeGroups}
                    title={t('nav.nodeGroups')}
                    className="inline-flex items-center gap-1 rounded-full border border-dashed border-white/[0.1] px-2.5 py-1 text-[11px] text-[#7e8599] transition-colors hover:border-white/[0.2] hover:text-white"
                  >
                    <Layers className="h-3 w-3" />
                    <span>{t('nav.nodeGroups')}</span>
                  </button>
                )}
              </div>

              {activeFilterGroup && filtered.length > 0 && (
                <button
                  type="button"
                  disabled={deployingGroup}
                  onClick={() => void handleDeployActiveGroup()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/30 bg-indigo-500/14 px-3 py-1.5 text-xs font-medium text-indigo-100 transition-colors hover:bg-indigo-500/22 disabled:opacity-45"
                >
                  {deployingGroup ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {deployingGroup ? t('groups.deployingBtn') : t('groups.deployGroupBtn')}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title={nodes.length === 0 ? t('nodes.emptyTitle') : t('nodes.notFoundTitle')}
          description={
            nodes.length === 0
              ? t('nodes.emptyDesc')
              : otherGroupsMatchCount > 0
                ? t('nodes.matchesInOtherGroups', { count: otherGroupsMatchCount })
                : t('nodes.notFoundDesc')
          }
          action={
            nodes.length === 0 ? (
              <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimaryCls}>
                <Plus className="h-3.5 w-3.5" />
                {t('nodes.addNode')}
              </button>
            ) : otherGroupsMatchCount > 0 ? (
              <button
                type="button"
                onClick={() => setGroupFilter('all')}
                className={btnGhostCls}
              >
                <Layers className="h-3.5 w-3.5" />
                {t('nodes.showAllGroups')}
              </button>
            ) : undefined
          }
        />
      ) : view === 'cards' ? (
        /* VIEW 1: 2-Column Mist Glass Cards */
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {displayItems.map((node, index) => {
            const m = getNodeMetrics(node);
            const selected = editingNodeId === node.id;
            const isDragging = draggingId === node.id;
            const handlers = getItemHandlers(node.id, index, () => openNode(node.id, 'overview'));
            return (
              <div
                key={node.id}
                ref={registerItem(node.id)}
                role="button"
                tabIndex={0}
                {...handlers}
                style={
                  isDragging
                    ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` }
                    : undefined
                }
                className={`group flex flex-col justify-between gap-4 rounded-2xl border p-5 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                  isDragging
                    ? 'relative z-30 cursor-grabbing select-none border-indigo-400/55 bg-[#1c202c] shadow-[0_18px_42px_rgba(0,0,0,0.62)]'
                    : selected
                      ? 'cursor-pointer border-indigo-400/50 bg-[#1b1f2b] transition-all duration-150'
                      : 'cursor-pointer border-white/[0.06] bg-[#171a21] transition-all duration-150 hover:border-indigo-400/35 hover:bg-[#1a1e27]'
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {renderDragHandle(node.id, isDragging)}
                    <StatusDot status={node.status} glow={node.status === 'online'} />
                    <span className="truncate text-[15px] font-medium tracking-tight text-[#f4f5f8]">
                      {m.flag ? `${m.flag} ` : ''}
                      {node.name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {node.drifted && (
                      <span className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                        {t('nodes.driftedBadge')}
                      </span>
                    )}
                    <NodeGroupBadge name={node.group_name} color={node.group_color} />
                    <span className="rounded-lg bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#9ca3b5]">
                      {m.profileName}
                    </span>
                    {renderNodeMenu(node)}
                  </div>
                </div>

                <div className="flex items-end justify-between gap-4">
                  <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 tabular-nums">
                    <div>
                      <div className="text-[11px] text-[#697084]">{t('nodes.streamsPool')}</div>
                      <div className="mt-0.5 flex items-baseline gap-1.5">
                        <AnimatedNumber
                          value={m.streams}
                          className="text-base font-medium text-[#f3f4f6]"
                        />
                        {(m.poolWaiters > 0 || m.poolConns > 0) && (
                          <span
                            className={`text-[11px] ${
                              m.poolWaiters > 0 ? 'text-amber-300' : 'text-[#697084]'
                            }`}
                          >
                            {m.poolWaiters > 0
                              ? t('nodes.waitShort', { count: m.poolWaiters })
                              : t('nodes.connsShort', { count: m.poolConns })}
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#697084]">{t('nodes.trafficDir')}</div>
                      <div className="mt-0.5 text-[13px] text-[#dce0ea]">
                        <span className="text-emerald-400/90">↓</span>
                        <AnimatedNumber value={m.bpsIn} format={formatSpeed} />{' '}
                        <span className="text-[#5c6378]">/</span>{' '}
                        <span className="text-indigo-400/90">↑</span>
                        <AnimatedNumber value={m.bpsOut} format={formatSpeed} />
                      </div>
                    </div>
                  </div>
                  <div className="pb-0.5" title={t('home.traffic')}>
                    <Sparkline
                      data={m.sparkData}
                      color={node.status === 'online' ? '#818CF8' : '#FBBF24'}
                      width={76}
                      height={22}
                      zeroBaseline
                    />
                  </div>
                </div>

                <div className="space-y-1.5 tabular-nums">
                  <div className="flex items-center justify-between text-[11px] text-[#8b93a7]">
                    <span>
                      CPU{' '}
                      <span className="text-[#dce0ea]">
                        {m.cpu != null ? (
                          <AnimatedNumber value={m.cpu} format={(v) => `${Math.round(v)}%`} />
                        ) : (
                          '—'
                        )}
                      </span>
                    </span>
                    <span>
                      RAM{' '}
                      <span className="text-[#dce0ea]">
                        {m.memPct != null ? (
                          <AnimatedNumber value={m.memPct} format={(v) => `${Math.round(v)}%`} />
                        ) : (
                          '—'
                        )}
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
                  <span>{t('nodes.upPrefix', { uptime: m.uptime })}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : view === 'rows' ? (
        /* VIEW 2: Full-width Balanced Mist Glass Rows */
        <div className="space-y-2.5">
          {displayItems.map((node, index) => {
            const m = getNodeMetrics(node);
            const selected = editingNodeId === node.id;
            const isDragging = draggingId === node.id;
            const handlers = getItemHandlers(node.id, index, () => openNode(node.id, 'overview'));
            return (
              <div
                key={node.id}
                ref={registerItem(node.id)}
                role="button"
                tabIndex={0}
                {...handlers}
                style={
                  isDragging
                    ? { transform: `translate3d(0, ${dragOffset.y}px, 0)` }
                    : undefined
                }
                className={`group rounded-2xl border px-5 py-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${
                  isDragging
                    ? 'relative z-30 cursor-grabbing select-none border-indigo-400/55 bg-[#1c202c] shadow-[0_16px_38px_rgba(0,0,0,0.58)]'
                    : selected
                      ? 'cursor-pointer border-indigo-400/50 bg-[#1b1f2b] transition-all duration-150'
                      : 'cursor-pointer border-white/[0.06] bg-[#171a21] transition-all duration-150 hover:border-indigo-400/35 hover:bg-[#1a1e27]'
                }`}
              >
                <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-[minmax(210px,1.7fr)_minmax(88px,0.7fr)_minmax(180px,1.35fr)_minmax(156px,1.15fr)_minmax(96px,0.75fr)_auto] lg:gap-6">
                  {/* 1. Identity: status, flag, name, profile · version */}
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {renderDragHandle(node.id, isDragging)}
                      <StatusDot status={node.status} glow={node.status === 'online'} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 truncate text-[14.5px] font-medium tracking-tight text-[#f4f5f8]">
                          <span className="truncate">
                            {m.flag ? `${m.flag} ` : ''}
                            {node.name}
                          </span>
                          <NodeGroupBadge
                            name={node.group_name}
                            color={node.group_color}
                            compact
                          />
                          {node.drifted && (
                            <span className="shrink-0 rounded-md border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                              {t('nodes.driftedBadge')}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 truncate text-xs text-[#7e8599] tabular-nums">
                          <span className="truncate text-[#98a0b4]">{m.profileName}</span>
                          {m.version !== '—' && (
                            <>
                              <span className="text-[#4b5263]">·</span>
                              <span className="shrink-0 text-[#697084]">{m.version}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="lg:hidden">{renderNodeMenu(node)}</div>
                  </div>

                  {/* Metrics strip: responsive 2x2 / 4-col on small screens, flat grid columns on desktop */}
                  <div className="grid grid-cols-2 gap-x-5 gap-y-3 border-t border-white/[0.05] pt-3 sm:grid-cols-4 lg:contents lg:border-t-0 lg:pt-0">
                    {/* 2. Streams */}
                    <div className="min-w-0 tabular-nums">
                      <div className="text-[11px] text-[#697084]">{t('nodes.streamsPool')}</div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <AnimatedNumber
                          value={m.streams}
                          className="text-sm font-medium text-[#f3f4f6]"
                        />
                        {(m.poolWaiters > 0 || m.poolConns > 0) && (
                          <span
                            className={`text-[11px] ${
                              m.poolWaiters > 0 ? 'text-amber-300' : 'text-[#697084]'
                            }`}
                          >
                            {m.poolWaiters > 0 ? `+${m.poolWaiters}w` : `${m.poolConns}c`}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 3. Speed */}
                    <div className="min-w-0 tabular-nums">
                      <div className="text-[11px] text-[#697084]">{t('home.traffic')}</div>
                      <div className="mt-1 flex items-center gap-2.5 whitespace-nowrap text-[13px] text-[#dce0ea]">
                        <span>
                          <span className="text-emerald-400/90">↓</span>
                          <AnimatedNumber value={m.bpsIn} format={formatSpeed} />
                        </span>
                        <span>
                          <span className="text-indigo-400/90">↑</span>
                          <AnimatedNumber value={m.bpsOut} format={formatSpeed} />
                        </span>
                      </div>
                    </div>

                    {/* 4. CPU & RAM dual bars */}
                    <div className="grid min-w-0 grid-cols-2 gap-3 tabular-nums">
                      <div className="min-w-0">
                        <div className="flex items-baseline justify-between gap-1 text-[11px]">
                          <span className="text-[#697084]">CPU</span>
                          <span className="font-medium text-[#dce0ea]">
                            {m.cpu != null ? (
                              <AnimatedNumber value={m.cpu} format={(v) => `${Math.round(v)}%`} />
                            ) : (
                              '—'
                            )}
                          </span>
                        </div>
                        <div className="mt-2">
                          <ProgressBar value={m.cpu ?? 0} color="indigo" />
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-baseline justify-between gap-1 text-[11px]">
                          <span className="text-[#697084]">RAM</span>
                          <span className="font-medium text-[#dce0ea]">
                            {m.memPct != null ? (
                              <AnimatedNumber value={m.memPct} format={(v) => `${Math.round(v)}%`} />
                            ) : (
                              '—'
                            )}
                          </span>
                        </div>
                        <div className="mt-2">
                          <ProgressBar value={m.memPct ?? 0} color="emerald" />
                        </div>
                      </div>
                    </div>

                    {/* 5. Uptime */}
                    <div className="min-w-0 tabular-nums">
                      <div className="text-[11px] text-[#697084]">{t('nodes.uptime')}</div>
                      <div className="mt-1 truncate text-[13px] text-[#c8cdd8]">{m.uptime}</div>
                    </div>
                  </div>

                  {/* 6. Sparkline + Overflow menu */}
                  <div className="hidden items-center justify-end gap-4 lg:flex">
                    <div title={t('home.traffic')}>
                      <Sparkline
                        data={m.sparkData}
                        color={node.status === 'online' ? '#818CF8' : '#FBBF24'}
                        width={84}
                        height={22}
                        zeroBaseline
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
              <tr className="border-b border-white/[0.06] text-xs font-medium text-[#7e8599]">
                <th className="px-5 py-3 font-medium">{t('nodes.colNode')}</th>
                <th className="px-5 py-3 font-medium">{t('nodes.colProfileVersion')}</th>
                <th className="px-5 py-3 text-right font-medium">{t('nodes.colStreamsPool')}</th>
                <th className="px-5 py-3 text-right font-medium">{t('nodes.colTraffic')}</th>
                <th className="px-5 py-3 font-medium">
                  <div className="ml-auto grid w-[96px] grid-cols-2 gap-2.5 text-center">
                    <span>CPU</span>
                    <span>RAM</span>
                  </div>
                </th>
                <th className="hidden px-5 py-3 text-right font-medium xl:table-cell">
                  {t('nodes.colTrend')}
                </th>
                <th className="px-5 py-3 text-right font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05] text-[13px] tabular-nums">
              {displayItems.map((node, index) => {
                const m = getNodeMetrics(node);
                const selected = editingNodeId === node.id;
                const isDragging = draggingId === node.id;
                const handlers = getItemHandlers(node.id, index, () => openNode(node.id, 'overview'));
                return (
                  <tr
                    key={node.id}
                    ref={registerItem(node.id)}
                    tabIndex={0}
                    {...handlers}
                    style={
                      isDragging
                        ? { transform: `translate3d(0, ${dragOffset.y}px, 0)` }
                        : undefined
                    }
                    className={`group focus:outline-none focus-visible:bg-indigo-500/[0.08] ${
                      isDragging
                        ? 'relative z-30 cursor-grabbing select-none bg-[#1d2230] shadow-[0_10px_28px_rgba(0,0,0,0.55)]'
                        : selected
                          ? 'cursor-pointer bg-indigo-500/[0.07] transition-colors hover:bg-white/[0.025]'
                          : 'cursor-pointer transition-colors hover:bg-white/[0.025]'
                    }`}
                  >
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-2.5">
                        {renderDragHandle(node.id, isDragging)}
                        <StatusDot status={node.status} glow={node.status === 'online'} />
                        <span className="font-medium text-[#f3f4f6]">
                          {m.flag ? `${m.flag} ` : ''}
                          {node.name}
                        </span>
                        <NodeGroupBadge name={node.group_name} color={node.group_color} compact />
                        {node.drifted && (
                          <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            {t('nodes.driftedBadge')}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="text-xs text-[#c8cdd8]">{m.profileName}</div>
                      <div className="mt-0.5 text-[11px] text-[#697084]">
                        {m.version} · {t('nodes.upPrefix', { uptime: m.uptime })}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="font-medium text-[#f3f4f6]">
                        <AnimatedNumber value={m.streams} />
                      </div>
                      {(m.poolWaiters > 0 || m.poolConns > 0) && (
                        <div
                          className={`mt-0.5 text-[11px] ${
                            m.poolWaiters > 0 ? 'text-amber-300' : 'text-[#697084]'
                          }`}
                        >
                          {m.poolWaiters > 0 ? `${m.poolWaiters} wait` : `${m.poolConns} conns`}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-right text-xs text-[#dce0ea]">
                      <span className="text-emerald-400/90">↓</span>
                      <AnimatedNumber value={m.bpsIn} format={formatSpeed} />{' '}
                      <span className="text-[#5c6378]">/</span>{' '}
                      <span className="text-indigo-400/90">↑</span>
                      <AnimatedNumber value={m.bpsOut} format={formatSpeed} />
                    </td>
                    <td className="px-5 py-3.5">
                      <CpuRamBars cpu={m.cpu} memPct={m.memPct} className="ml-auto w-[96px]" />
                    </td>
                    <td className="hidden px-5 py-3.5 text-right xl:table-cell">
                      <div className="inline-block" title={t('home.traffic')}>
                        <Sparkline
                          data={m.sparkData}
                          color={node.status === 'online' ? '#818CF8' : '#FBBF24'}
                          width={56}
                          height={16}
                          zeroBaseline
                        />
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-right">{renderNodeMenu(node)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {activeMenuNode &&
        rowMenuPos &&
        createPortal(
          <>
            <div className="fixed inset-0 z-[55]" onMouseDown={closeRowMenu} />
            <div
              role="menu"
              style={{
                position: 'fixed',
                left: rowMenuPos.left,
                ...(rowMenuPos.up
                  ? { bottom: window.innerHeight - rowMenuPos.top }
                  : { top: rowMenuPos.top }),
              }}
              className="animate-toast-enter z-[60] w-[204px] overflow-hidden rounded-2xl border border-white/[0.09] bg-[#181c25]/95 p-1.5 shadow-2xl shadow-black/75 backdrop-blur-xl"
            >
              <MenuBtn
                icon={<Pencil className="h-3.5 w-3.5" />}
                label={t('nodes.openNode')}
                onClick={() => openNode(activeMenuNode.id, 'overview')}
              />
              <MenuBtn
                icon={<Sliders className="h-3.5 w-3.5" />}
                label={t('nodes.configuration')}
                onClick={() => openNode(activeMenuNode.id, 'config')}
              />
              {onOpenStats && (
                <MenuBtn
                  icon={<BarChart3 className="h-3.5 w-3.5" />}
                  label={t('editNode.openStats')}
                  onClick={() => {
                    const targetId = activeMenuNode.id;
                    closeRowMenu();
                    onOpenStats(targetId);
                  }}
                />
              )}
              <div className="my-1 border-t border-white/[0.06]" />
              <MenuBtn
                icon={<Upload className="h-3.5 w-3.5" />}
                label={t('nodes.deployConfig')}
                onClick={async () => {
                  const target = activeMenuNode;
                  closeRowMenu();
                  try {
                    const res = await api.deployNode(target.id);
                    notify(
                      res.ok ? 'ok' : 'err',
                      res.ok
                        ? t('nodes.deployedRevision', { rev: res.revision_num, name: target.name })
                        : t('nodes.deployFailed', { name: target.name }),
                    );
                    await onRefresh();
                  } catch (err) {
                    notify('err', (err as Error).message);
                  }
                }}
              />
              <MenuBtn
                icon={<RotateCw className="h-3.5 w-3.5" />}
                label={t('nodes.reloadSigusr1')}
                onClick={async () => {
                  const target = activeMenuNode;
                  closeRowMenu();
                  try {
                    const res = await api.reloadNode(target.id);
                    notify(
                      res.ok ? 'ok' : 'err',
                      res.ok
                        ? t('nodes.reloadedNode', { name: target.name })
                        : (res.error ?? t('nodes.reloadFailed')),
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
                label={t('common.delete')}
                onClick={() => {
                  const target = activeMenuNode;
                  closeRowMenu();
                  onConfirm({
                    title: t('nodes.deleteConfirmTitle', { name: target.name }),
                    description: t('nodes.deleteConfirmDesc'),
                    confirmLabel: t('common.delete'),
                    danger: true,
                    onConfirm: async () => {
                      await api.deleteNode(target.id);
                      await onRefresh();
                      notify('ok', t('nodes.deletedNode', { name: target.name }));
                    },
                  });
                }}
              />
            </div>
          </>,
          document.body,
        )}

      <CreateNodeModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        templates={templates}
        globalVars={globalVars}
        nodeGroups={nodeGroups}
        defaultGroupId={activeFilterGroup?.id ?? ''}
        onCreated={onRefresh}
        notify={notify}
      />

      <EditNodeModal
        node={editingNode}
        initialTab={drawerTab}
        templates={templates}
        files={files}
        certificates={certificates}
        globalVars={globalVars}
        nodeGroups={nodeGroups}
        onClose={() => setEditingNodeId(null)}
        onOpenProfileEditor={(pid) => {
          setEditingNodeId(null);
          onOpenProfileEditor(pid);
        }}
        onOpenStats={
          onOpenStats
            ? (nid) => {
                setEditingNodeId(null);
                onOpenStats(nid);
              }
            : undefined
        }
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
  const { t } = useI18n();
  const { containerRef, pillRef, registerItem } = useLiquidPill<NodesView>(view);

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center gap-0.5 rounded-xl border border-white/[0.06] bg-[#171a21] p-1"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-lg bg-white/[0.09] opacity-0 will-change-transform"
      />
      {(
        [
          ['cards', LayoutGrid, t('nodes.viewCards')],
          ['rows', Rows3, t('nodes.viewRows')],
          ['table', Table2, t('nodes.viewTable')],
        ] as const
      ).map(([id, Icon, label]) => (
        <button
          key={id}
          ref={registerItem(id)}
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
