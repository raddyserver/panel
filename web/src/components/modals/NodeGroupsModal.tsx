import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Save,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { api, type NodeGroupColor, type NodeGroupRow } from '../../api';
import {
  GROUP_COLOR_STYLES,
  NODE_GROUP_COLORS,
  SECRET_VAR_MASK,
  getGroupColorStyle,
} from '../../cascade';
import { useI18n } from '../../i18n';
import {
  Drawer,
  SearchInput,
  btnGhostCls,
  btnPrimaryCls,
  inputCls,
  type ConfirmOptions,
} from '../ui';

interface GroupVarDraftRow {
  id: string;
  key: string;
  value: string;
  isSecret: boolean;
  hadStoredSecret: boolean;
}

let draftSeq = 1;
const nextDraftId = () => `gvar-${draftSeq++}`;

export function NodeGroupsModal({
  open,
  onClose,
  groups,
  initialGroupId = null,
  onClearInitialGroup,
  onChanged,
  onConfirm,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  groups: NodeGroupRow[];
  initialGroupId?: string | null;
  onClearInitialGroup?: () => void;
  onChanged: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { t } = useI18n();
  const [editingGroup, setEditingGroup] = useState<NodeGroupRow | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState<NodeGroupColor>('indigo');
  const [description, setDescription] = useState('');
  const [varRows, setVarRows] = useState<GroupVarDraftRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [deployingId, setDeployingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const prevOpenRef = useRef(false);

  const resetForm = () => {
    setEditingGroup(null);
    setName('');
    setColor('indigo');
    setDescription('');
    setVarRows([]);
  };

  const startEdit = (g: NodeGroupRow) => {
    setEditingGroup(g);
    setName(g.name);
    setColor(
      NODE_GROUP_COLORS.includes(g.color as NodeGroupColor)
        ? (g.color as NodeGroupColor)
        : 'indigo',
    );
    setDescription(g.description ?? '');
    const rows: GroupVarDraftRow[] = [];
    for (const [k, v] of Object.entries(g.vars ?? {})) {
      rows.push({
        id: nextDraftId(),
        key: k,
        value: typeof v === 'string' ? v : String(v),
        isSecret: false,
        hadStoredSecret: false,
      });
    }
    for (const sk of g.secret_var_keys ?? []) {
      rows.push({
        id: nextDraftId(),
        key: sk,
        value: '',
        isSecret: true,
        hadStoredSecret: true,
      });
    }
    rows.sort((a, b) => a.key.localeCompare(b.key));
    setVarRows(rows);
  };

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) return;
    if (initialGroupId) {
      const found = groups.find((g) => g.id === initialGroupId);
      if (found) {
        startEdit(found);
      } else if (justOpened) {
        resetForm();
      }
      setQuery('');
      onClearInitialGroup?.();
    } else if (justOpened) {
      resetForm();
      setQuery('');
    }
  }, [open, initialGroupId, groups, onClearInitialGroup]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    const tokens = q.split(/\s+/).filter(Boolean);
    return groups.filter((g) => {
      const haystack = [
        g.name,
        g.description ?? '',
        ...Object.keys(g.vars ?? {}),
        ...Object.values(g.vars ?? {}).map(String),
        ...(g.secret_var_keys ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [groups, query]);

  const handleAddVarRow = () => {
    setVarRows((prev) => [
      ...prev,
      { id: nextDraftId(), key: '', value: '', isSecret: false, hadStoredSecret: false },
    ]);
  };

  const updateRow = (id: string, patch: Partial<GroupVarDraftRow>) => {
    setVarRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    setVarRows((prev) => prev.filter((r) => r.id !== id));
  };

  const canSave = name.trim().length > 0 && !saving;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    try {
      const vars: Record<string, string> = {};
      const secret_vars: Record<string, string | null> = {};
      const presentKeys = new Set<string>();

      for (const row of varRows) {
        const k = row.key.trim();
        if (!k) continue;
        presentKeys.add(k);
        if (row.isSecret) {
          if (row.value.length > 0) {
            secret_vars[k] = row.value;
          } else if (!row.hadStoredSecret) {
            throw new Error(`Value is required for secret group variable "${k}"`);
          }
        } else {
          if (row.hadStoredSecret && row.value.length === 0) {
            throw new Error(
              `Enter a new value to convert secret group variable "${k}" to plaintext`,
            );
          }
          vars[k] = row.value;
        }
      }

      if (editingGroup) {
        for (const oldSecretKey of editingGroup.secret_var_keys ?? []) {
          if (!presentKeys.has(oldSecretKey)) {
            secret_vars[oldSecretKey] = null;
          }
        }
        const saved = await api.updateNodeGroup(editingGroup.id, {
          name: name.trim(),
          color,
          description: description.trim(),
          vars,
          secret_vars,
        });
        await onChanged();
        resetForm();
        notify('ok', t('groups.savedToast', { name: saved.name }));
      } else {
        const createSecrets: Record<string, string> = {};
        for (const [k, v] of Object.entries(secret_vars)) {
          if (v !== null) createSecrets[k] = v;
        }
        const created = await api.createNodeGroup({
          name: name.trim(),
          color,
          description: description.trim(),
          vars,
          secret_vars: createSecrets,
        });
        await onChanged();
        resetForm();
        notify('ok', t('groups.savedToast', { name: created.name }));
      }
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeployGroup = async (g: NodeGroupRow) => {
    if (g.node_count === 0 || deployingId) return;
    setDeployingId(g.id);
    try {
      const res = await api.deployNodeGroup(g.id);
      await onChanged();
      notify(
        res.ok ? 'ok' : 'err',
        t('groups.deployDoneToast', {
          name: g.name,
          deployed: res.deployed,
          total: res.total,
        }),
      );
    } catch (err) {
      notify('err', (err as Error).message);
    } finally {
      setDeployingId(null);
    }
  };

  const handleDeleteGroup = (g: NodeGroupRow) => {
    onConfirm({
      title: t('groups.deleteTitle', { name: g.name }),
      description: t('groups.deleteDesc'),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteNodeGroup(g.id);
        if (editingGroup?.id === g.id) resetForm();
        await onChanged();
        notify('ok', t('groups.deletedToast', { name: g.name }));
      },
    });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="md"
      title={t('groups.title')}
      subtitle={t('groups.subtitle')}
      headerLeading={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/12 text-emerald-300">
          <Layers className="h-4 w-4" />
        </span>
      }
      footer={
        <div className="flex w-full justify-end">
          <button type="button" onClick={onClose} className={btnGhostCls}>
            {t('common.done')}
          </button>
        </div>
      }
    >
      <div className="animate-page-enter space-y-4 text-xs">
        {/* 1. Create / Edit Node Group Form */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[#eceef2]">
              <Layers className="h-3.5 w-3.5 text-emerald-300" />
              <span>
                {editingGroup
                  ? t('groups.editTitle', { name: editingGroup.name })
                  : t('groups.createTitle')}
              </span>
            </div>
            {editingGroup && (
              <button
                type="button"
                onClick={resetForm}
                className="rounded-lg px-2 py-1 text-[11px] text-[#8b93a7] transition-colors hover:bg-white/[0.06] hover:text-white"
              >
                {t('gvars.cancelEdit')}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('groups.nameLabel')}
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('groups.namePlaceholder')}
                spellCheck={false}
                className={inputCls}
              />
            </div>

            <div>
              <span className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('groups.colorLabel')}
              </span>
              <div className="flex h-[38px] items-center gap-2 rounded-xl border border-white/[0.07] bg-[#0e1118] px-3">
                {NODE_GROUP_COLORS.map((c) => {
                  const active = color === c;
                  const st = GROUP_COLOR_STYLES[c];
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-label={c}
                      aria-pressed={active}
                      onClick={() => setColor(c)}
                      className={`h-4 w-4 rounded-full transition-transform ${st.swatch} ${
                        active
                          ? 'scale-115 ring-2 ring-offset-2 ring-offset-[#0e1118]'
                          : 'opacity-65 hover:opacity-100'
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#7e8599]">
              {t('groups.descLabel')}
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('groups.descPlaceholder')}
              className={inputCls}
            />
          </div>

          {/* Group Variables Editor */}
          <div className="space-y-2.5 border-t border-white/[0.06] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-medium text-[#eceef2]">{t('groups.varsTitle')}</div>
                <p className="mt-0.5 text-[11px] text-[#7e8599]">{t('groups.varsHint')}</p>
              </div>
              <button
                type="button"
                onClick={handleAddVarRow}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/12 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/20 hover:text-indigo-200"
              >
                <Plus className="h-3 w-3" />
                <span>{t('groups.addVarBtn')}</span>
              </button>
            </div>

            {varRows.length > 0 && (
              <div className="space-y-2">
                {varRows.map((row) => (
                  <div
                    key={row.id}
                    className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto_auto] items-center gap-2"
                  >
                    <input
                      value={row.key}
                      onChange={(e) =>
                        updateRow(row.id, { key: e.target.value.replace(/[{}]/g, '') })
                      }
                      placeholder={t('groups.varKeyPlaceholder')}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      className={`${inputCls} code-font !h-8 !text-xs`}
                    />
                    <input
                      type={row.isSecret ? 'password' : 'text'}
                      value={row.value}
                      onChange={(e) => updateRow(row.id, { value: e.target.value })}
                      placeholder={
                        row.isSecret && row.hadStoredSecret
                          ? t('groups.varSecretKeepPlaceholder')
                          : t('groups.varValPlaceholder')
                      }
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      autoComplete="off"
                      className={`${inputCls} code-font !h-8 !text-xs`}
                    />
                    <button
                      type="button"
                      title={t('gvars.secretToggle')}
                      aria-pressed={row.isSecret}
                      onClick={() => updateRow(row.id, { isSecret: !row.isSecret })}
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                        row.isSecret
                          ? 'border-amber-400/35 bg-amber-500/14 text-amber-300'
                          : 'border-white/[0.07] bg-[#0e1118] text-[#7e8599] hover:text-white'
                      }`}
                    >
                      {row.isSecret ? (
                        <Lock className="h-3.5 w-3.5" />
                      ) : (
                        <Unlock className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      title={t('common.delete')}
                      onClick={() => removeRow(row.id)}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.07] bg-[#0e1118] text-[#7e8599] transition-colors hover:border-rose-400/30 hover:bg-rose-500/12 hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end border-t border-white/[0.06] pt-3">
            <button type="submit" disabled={!canSave} className={btnPrimaryCls}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : editingGroup ? (
                <Save className="h-3.5 w-3.5" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>{editingGroup ? t('common.save') : t('groups.createBtn')}</span>
            </button>
          </div>
        </form>

        {/* 2. Node Groups List */}
        <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[#eceef2]">
              <span>{t('groups.title')}</span>
              <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-[#8c93a6] tabular-nums">
                {groups.length}
              </span>
            </div>
            {groups.length > 0 && (
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder={t('groups.searchPlaceholder')}
                className="w-full sm:w-72"
              />
            )}
          </div>

          {groups.length === 0 ? (
            <div className="rounded-xl border border-white/[0.05] bg-[#0e1118] px-4 py-6 text-center text-xs text-[#6f7688]">
              {t('groups.empty')}
            </div>
          ) : filteredGroups.length === 0 ? (
            <div className="rounded-xl border border-white/[0.05] bg-[#0e1118] px-4 py-6 text-center text-xs text-[#6f7688]">
              {t('common.nothingFound')}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredGroups.map((g) => {
                const st = getGroupColorStyle(g.color);
                const plainEntries = Object.entries(g.vars ?? {});
                const secretKeys = g.secret_var_keys ?? [];
                const deploying = deployingId === g.id;
                const activeEdit = editingGroup?.id === g.id;

                return (
                  <div
                    key={g.id}
                    className={`space-y-2.5 rounded-xl border p-3.5 transition-colors ${
                      activeEdit
                        ? 'border-emerald-400/35 bg-emerald-500/[0.06]'
                        : 'border-white/[0.06] bg-[#0e1118]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-xs font-medium ${st.badge}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                          <span>{g.name}</span>
                        </span>
                        <span className="rounded-md bg-white/[0.05] px-2 py-0.5 text-[10.5px] text-[#98a0b4] tabular-nums">
                          {t('groups.nodesCount', { count: g.node_count })}
                        </span>
                        {g.drifted_count > 0 && (
                          <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-300 tabular-nums">
                            {t('groups.driftedCount', { count: g.drifted_count })}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={g.node_count === 0 || deployingId !== null}
                          onClick={() => void handleDeployGroup(g)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-400/25 bg-indigo-500/12 px-2.5 py-1 text-[11px] font-medium text-indigo-200 transition-colors hover:bg-indigo-500/20 disabled:opacity-40"
                        >
                          {deploying ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Upload className="h-3 w-3" />
                          )}
                          <span>
                            {deploying ? t('groups.deployingBtn') : t('groups.deployGroupBtn')}
                          </span>
                        </button>
                        <button
                          type="button"
                          title={t('common.edit')}
                          onClick={() => startEdit(g)}
                          className="rounded-lg p-1.5 text-[#8b93a7] transition-colors hover:bg-white/[0.07] hover:text-white"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title={t('common.delete')}
                          onClick={() => handleDeleteGroup(g)}
                          className="rounded-lg p-1.5 text-[#8b93a7] transition-colors hover:bg-rose-500/14 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {g.description && (
                      <p className="text-[11px] text-[#7e8599]">{g.description}</p>
                    )}

                    {(plainEntries.length > 0 || secretKeys.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {plainEntries.map(([k, v]) => (
                          <span
                            key={k}
                            className="code-font inline-flex max-w-[240px] items-center gap-1 truncate rounded-md border border-white/[0.06] bg-[#141822] px-2 py-0.5 text-[10.5px] text-[#c8cdd8]"
                          >
                            <span className="text-emerald-300/90">{k}</span>
                            <span className="text-[#697084]">=</span>
                            <span className="truncate">{String(v)}</span>
                          </span>
                        ))}
                        {secretKeys.map((sk) => (
                          <span
                            key={sk}
                            className="code-font inline-flex items-center gap-1 rounded-md border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10.5px] text-amber-200"
                          >
                            <Lock className="h-2.5 w-2.5" />
                            <span>{sk}</span>
                            <span className="opacity-70">({SECRET_VAR_MASK})</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}
