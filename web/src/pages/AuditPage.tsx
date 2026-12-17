import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { AuditRow } from '../api';
import { EmptyState, PageHeader } from '../components/ui';

type AuditCategory = 'all' | 'deploy' | 'node' | 'template' | 'file';

export function AuditPage({ audit }: { audit: AuditRow[] }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<AuditCategory>('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return audit.filter((a) => {
      if (category === 'deploy' && !a.action.includes('deploy') && !a.action.includes('reload') && !a.action.includes('rollback')) {
        return false;
      }
      if (category === 'node' && a.target_type !== 'node') return false;
      if (category === 'template' && a.target_type !== 'template') return false;
      if (category === 'file' && a.target_type !== 'file') return false;
      if (!q) return true;
      return (
        a.action.toLowerCase().includes(q) ||
        a.actor.toLowerCase().includes(q) ||
        a.target_type.toLowerCase().includes(q) ||
        JSON.stringify(a.details).toLowerCase().includes(q)
      );
    });
  }, [audit, query, category]);

  return (
    <div className="animate-page-enter space-y-5">
      <PageHeader
        title="Аудит"
        description="История деплоев, изменений конфигов и операций на нодах"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex gap-0.5 rounded-xl border border-white/[0.06] bg-[#171a21] p-1 text-xs">
              {(
                [
                  ['all', 'Все'],
                  ['deploy', 'Деплои'],
                  ['node', 'Ноды'],
                  ['template', 'Профили'],
                  ['file', 'Файлы'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setCategory(k)}
                  className={`rounded-lg px-2.5 py-1 transition-colors ${
                    category === k
                      ? 'bg-white/[0.1] font-medium text-white'
                      : 'text-[#7e8599] hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative w-52">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#697084]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Фильтр событий..."
                className="w-full rounded-xl border border-white/[0.07] bg-[#171a21] py-1.5 pl-9 pr-7 text-xs text-[#eceef2] placeholder:text-[#697084] focus:border-indigo-400/45 focus:outline-none"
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
          </div>
        }
      />

      {filtered.length === 0 ? (
        <EmptyState
          title="Событий не найдено"
          description="Здесь отображаются изменения конфигураций, деплои, перезагрузки и перевыпуски ключей."
        />
      ) : (
        <div className="divide-y divide-white/[0.05] overflow-hidden rounded-2xl border border-white/[0.06] bg-[#171a21] text-xs">
          {filtered.map((a) => {
            const pairs = Object.entries(a.details ?? {}).slice(0, 4);
            const failed = a.details && (a.details.ok === false || Boolean(a.details.error));
            return (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-white/[0.02]"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                      failed ? 'bg-rose-400' : 'bg-emerald-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-[#f3f4f6]">
                      <span className="font-medium">{a.action}</span>
                      {pairs.length > 0 && (
                        <span className="ml-2 text-[#8b93a7]">
                          {pairs
                            .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#697084]">
                      {a.actor} · {a.target_type} ({a.target_id.slice(0, 8)})
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-[11px] tabular-nums">
                  <span className="rounded-lg bg-white/[0.04] px-2 py-0.5 text-[#98a0b4]">
                    {a.target_type}
                  </span>
                  <span className="text-[#697084]">{new Date(a.created_at).toLocaleString()}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
