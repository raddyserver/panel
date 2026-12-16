import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, X } from 'lucide-react';
import {
  api,
  type AuditRow,
  type AuthStatus,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from './api';
import { Sidebar, type NavRoute } from './components/Sidebar';
import { AuditPage } from './pages/AuditPage';
import { AuthScreen } from './pages/AuthScreen';
import { FilesPage } from './pages/FilesPage';
import { HomePage } from './pages/HomePage';
import { NodesMetricsPage } from './pages/NodesMetricsPage';
import { NodesPage } from './pages/NodesPage';
import { ProfileEditorPage } from './pages/ProfileEditorPage';
import { ProfilesPage } from './pages/ProfilesPage';

const ROUTE_TITLES: Record<NavRoute, string> = {
  home: 'Home',
  nodes: 'Nodes / Management',
  'nodes-metrics': 'Nodes / Metrics',
  profiles: 'Config Profiles',
  files: 'Managed Files',
  audit: 'Audit Log',
};

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [route, setRoute] = useState<NavRoute>('home');
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);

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

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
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

  if (!auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0b0f17] text-xs text-slate-500">
        Loading Raddy Panel...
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
    <div className="flex h-screen overflow-hidden bg-[#0b0f17] text-slate-100">
      <Sidebar
        route={route}
        onSelect={(next) => {
          setRoute(next);
          setEditingProfileId(null);
        }}
        nodesCount={nodes.length}
        onlineCount={onlineCount}
        profilesCount={templates.length}
        username={auth.username ?? 'admin'}
        version={auth.panel_version}
        onLogout={async () => {
          await api.logout();
          await refreshAuth();
        }}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.06] bg-[#0d121c]/80 px-6 backdrop-blur-md">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            {route === 'profiles' && editingProfile ? (
              <>
                <button
                  onClick={() => setEditingProfileId(null)}
                  className="hover:text-slate-100"
                >
                  Config Profiles
                </button>
                <span className="text-slate-600">/</span>
                <span className="text-slate-100">{editingProfile.name}</span>
              </>
            ) : (
              <span className="text-slate-200">{ROUTE_TITLES[route]}</span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <div className="hidden items-center gap-1.5 rounded-full bg-white/[0.03] px-2.5 py-1 text-[11px] text-slate-400 ring-1 ring-inset ring-white/[0.06] sm:flex">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              Live
            </div>
            <button
              onClick={() => void refreshAll(false)}
              title="Refresh"
              className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-slate-400 transition hover:bg-white/[0.07] hover:text-slate-100"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-[1360px]">
            {route === 'home' && dashboard && (
              <HomePage data={dashboard} nodes={nodes} templates={templates} files={files} />
            )}

            {route === 'nodes' && (
              <NodesPage
                dashboard={dashboard}
                nodes={nodes}
                templates={templates}
                files={files}
                onRefresh={() => refreshAll(true)}
                notify={notify}
              />
            )}

            {route === 'nodes-metrics' && <NodesMetricsPage nodes={nodes} />}

            {route === 'profiles' && !editingProfile && (
              <ProfilesPage
                templates={templates}
                nodes={nodes}
                onOpenEditor={(id) => setEditingProfileId(id)}
                onRefresh={() => refreshAll(true)}
                notify={notify}
              />
            )}

            {route === 'profiles' && editingProfile && (
              <ProfileEditorPage
                profile={editingProfile}
                nodes={nodes}
                files={files}
                onBack={() => setEditingProfileId(null)}
                onRefresh={() => refreshAll(true)}
                notify={notify}
              />
            )}

            {route === 'files' && (
              <FilesPage files={files} onRefresh={() => refreshAll(true)} notify={notify} />
            )}

            {route === 'audit' && <AuditPage audit={audit} />}
          </div>
        </main>
      </div>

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
    <div className="fixed bottom-5 right-5 z-50 max-w-md">
      <div
        className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-xs shadow-2xl shadow-black/60 backdrop-blur-md ${
          toast.kind === 'ok'
            ? 'border-emerald-500/30 bg-[#111c1c]/95 text-emerald-200'
            : 'border-rose-500/30 bg-[#1e1217]/95 text-rose-200'
        }`}
      >
        {toast.kind === 'ok' ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
        ) : (
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
        )}
        <span className="break-all">{toast.text}</span>
        <button onClick={onClose} className="ml-1 rounded p-0.5 opacity-70 hover:opacity-100">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
