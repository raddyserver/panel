import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  api,
  type AuditRow,
  type AuthStatus,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from './api';
import { CommandPalette } from './components/CommandPalette';
import { TopNav, type NavRoute } from './components/TopNav';
import { ConfirmDialog, type ConfirmOptions } from './components/ui';
import { AuditPage } from './pages/AuditPage';
import { AuthScreen } from './pages/AuthScreen';
import { FilesPage } from './pages/FilesPage';
import { HomePage } from './pages/HomePage';
import { NodesMetricsPage } from './pages/NodesMetricsPage';
import { NodesPage } from './pages/NodesPage';
import { ProfileEditorPage } from './pages/ProfileEditorPage';
import { ProfilesPage } from './pages/ProfilesPage';

function parseHash(): { route: NavRoute; profileId: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [seg, id] = raw.split('/');
  if (seg === 'home') return { route: 'home', profileId: null };
  if (seg === 'metrics') return { route: 'nodes-metrics', profileId: null };
  if (seg === 'profiles') return { route: 'profiles', profileId: id || null };
  if (seg === 'files') return { route: 'files', profileId: null };
  if (seg === 'audit') return { route: 'audit', profileId: null };
  return { route: 'nodes', profileId: null };
}

function buildHash(route: NavRoute, profileId: string | null): string {
  if (route === 'home') return '#/home';
  if (route === 'nodes-metrics') return '#/metrics';
  if (route === 'profiles') return profileId ? `#/profiles/${profileId}` : '#/profiles';
  if (route === 'files') return '#/files';
  if (route === 'audit') return '#/audit';
  return '#/nodes';
}

export default function App() {
  const initial = parseHash();
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [route, setRoute] = useState<NavRoute>(initial.route);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(initial.profileId);

  const [pendingOpenNodeId, setPendingOpenNodeId] = useState<string | null>(null);
  const [pendingOpenFileId, setPendingOpenFileId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [confirmOpts, setConfirmOpts] = useState<ConfirmOptions | null>(null);

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [nodes, setNodes] = useState<NodeRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [files, setFiles] = useState<ManagedFileRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const notify = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
  }, []);

  const navigate = useCallback((nextRoute: NavRoute, nextProfileId: string | null = null) => {
    setRoute(nextRoute);
    setEditingProfileId(nextProfileId);
    const nextHash = buildHash(nextRoute, nextProfileId);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  // Sync browser back/forward buttons
  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHash();
      setRoute(parsed.route);
      setEditingProfileId(parsed.profileId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Global Cmd+K / Ctrl+K quick jump
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshAuth = useCallback(async () => {
    try {
      setAuth(await api.authStatus());
    } catch (e) {
      notify('err', String(e));
    }
  }, [notify]);

  const refreshAll = useCallback(
    async (silent = true) => {
      if (!silent) setRefreshing(true);
      try {
        const [d, n, t, f, a] = await Promise.all([
          api.dashboard(),
          api.listNodes(),
          api.listTemplates(),
          api.listFiles(),
          api.audit(),
        ]);
        setDashboard(d);
        setNodes(n);
        setTemplates(t);
        setFiles(f);
        setAudit(a);
      } catch (e) {
        notify('err', (e as Error).message);
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (auth?.authenticated) {
      void refreshAll(true);
      const id = setInterval(() => void refreshAll(true), 10000);
      return () => clearInterval(id);
    }
  }, [auth?.authenticated, refreshAll]);

  const openNodeById = useCallback(
    (nodeId: string) => {
      navigate('nodes');
      setPendingOpenNodeId(nodeId);
    },
    [navigate],
  );

  const openFileById = useCallback(
    (fileId: string) => {
      navigate('files');
      setPendingOpenFileId(fileId);
    },
    [navigate],
  );

  if (!auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0f1115] text-xs text-zinc-500">
        Loading...
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <>
        <AuthScreen
          needsSetup={auth.needs_setup}
          onSuccess={() => void refreshAuth()}
          notify={notify}
        />
        {toast && <Toast toast={toast} onClose={() => setToast(null)} />}
      </>
    );
  }

  const editingProfile = templates.find((t) => t.id === editingProfileId) ?? null;
  const onlineCount = nodes.filter((n) => n.status === 'online').length;

  return (
    <div className="min-h-screen bg-[#0f1115] text-[#e4e7ec]">
      <TopNav
        route={route}
        onSelect={(next) => navigate(next, null)}
        nodesCount={nodes.length}
        onlineCount={onlineCount}
        version={auth.panel_version}
        username={auth.username ?? 'admin'}
        refreshing={refreshing}
        onRefresh={() => void refreshAll(false)}
        onOpenSearch={() => setPaletteOpen(true)}
        onLogout={async () => {
          await api.logout();
          await refreshAuth();
        }}
      />

      <main className="mx-auto max-w-[1400px] px-4 py-5 sm:px-6">
        {route === 'home' && dashboard && (
          <HomePage
            data={dashboard}
            nodes={nodes}
            templates={templates}
            files={files}
            onNavigate={(r) => navigate(r)}
            onOpenNode={openNodeById}
          />
        )}

        {route === 'nodes' && (
          <NodesPage
            dashboard={dashboard}
            nodes={nodes}
            templates={templates}
            files={files}
            externalOpenNodeId={pendingOpenNodeId}
            onClearExternalNode={() => setPendingOpenNodeId(null)}
            onOpenProfileEditor={(pid) => navigate('profiles', pid)}
            onRefresh={() => refreshAll(true)}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'nodes-metrics' && (
          <NodesMetricsPage nodes={nodes} onOpenNode={openNodeById} />
        )}

        {route === 'profiles' && !editingProfile && (
          <ProfilesPage
            templates={templates}
            nodes={nodes}
            onOpenEditor={(id) => navigate('profiles', id)}
            onRefresh={() => refreshAll(true)}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'profiles' && editingProfile && (
          <ProfileEditorPage
            profile={editingProfile}
            nodes={nodes}
            files={files}
            onBack={() => navigate('profiles', null)}
            onRefresh={() => refreshAll(true)}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'files' && (
          <FilesPage
            files={files}
            externalOpenFileId={pendingOpenFileId}
            onClearExternalFile={() => setPendingOpenFileId(null)}
            onRefresh={() => refreshAll(true)}
            onConfirm={setConfirmOpts}
            notify={notify}
          />
        )}

        {route === 'audit' && <AuditPage audit={audit} />}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        nodes={nodes}
        templates={templates}
        files={files}
        onNavigate={(r) => navigate(r)}
        onOpenNode={openNodeById}
        onOpenProfile={(pid) => navigate('profiles', pid)}
        onOpenFile={openFileById}
      />

      <ConfirmDialog options={confirmOpts} onClose={() => setConfirmOpts(null)} />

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
    <div className="animate-toast-enter fixed bottom-4 right-4 z-[80] max-w-sm">
      <div
        className={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-xl shadow-black/70 ${
          toast.kind === 'ok'
            ? 'border-[#2c313d] bg-[#181b22] text-zinc-100'
            : 'border-rose-500/35 bg-[#201417] text-rose-200'
        }`}
      >
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            toast.kind === 'ok' ? 'bg-emerald-400' : 'bg-rose-400'
          }`}
        />
        <span className="break-all">{toast.text}</span>
        <button onClick={onClose} className="ml-1 text-zinc-500 hover:text-zinc-200">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
