import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  IS_DEMO_MODE,
  api,
  isUnauthorizedError,
  type AcmeProviderRow,
  type AuthStatus,
  type CertificateRow,
  type DashboardData,
  type GlobalVarRow,
  type ManagedFileRow,
  type NodeGroupRow,
  type NodeRow,
  type TemplateRow,
} from './api';
import { CommandPalette } from './components/CommandPalette';
import { ApiMcpModal } from './components/modals/ApiMcpModal';
import { GlobalVarsModal } from './components/modals/GlobalVarsModal';
import { NodeGroupsModal } from './components/modals/NodeGroupsModal';
import { TopNav, type NavRoute } from './components/TopNav';
import { ConfirmDialog, btnPrimaryCls, type ConfirmOptions } from './components/ui';
import { useI18n } from './i18n';
import { AuthScreen } from './pages/AuthScreen';
import { CertificatesPage } from './pages/CertificatesPage';
import { FilesPage } from './pages/FilesPage';
import { HomePage } from './pages/HomePage';
import { NodesPage } from './pages/NodesPage';
import { ProfilesPage } from './pages/ProfilesPage';
import { StatisticsPage } from './pages/StatisticsPage';

function parseRouteSegments(raw: string): { route: NavRoute; profileId: string | null } | null {
  const cleaned = raw.replace(/^#?\/+/, '').replace(/\/+$/, '');
  if (!cleaned) return null;
  const [seg, id] = cleaned.split('/');
  if (seg === 'home') return { route: 'home', profileId: null };
  if (seg === 'nodes') return { route: 'nodes', profileId: null };
  if (seg === 'stats') return { route: 'stats', profileId: null };
  if (seg === 'profiles') return { route: 'profiles', profileId: id || null };
  if (seg === 'files') return { route: 'files', profileId: null };
  if (seg === 'certs') return { route: 'certs', profileId: null };
  return null;
}

function parseHash(): { route: NavRoute; profileId: string | null } {
  const fromHash = parseRouteSegments(window.location.hash);
  if (fromHash) return fromHash;
  const fromPath = parseRouteSegments(window.location.pathname);
  if (fromPath) return fromPath;
  return { route: IS_DEMO_MODE ? 'home' : 'nodes', profileId: null };
}

function buildHash(route: NavRoute, profileId: string | null): string {
  if (route === 'home') return '#/home';
  if (route === 'stats') return '#/stats';
  if (route === 'profiles') return profileId ? `#/profiles/${profileId}` : '#/profiles';
  if (route === 'files') return '#/files';
  if (route === 'certs') return '#/certs';
  return '#/nodes';
}

export default function App() {
  const { t } = useI18n();
  const initial = parseHash();
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [route, setRoute] = useState<NavRoute>(initial.route);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(initial.profileId);

  const [pendingOpenNodeId, setPendingOpenNodeId] = useState<string | null>(null);
  const [pendingStatsNodeId, setPendingStatsNodeId] = useState<string | null>(null);
  const [pendingCreateNode, setPendingCreateNode] = useState(false);
  const [pendingOpenFileId, setPendingOpenFileId] = useState<string | null>(null);
  const [pendingOpenCertId, setPendingOpenCertId] = useState<string | null>(null);
  const [pendingOpenGroupId, setPendingOpenGroupId] = useState<string | null>(null);
  const [pendingOpenGlobalVarKey, setPendingOpenGlobalVarKey] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [apiMcpOpen, setApiMcpOpen] = useState(false);
  const [globalVarsOpen, setGlobalVarsOpen] = useState(false);
  const [nodeGroupsOpen, setNodeGroupsOpen] = useState(false);
  const [confirmOpts, setConfirmOpts] = useState<ConfirmOptions | null>(null);

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [nodes, setNodes] = useState<NodeRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [files, setFiles] = useState<ManagedFileRow[]>([]);
  const [certificates, setCertificates] = useState<CertificateRow[]>([]);
  const [acmeProviders, setAcmeProviders] = useState<AcmeProviderRow[]>([]);
  const [globalVars, setGlobalVars] = useState<GlobalVarRow[]>([]);
  const [nodeGroups, setNodeGroups] = useState<NodeGroupRow[]>([]);
  const hasIssuingCertRef = useRef(false);
  useEffect(() => {
    hasIssuingCertRef.current = certificates.some((c) => c.status === 'issuing');
  }, [certificates]);
  const [liveTick, setLiveTick] = useState(0);
  const liveInFlightRef = useRef(false);
  const nodeOrderEpochRef = useRef(0);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const notify = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
  }, []);

  const openNodeGroupsModal = useCallback((groupId?: string | null) => {
    setPendingOpenGroupId(groupId ?? null);
    setNodeGroupsOpen(true);
  }, []);

  const openGlobalVarsModal = useCallback((varKey?: string | null) => {
    setPendingOpenGlobalVarKey(varKey ?? null);
    setGlobalVarsOpen(true);
  }, []);

  const navigate = useCallback((nextRoute: NavRoute, nextProfileId: string | null = null) => {
    setRoute(nextRoute);
    setSelectedProfileId(nextProfileId);
    const nextHash = buildHash(nextRoute, nextProfileId);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHash();
      setRoute(parsed.route);
      setSelectedProfileId(parsed.profileId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!auth?.authenticated || auth.must_change_credentials) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [auth?.authenticated, auth?.must_change_credentials]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshAuth = useCallback(async () => {
    setAuthError(null);
    try {
      setAuth(await api.authStatus());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setAuthError(msg);
      notify('err', msg);
    }
  }, [notify]);

  const handleSessionExpired = useCallback(() => {
    setPaletteOpen(false);
    setApiMcpOpen(false);
    setGlobalVarsOpen(false);
    setNodeGroupsOpen(false);
    setConfirmOpts(null);
    setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev));
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [d, n, t, f, c, p, gv, ng] = await Promise.all([
        api.dashboard(),
        api.listNodes(),
        api.listTemplates(),
        api.listFiles(),
        api.listCertificates(),
        api.listAcmeProviders(),
        api.listGlobalVars(),
        api.listNodeGroups(),
      ]);
      setDashboard(d);
      setNodes(n);
      setTemplates(t);
      setFiles(f);
      setCertificates(c);
      setAcmeProviders(p);
      setGlobalVars(gv);
      setNodeGroups(ng);
      setLiveTick((v) => v + 1);
    } catch (e) {
      if (isUnauthorizedError(e)) {
        handleSessionExpired();
        return;
      }
      notify('err', (e as Error).message);
    }
  }, [handleSessionExpired, notify]);

  const refreshLive = useCallback(async () => {
    if (liveInFlightRef.current || document.hidden) return;
    liveInFlightRef.current = true;
    const orderEpochBefore = nodeOrderEpochRef.current;
    try {
      const [d, n, ng, gv, c] = await Promise.all([
        api.dashboard(),
        api.listNodes(),
        api.listNodeGroups(),
        api.listGlobalVars(),
        hasIssuingCertRef.current ? api.listCertificates() : Promise.resolve(null),
      ]);
      setDashboard(d);
      setNodes((curr) => {
        if (nodeOrderEpochRef.current === orderEpochBefore) return n;
        const byId = new Map(n.map((item) => [item.id, item]));
        const merged = curr.map((item) => byId.get(item.id) ?? item);
        for (const item of n) {
          if (!curr.some((c) => c.id === item.id)) merged.push(item);
        }
        return merged;
      });
      setNodeGroups(ng);
      setGlobalVars(gv);
      if (c) setCertificates(c);
      setLiveTick((v) => v + 1);
    } catch (e) {
      if (isUnauthorizedError(e)) {
        handleSessionExpired();
      }
      // ignore transient background poll errors
    } finally {
      liveInFlightRef.current = false;
    }
  }, [handleSessionExpired]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (auth?.authenticated && !auth.must_change_credentials) {
      void refreshAll();
      const id = setInterval(() => void refreshLive(), 5000);
      const onVisibility = () => {
        if (!document.hidden) void refreshLive();
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        clearInterval(id);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    }
  }, [auth?.authenticated, auth?.must_change_credentials, refreshAll, refreshLive]);

  const reorderByIds = <T extends { id: string }>(list: T[], ids: string[]): T[] => {
    const byId = new Map(list.map((item) => [item.id, item]));
    const next: T[] = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (item) {
        next.push(item);
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) next.push(rest);
    return next;
  };

  const reorderNodes = useCallback(
    async (ids: string[]) => {
      nodeOrderEpochRef.current += 1;
      let prev: NodeRow[] = [];
      setNodes((curr) => {
        prev = curr;
        return reorderByIds(curr, ids);
      });
      try {
        await api.reorderNodes(ids);
      } catch (e) {
        nodeOrderEpochRef.current += 1;
        setNodes(prev);
        notify('err', (e as Error).message);
      } finally {
        nodeOrderEpochRef.current += 1;
      }
    },
    [notify],
  );

  const reorderTemplates = useCallback(
    async (ids: string[]) => {
      let prev: TemplateRow[] = [];
      setTemplates((curr) => {
        prev = curr;
        return reorderByIds(curr, ids);
      });
      try {
        await api.reorderTemplates(ids);
      } catch (e) {
        setTemplates(prev);
        notify('err', (e as Error).message);
      }
    },
    [notify],
  );

  const reorderFiles = useCallback(
    async (ids: string[]) => {
      let prev: ManagedFileRow[] = [];
      setFiles((curr) => {
        prev = curr;
        return reorderByIds(curr, ids);
      });
      try {
        await api.reorderFiles(ids);
      } catch (e) {
        setFiles(prev);
        notify('err', (e as Error).message);
      }
    },
    [notify],
  );

  const openNodeById = useCallback(
    (nodeId: string) => {
      navigate('nodes');
      setPendingOpenNodeId(nodeId);
    },
    [navigate],
  );

  const openNodeStats = useCallback(
    (nodeId: string) => {
      setPendingStatsNodeId(nodeId);
      navigate('stats');
    },
    [navigate],
  );

  const openAddNode = useCallback(() => {
    navigate('nodes');
    setPendingCreateNode(true);
  }, [navigate]);

  const openFileById = useCallback(
    (fileId: string) => {
      navigate('files');
      setPendingOpenFileId(fileId);
    },
    [navigate],
  );

  const openCertById = useCallback(
    (certId: string) => {
      navigate('certs');
      setPendingOpenCertId(certId);
    },
    [navigate],
  );

  if (!auth) {
    return (
      <>
        <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#111318] px-4 text-center text-xs text-[#7e8599]">
          {authError ? (
            <div className="w-full max-w-sm space-y-3 rounded-2xl border border-white/[0.07] bg-[#171a21] p-5">
              <div className="text-sm font-medium text-white">{t('status.failed')}</div>
              <p className="break-words text-xs text-rose-200/90">{authError}</p>
              <button
                type="button"
                onClick={() => void refreshAuth()}
                className={btnPrimaryCls}
              >
                {t('nav.refresh')}
              </button>
            </div>
          ) : (
            t('common.loading')
          )}
        </div>
        {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
      </>
    );
  }

  if (!auth.authenticated || auth.must_change_credentials) {
    return (
      <>
        <AuthScreen
          needsSetup={auth.needs_setup}
          mustChangeCredentials={Boolean(auth.authenticated && auth.must_change_credentials)}
          currentUsername={auth.username}
          panelVersion={auth.panel_version}
          onSuccess={() => void refreshAuth()}
          onSignOut={() => {
            void api.logout().finally(() => void refreshAuth());
          }}
        />
        {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#111318] text-[#eceef2]">
      <TopNav
        route={route}
        onSelect={(next) => navigate(next, null)}
        version={auth.panel_version}
        username={auth.username ?? 'admin'}
        apiMcpOpen={apiMcpOpen}
        globalVarsOpen={globalVarsOpen}
        nodeGroupsOpen={nodeGroupsOpen}
        onOpenSearch={() => setPaletteOpen(true)}
        onOpenGlobalVars={() => openGlobalVarsModal(null)}
        onOpenNodeGroups={() => openNodeGroupsModal(null)}
        onOpenApiMcp={() => setApiMcpOpen(true)}
        onLogout={async () => {
          if (IS_DEMO_MODE) {
            notify('ok', t('nav.demoNotice'));
            return;
          }
          try {
            await api.logout();
            await refreshAuth();
          } catch (e) {
            notify('err', (e as Error).message);
          }
        }}
      />

      <main className="mx-auto max-w-[1280px] px-5 py-6 sm:px-8">
        {route === 'home' &&
          (dashboard ? (
            <HomePage
              data={dashboard}
              nodes={nodes}
              templates={templates}
              files={files}
              certificates={certificates}
              liveTick={liveTick}
              onNavigate={(r) => navigate(r)}
              onOpenNode={openNodeById}
              onAddNode={openAddNode}
              onRefresh={() => refreshAll()}
              onConfirm={setConfirmOpts}
              notify={notify}
            />
          ) : (
            <div className="flex min-h-[260px] items-center justify-center text-xs text-[#7e8599]">
              {t('common.loading')}
            </div>
          ))}

        {route === 'nodes' && (
          <NodesPage
            dashboard={dashboard}
            nodes={nodes}
            templates={templates}
            files={files}
            certificates={certificates}
            globalVars={globalVars}
            nodeGroups={nodeGroups}
            liveTick={liveTick}
            externalOpenNodeId={pendingOpenNodeId}
            externalOpenCreate={pendingCreateNode}
            onClearExternalNode={() => setPendingOpenNodeId(null)}
            onClearExternalCreate={() => setPendingCreateNode(false)}
            onOpenProfileEditor={(pid) => navigate('profiles', pid)}
            onOpenNodeGroups={() => openNodeGroupsModal(null)}
            onOpenStats={openNodeStats}
            onReorderNodes={reorderNodes}
            onRefresh={() => refreshAll()}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'stats' && (
          <StatisticsPage
            nodes={nodes}
            nodeGroups={nodeGroups}
            externalNodeId={pendingStatsNodeId}
            onClearExternalNodeId={() => setPendingStatsNodeId(null)}
            onOpenNode={openNodeById}
          />
        )}

        {route === 'profiles' && (
          <ProfilesPage
            templates={templates}
            nodes={nodes}
            files={files}
            globalVars={globalVars}
            nodeGroups={nodeGroups}
            selectedProfileId={selectedProfileId}
            onSelectProfile={(id) => navigate('profiles', id)}
            onReorderProfiles={reorderTemplates}
            onOpenNode={openNodeById}
            onOpenGlobalVars={(varKey) => openGlobalVarsModal(varKey ?? null)}
            onRefresh={() => refreshAll()}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'files' && (
          <FilesPage
            files={files}
            externalOpenFileId={pendingOpenFileId}
            onClearExternalFile={() => setPendingOpenFileId(null)}
            onReorderFiles={reorderFiles}
            onRefresh={() => refreshAll()}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'certs' && (
          <CertificatesPage
            certificates={certificates}
            providers={acmeProviders}
            nodes={nodes}
            externalOpenCertId={pendingOpenCertId}
            onClearExternalCert={() => setPendingOpenCertId(null)}
            onRefresh={() => refreshAll()}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        nodes={nodes}
        nodeGroups={nodeGroups}
        globalVars={globalVars}
        templates={templates}
        files={files}
        certificates={certificates}
        onNavigate={(r) => navigate(r)}
        onOpenNode={openNodeById}
        onOpenProfile={(pid) => navigate('profiles', pid)}
        onOpenFile={openFileById}
        onOpenCert={openCertById}
        onOpenGlobalVars={(varKey) => openGlobalVarsModal(varKey ?? null)}
        onOpenNodeGroups={(groupId) => openNodeGroupsModal(groupId ?? null)}
        onOpenApiMcp={() => setApiMcpOpen(true)}
      />

      <GlobalVarsModal
        open={globalVarsOpen}
        onClose={() => setGlobalVarsOpen(false)}
        globalVars={globalVars}
        initialVarKey={pendingOpenGlobalVarKey}
        onClearInitialVar={() => setPendingOpenGlobalVarKey(null)}
        onChanged={() => refreshAll()}
        onConfirm={setConfirmOpts}
        notify={notify}
      />

      <NodeGroupsModal
        open={nodeGroupsOpen}
        onClose={() => setNodeGroupsOpen(false)}
        groups={nodeGroups}
        initialGroupId={pendingOpenGroupId}
        onClearInitialGroup={() => setPendingOpenGroupId(null)}
        onChanged={() => refreshAll()}
        onConfirm={setConfirmOpts}
        notify={notify}
      />

      <ApiMcpModal
        open={apiMcpOpen}
        onClose={() => setApiMcpOpen(false)}
        onConfirm={setConfirmOpts}
        notify={notify}
      />

      <ConfirmDialog
        options={confirmOpts}
        onClose={() => setConfirmOpts(null)}
        onError={(err) => notify('err', err.message)}
      />

      {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
    </div>
  );
}

function Toast({
  toast,
  onClose,
}: {
  toast: { kind: 'ok' | 'err'; text: string };
  onClose: () => void;
}) {
  return (
    <div className="animate-toast-enter fixed top-20 right-6 z-[80] max-w-sm">
      <div
        className={`flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-xs shadow-2xl shadow-black/75 backdrop-blur-xl ${
          toast.kind === 'ok'
            ? 'border-white/[0.09] bg-[#1a1e28]/95 text-[#f3f4f6]'
            : 'border-rose-400/30 bg-[#23151a]/95 text-rose-200'
        }`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            toast.kind === 'ok' ? 'bg-emerald-400' : 'bg-rose-400'
          }`}
        />
        <span className="break-words">{toast.text}</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-1 text-[#7e8599] transition-colors hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
