import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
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
    <div className="animate-page-enter space-y-4">
      <PageHeader
        title="Audit Log"
        description={`${filtered.length} event(s)`}
        actions={
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter events..."
              className={`${inputCls} py-1.5 pl-8 pr-7`}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        }
      />

      {filtered.length === 0 ? (
        <EmptyState
          title="No audit events"
          description="Configuration changes, deployments, and certificate rotations appear here."
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-[#222630] bg-[#15181f]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#222630] bg-[#12151b] text-[11px] text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Time</th>
                <th className="px-4 py-2.5 font-medium">Actor</th>
                <th className="px-4 py-2.5 font-medium">Action</th>
                <th className="px-4 py-2.5 font-medium">Target</th>
                <th className="px-4 py-2.5 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f232c]">
              {filtered.map((a) => {
                const pairs = Object.entries(a.details ?? {}).slice(0, 4);
                return (
                  <tr key={a.id} className="transition-colors hover:bg-[#191d26]">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-zinc-500 tabular-nums">
                      {new Date(a.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-300">{a.actor}</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-100">{a.action}</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-400">
                      {a.target_type}
                      <span className="text-zinc-600">:{a.target_id.slice(0, 8)}</span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-500">
                      {pairs.length === 0
                        ? '—'
                        : pairs
                            .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
                            .join(' · ')}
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
