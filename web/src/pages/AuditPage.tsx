import { useMemo, useState } from 'react';
import { History, Search } from 'lucide-react';
import type { AuditRow } from '../api';
import { EmptyState, PageHeader, inputCls } from '../components/ui';

export function AuditPage({ audit }: { audit: AuditRow[] }) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return audit;
    return audit.filter(
      (a) =>
        a.action.toLowerCase().includes(q) ||
        a.actor.toLowerCase().includes(q) ||
        a.target_type.toLowerCase().includes(q) ||
        JSON.stringify(a.details).toLowerCase().includes(q),
    );
  }, [audit, query]);

  return (
    <div className="space-y-4">
      <PageHeader
        icon={<History className="h-4 w-4" />}
        title="Audit Log"
        description={`${filtered.length} recorded control-plane event(s)`}
        actions={
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter events..."
              className={`${inputCls} py-1.5 pl-8 text-xs`}
            />
          </div>
        }
      />

      {filtered.length === 0 ? (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title="No audit events"
          description="Configuration changes, node deployments, and certificate rotations will appear here."
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.06] bg-[#121824]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.06] bg-white/[0.02] text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Actor</th>
                <th className="px-4 py-3 font-medium">Action</th>
                <th className="px-4 py-3 font-medium">Target</th>
                <th className="px-4 py-3 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filtered.map((a) => {
                const pairs = Object.entries(a.details ?? {}).slice(0, 4);
                return (
                  <tr key={a.id} className="hover:bg-white/[0.02]">
                    <td className="whitespace-nowrap px-4 py-3 text-slate-400 tabular-nums">
                      {new Date(a.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-200">{a.actor}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-md bg-sky-500/10 px-2 py-0.5 font-mono text-[11px] text-sky-300 ring-1 ring-inset ring-sky-500/20">
                        {a.action}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400">
                      {a.target_type}
                      <span className="text-slate-600">:{a.target_id.slice(0, 8)}</span>
                    </td>
                    <td className="px-4 py-3">
                      {pairs.length === 0 ? (
                        <span className="text-slate-600">—</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {pairs.map(([k, v]) => (
                            <span
                              key={k}
                              className="rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-slate-400"
                            >
                              {k}={typeof v === 'string' ? v : JSON.stringify(v)}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
