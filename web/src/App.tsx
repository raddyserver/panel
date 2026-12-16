import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import {
  api,
  type AuditRow,
  type AuthStatus,
  type DashboardData,
  type ManagedFileRow,
  type NodeRow,
  type TemplateRow,
} from './api';
import { TopNav, type NavRoute } from './components/TopNav';
import { AuditPage } from './pages/AuditPage';
import { AuthScreen } from './pages/AuthScreen';
import { FilesPage } from './pages/FilesPage';
import { HomePage } from './pages/HomePage';
import { NodesMetricsPage } from './pages/NodesMetricsPage';
import { NodesPage } from './pages/NodesPage';
import { ProfileEditorPage } from './pages/ProfileEditorPage';
import { ProfilesPage } from './pages/ProfilesPage';

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [route, setRoute] = useState<NavRoute>('nodes');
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
    const t = setTimeout(() => setToast(null), 4000);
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
      <div className="flex min-h-screen items-center justify-center bg-[#111418] text-xs text-zinc-500">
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

  return (
    <div className="min-h-screen bg-[#111418] text-zinc-100">
      <TopNav
        route={route}
        onSelect={(next) => {
          setRoute(next);
          setEditingProfileId(null);
        }}
        version={auth.panel_version}
        username={auth.username ?? 'admin'}
        refreshing={refreshing}
        onRefresh={() => void refreshAll(false)}
        onLogout={async () => {
          await api.logout();
          await refreshAuth();
        }}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
        {route === 'home' && dashboard && (
          <HomePage data={dashboard} nodes={nodes} templates={templates} files={files} />
        )}

        {route === 'nodes' && (
          <NodesPage
            dashboard={dashboard}
            nodes={nodes}
            templates={templates}
            files={files}
            onOpenProfileEditor={(pid) => {
              setRoute('profiles');
              setEditingProfileId(pid);
            }}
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
      </main>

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
        className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-xs shadow-2xl shadow-black/70 backdrop-blur-md ${
          toast.kind === 'ok'
            ? 'border-teal-500/30 bg-[#152020]/95 text-teal-200'
            : 'border-rose-500/30 bg-[#221519]/95 text-rose-200'
        }`}
      >
        {toast.kind === 'ok' ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-400" />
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
