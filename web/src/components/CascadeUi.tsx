import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Layers, Lock, Search, X } from 'lucide-react';
import type { EffectiveVarEntry, NodeGroupRow, VarLayerSource } from '../api';
import {
  SECRET_VAR_MASK,
  SOURCE_BADGE_STYLES,
  getGroupColorStyle,
  type PreviewEffectiveResult,
} from '../cascade';
import { useI18n, type TranslationKey } from '../i18n';
import { copyText } from './ui';

export function NodeGroupBadge({
  name,
  color,
  compact = false,
}: {
  name?: string | null;
  color?: string | null;
  compact?: boolean;
}) {
  if (!name) return null;
  const style = getGroupColorStyle(color);
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border font-medium ${style.badge} ${
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
      }`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`} />
      <span className="max-w-[120px] truncate">{name}</span>
    </span>
  );
}

export function NodeGroupDropdown({
  groups,
  value,
  onChange,
}: {
  groups: NodeGroupRow[];
  value: string;
  onChange: (nextGroupId: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const selected = groups.find((g) => g.id === value) ?? null;
  const selectedStyle = selected ? getGroupColorStyle(selected.color) : null;

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    if (groups.length > 0) {
      inputRef.current?.focus();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else {
      popRef.current?.focus();
      requestAnimationFrame(() => popRef.current?.focus());
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        requestAnimationFrame(() => triggerBtnRef.current?.focus());
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, groups.length]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    const tokens = q.split(/\s+/).filter(Boolean);
    return groups.filter((g) => {
      const haystack = [
        g.name,
        g.description ?? '',
        ...Object.keys(g.vars ?? {}),
        ...(g.secret_var_keys ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [groups, query]);

  const orderedOptionIds = useMemo(() => {
    const ids = filteredGroups.map((g) => g.id);
    return query.trim().length === 0 ? ['', ...ids] : ids;
  }, [filteredGroups, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (orderedOptionIds.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((cur) => (cur + 1) % orderedOptionIds.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((cur) => (cur - 1 + orderedOptionIds.length) % orderedOptionIds.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const targetId = orderedOptionIds[activeIdx];
      if (targetId !== undefined) {
        onChange(targetId);
        setOpen(false);
        requestAnimationFrame(() => triggerBtnRef.current?.focus());
      }
    }
  };

  return (
    <div
      className="relative"
      onKeyDown={(e) => {
        if (open) {
          handleKeyDown(e);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setOpen(true);
        }
      }}
    >
      <button
        ref={triggerBtnRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-all duration-150 ${
          open
            ? 'border-indigo-400/50 bg-[#0d1017] ring-2 ring-indigo-500/15'
            : 'border-white/[0.08] bg-[#0e1118] hover:border-white/[0.14] hover:bg-[#10141d]'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {selected && selectedStyle ? (
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${selectedStyle.dot}`} />
          ) : (
            <Layers className="h-3.5 w-3.5 shrink-0 text-[#697084]" />
          )}
          <span
            className={`truncate text-[13px] font-medium ${
              selected ? 'text-[#f3f4f6]' : 'text-[#7e8599]'
            }`}
          >
            {selected ? selected.name : t('cascade.ungrouped')}
          </span>
          {selected && (
            <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] text-[#98a0b4] tabular-nums">
              {Object.keys(selected.vars ?? {}).length + (selected.secret_var_keys?.length ?? 0)} vars
            </span>
          )}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-[#7e8599] transition-transform duration-200 ${
            open ? 'rotate-180 text-indigo-300' : ''
          }`}
        />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            ref={popRef}
            role="listbox"
            tabIndex={-1}
            aria-label={t('cascade.groupLabel')}
            className="animate-toast-enter absolute left-0 right-0 top-full z-40 mt-2 flex max-h-72 flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#181c26]/98 shadow-2xl shadow-black/75 backdrop-blur-xl focus:outline-none"
          >
            {groups.length > 0 && (
              <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-[#7e8599]" />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('stats.searchGroupsPlaceholder')}
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  autoComplete="off"
                  className="w-full min-w-0 bg-transparent text-xs text-white placeholder:text-[#6f7688] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      inputRef.current?.focus();
                    }}
                    className="rounded p-0.5 text-[#7e8599] hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-1.5">
              {query.trim().length === 0 && (
                <>
                  <button
                    type="button"
                    role="option"
                    aria-selected={value === ''}
                    onMouseEnter={() => setActiveIdx(0)}
                    onClick={() => {
                      onChange('');
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                      value === ''
                        ? 'bg-indigo-500/15 font-medium text-white'
                        : activeIdx === 0
                          ? 'bg-white/[0.06] text-white'
                          : 'text-[#8b93a7] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Layers className="h-3.5 w-3.5 text-[#697084]" />
                      <span>{t('cascade.ungrouped')}</span>
                    </span>
                    {value === '' && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
                  </button>

                  {filteredGroups.length > 0 && (
                    <div className="my-1 border-t border-white/[0.06]" />
                  )}
                </>
              )}

              {groups.length > 0 && filteredGroups.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-[#6f7688]">
                  {t('common.nothingFound')}
                </div>
              ) : (
                filteredGroups.map((g) => {
                  const optIdx = orderedOptionIds.indexOf(g.id);
                  const active = g.id === value;
                  const highlighted = activeIdx === optIdx;
                  const style = getGroupColorStyle(g.color);
                  const varTotal =
                    Object.keys(g.vars ?? {}).length + (g.secret_var_keys?.length ?? 0);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => {
                        if (optIdx >= 0) setActiveIdx(optIdx);
                      }}
                      onClick={() => {
                        onChange(g.id);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${
                        active
                          ? 'bg-indigo-500/15 text-white'
                          : highlighted
                            ? 'bg-white/[0.06] text-white'
                            : 'text-[#d1d5db] hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${style.dot}`} />
                          <span className="truncate text-xs font-medium">{g.name}</span>
                          {varTotal > 0 && (
                            <span className="shrink-0 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#8b93a7] tabular-nums">
                              {varTotal} vars
                            </span>
                          )}
                        </div>
                        {g.description && (
                          <div className="mt-0.5 truncate pl-5 text-[10.5px] text-[#7e8599]">
                            {g.description}
                          </div>
                        )}
                      </div>
                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-300" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function sourceLabelKey(source: VarLayerSource | 'unresolved'): TranslationKey {
  switch (source) {
    case 'global':
      return 'cascade.source.global';
    case 'profile':
      return 'cascade.source.profile';
    case 'group':
      return 'cascade.source.group';
    case 'node':
      return 'cascade.source.node';
    case 'builtin':
      return 'cascade.source.builtin';
    case 'unresolved':
      return 'cascade.source.unresolved';
  }
}

export function EffectiveVarsInspector({
  preview,
}: {
  preview: PreviewEffectiveResult;
}) {
  const { t } = useI18n();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const byKey = new Map<string, EffectiveVarEntry>(
    preview.variables.map((entry) => [entry.key, entry]),
  );

  // Build ordered list: all template placeholders first (resolved or unresolved),
  // followed by any explicit non-builtin group/node overrides so the user sees every active input.
  const rows: Array<
    | { kind: 'resolved'; entry: EffectiveVarEntry }
    | { kind: 'unresolved'; key: string }
  > = [];
  const seen = new Set<string>();

  for (const ph of preview.templatePlaceholders) {
    seen.add(ph);
    const resolved = byKey.get(ph);
    if (resolved) {
      rows.push({ kind: 'resolved', entry: resolved });
    } else {
      rows.push({ kind: 'unresolved', key: ph });
    }
  }

  for (const entry of preview.variables) {
    if (seen.has(entry.key)) continue;
    if (entry.source === 'group' || entry.source === 'node') {
      seen.add(entry.key);
      rows.push({ kind: 'resolved', entry });
    }
  }

  const handleCopy = (key: string) => {
    if (copyText(`{{${key}}}`)) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1400);
    }
  };

  return (
    <div className="space-y-2.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-[#eceef2]">
          <Layers className="h-3.5 w-3.5 text-indigo-300" />
          <span>{t('cascade.effectiveTitle')}</span>
          {rows.length > 0 && (
            <span className="text-[11px] font-normal text-[#697084] tabular-nums">
              {rows.length}
            </span>
          )}
        </div>
        <span className="text-[10.5px] text-[#6f7688]">{t('cascade.effectiveHint')}</span>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-xl border border-white/[0.04] bg-[#0e1118] px-3 py-2.5 text-[11.5px] text-[#6f7688]">
          {t('cascade.noPlaceholders')}
        </div>
      ) : (
        <div className="divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.06] bg-[#0e1118]">
          {rows.map((row) => {
            const key = row.kind === 'resolved' ? row.entry.key : row.key;
            const source: VarLayerSource | 'unresolved' =
              row.kind === 'resolved' ? row.entry.source : 'unresolved';
            const isSecret = row.kind === 'resolved' && row.entry.is_secret;
            const val =
              row.kind === 'resolved'
                ? isSecret
                  ? SECRET_VAR_MASK
                  : row.entry.value
                : '—';
            const overridden =
              row.kind === 'resolved' && row.entry.overridden_sources.length > 0
                ? row.entry.overridden_sources
                    .map((s) => t(sourceLabelKey(s)))
                    .join(', ')
                : null;
            const copied = copiedKey === key;

            return (
              <div
                key={key}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11.5px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(key)}
                    title={`{{${key}}}`}
                    className="code-font inline-flex items-center gap-1 rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-[#e5e8f0] transition-colors hover:bg-white/[0.1] hover:text-white"
                  >
                    <span>{`{{${key}}}`}</span>
                    {copied ? (
                      <Check className="h-2.5 w-2.5 text-emerald-300" />
                    ) : (
                      <Copy className="h-2.5 w-2.5 opacity-55" />
                    )}
                  </button>

                  {isSecret ? (
                    <span className="code-font inline-flex items-center gap-1 text-[11px] text-amber-200/90">
                      <Lock className="h-3 w-3 text-amber-300" />
                      <span>{SECRET_VAR_MASK}</span>
                    </span>
                  ) : (
                    <span
                      title={val}
                      className={`code-font max-w-[180px] truncate text-[11px] sm:max-w-[230px] ${
                        source === 'unresolved' ? 'text-amber-300/85' : 'text-[#98a0b4]'
                      }`}
                    >
                      {val || '""'}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {overridden && (
                    <span className="hidden text-[10px] text-[#697084] sm:inline">
                      {t('cascade.overrides', { layers: overridden })}
                    </span>
                  )}
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${SOURCE_BADGE_STYLES[source]}`}
                  >
                    {t(sourceLabelKey(source))}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
