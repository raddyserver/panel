import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Info,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Save,
  Trash2,
  Unlock,
} from 'lucide-react';
import { api, type GlobalVarRow } from '../../api';
import { SECRET_VAR_MASK } from '../../cascade';
import { useI18n } from '../../i18n';
import {
  Drawer,
  SearchInput,
  btnGhostCls,
  btnPrimaryCls,
  copyText,
  formatRelativeTime,
  inputCls,
  type ConfirmOptions,
} from '../ui';

export function GlobalVarsModal({
  open,
  onClose,
  globalVars,
  initialVarKey = null,
  onClearInitialVar,
  onChanged,
  onConfirm,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  globalVars: GlobalVarRow[];
  initialVarKey?: string | null;
  onClearInitialVar?: () => void;
  onChanged: () => Promise<void>;
  onConfirm: (opts: ConfirmOptions) => void;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const { locale, t } = useI18n();
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [hadStoredSecret, setHadStoredSecret] = useState(false);

  const [keyInput, setKeyInput] = useState('');
  const [valueInput, setValueInput] = useState('');
  const [isSecret, setIsSecret] = useState(false);
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const [query, setQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const prevOpenRef = useRef(false);

  const resetForm = () => {
    setEditingKey(null);
    setHadStoredSecret(false);
    setKeyInput('');
    setValueInput('');
    setIsSecret(false);
    setDescription('');
  };

  const startEdit = (gv: GlobalVarRow) => {
    setEditingKey(gv.key);
    setHadStoredSecret(gv.is_secret);
    setKeyInput(gv.key);
    setValueInput(gv.is_secret ? '' : gv.value);
    setIsSecret(gv.is_secret);
    setDescription(gv.description ?? '');
  };

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) return;
    if (initialVarKey) {
      const cleanInitial = initialVarKey.replace(/[{}]/g, '').trim();
      const found = globalVars.find((gv) => gv.key.trim() === cleanInitial);
      if (found) {
        startEdit(found);
      } else {
        resetForm();
        if (cleanInitial) setKeyInput(cleanInitial);
      }
      setQuery('');
      onClearInitialVar?.();
    } else if (justOpened) {
      resetForm();
      setQuery('');
    }
  }, [open, initialVarKey, globalVars, onClearInitialVar]);

  const trimmedKey = (editingKey ?? keyInput).trim();
  const keyValid =
    /^[a-zA-Z0-9_.-]{1,128}$/.test(trimmedKey) && !trimmedKey.startsWith('node.');
  const needsValue =
    (isSecret && !hadStoredSecret && valueInput.length === 0) ||
    (hadStoredSecret && !isSecret && valueInput.length === 0);
  const canSubmit = keyValid && !needsValue && !saving;

  const saveGlobalVar = async (): Promise<boolean> => {
    if (!canSubmit) return false;
    setSaving(true);
    try {
      const payload: {
        value?: string;
        is_secret: boolean;
        description: string;
      } = {
        is_secret: isSecret,
        description: description.trim(),
      };
      if (!(isSecret && hadStoredSecret && valueInput.length === 0)) {
        payload.value = valueInput;
      }
      const saved = await api.upsertGlobalVar(trimmedKey, payload);
      await onChanged();
      resetForm();
      notify('ok', t('gvars.savedToast', { key: saved.key }));
      return true;
    } catch (err) {
      notify('err', (err as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveGlobalVar();
  };

  const handleDoneClick = async () => {
    const hasDraft =
      editingKey !== null ||
      trimmedKey.length > 0 ||
      valueInput.length > 0 ||
      description.trim().length > 0;
    if (!hasDraft) {
      onClose();
      return;
    }
    if (canSubmit) {
      const ok = await saveGlobalVar();
      if (ok) onClose();
      return;
    }
    notify('err', !keyValid ? t('gvars.keyInvalidHint') : t('gvars.valueRequiredHint'));
  };

  const handleDelete = (gv: GlobalVarRow) => {
    onConfirm({
      title: t('gvars.deleteTitle', { key: gv.key }),
      description: t('gvars.deleteDesc', { key: gv.key }),
      confirmLabel: t('common.delete'),
      danger: true,
      onConfirm: async () => {
        await api.deleteGlobalVar(gv.key);
        if (editingKey === gv.key) resetForm();
        await onChanged();
        notify('ok', t('gvars.deletedToast', { key: gv.key }));
      },
    });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return globalVars;
    const tokens = q.split(/\s+/).filter(Boolean);
    return globalVars.filter((gv) => {
      const haystack = [
        gv.key,
        gv.description ?? '',
        gv.is_secret ? '' : gv.value,
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [globalVars, query]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="md"
      title={t('gvars.title')}
      subtitle={t('gvars.subtitle')}
      headerLeading={
        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-sky-400/20 bg-sky-500/12 text-sky-300">
          <Globe className="h-4 w-4" />
        </span>
      }
      footer={
        <div className="flex w-full justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleDoneClick()}
            className={btnGhostCls}
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{t('common.done')}</span>
          </button>
        </div>
      }
    >
      <div className="animate-page-enter space-y-4 text-xs">
        {/* 1. Cascade & Auto-Drift Info Banner */}
        <div className="flex items-start gap-2.5 rounded-2xl border border-sky-400/20 bg-sky-500/[0.06] p-3.5 text-[11.5px] leading-relaxed text-sky-100/90">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />
          <span>{t('gvars.cascadeBanner')}</span>
        </div>

        {/* 2. Create / Edit Global Variable Form */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-3.5 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[#eceef2]">
              <Globe className="h-3.5 w-3.5 text-sky-300" />
              <span>
                {editingKey
                  ? t('gvars.editTitle', { key: editingKey })
                  : t('gvars.createTitle')}
              </span>
            </div>
            {editingKey && (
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
                {t('gvars.keyLabel')}
              </label>
              <input
                value={keyInput}
                disabled={editingKey !== null}
                onChange={(e) => setKeyInput(e.target.value.replace(/[{}]/g, ''))}
                placeholder={t('gvars.keyPlaceholder')}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                className={`${inputCls} code-font ${editingKey !== null ? 'opacity-65' : ''}`}
              />
              {trimmedKey.length > 0 && !keyValid && (
                <p className="mt-1 text-[10.5px] text-rose-300">{t('gvars.keyInvalidHint')}</p>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] text-[#7e8599]">
                {t('gvars.valueLabel')}
              </label>
              <input
                type={isSecret ? 'password' : 'text'}
                value={valueInput}
                onChange={(e) => setValueInput(e.target.value)}
                placeholder={
                  isSecret && hadStoredSecret
                    ? t('gvars.valueKeepSecretPlaceholder')
                    : t('gvars.valuePlaceholder')
                }
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                autoComplete="off"
                className={`${inputCls} code-font`}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] text-[#7e8599]">
              {t('gvars.descLabel')}
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('gvars.descPlaceholder')}
              className={inputCls}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
            <button
              type="button"
              aria-pressed={isSecret}
              onClick={() => setIsSecret((prev) => !prev)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
                isSecret
                  ? 'border-amber-400/35 bg-amber-500/14 text-amber-200'
                  : 'border-white/[0.08] bg-[#0e1118] text-[#98a0b4] hover:border-white/[0.15] hover:text-white'
              }`}
            >
              {isSecret ? (
                <Lock className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Unlock className="h-3.5 w-3.5 text-[#7e8599]" />
              )}
              <span>{t('gvars.secretToggle')}</span>
            </button>

            <button type="submit" disabled={!canSubmit} className={btnPrimaryCls}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : editingKey ? (
                <Save className="h-3.5 w-3.5" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              <span>{editingKey ? t('gvars.saveBtn') : t('gvars.addBtn')}</span>
            </button>
          </div>

          {isSecret && (
            <p className="text-[11px] leading-relaxed text-[#7e8599]">
              {t('gvars.secretHint')}
            </p>
          )}
        </form>

        {/* 3. Cluster Variables List */}
        <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-[#11141c] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium text-[#eceef2]">
              <span>{t('gvars.listTitle')}</span>
              <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10.5px] text-[#8c93a6] tabular-nums">
                {globalVars.length}
              </span>
            </div>
            {globalVars.length > 0 && (
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder={t('gvars.searchPlaceholder')}
                className="w-full sm:w-56"
              />
            )}
          </div>

          {globalVars.length === 0 ? (
            <div className="rounded-xl border border-white/[0.05] bg-[#0e1118] px-4 py-6 text-center text-xs text-[#6f7688]">
              {t('gvars.empty')}
            </div>
          ) : filtered.length === 0 ? (
            <div className="rounded-xl border border-white/[0.05] bg-[#0e1118] px-4 py-6 text-center text-xs text-[#6f7688]">
              {t('common.nothingFound')}
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((gv) => {
                const copied = copiedKey === gv.key;
                const activeEdit = editingKey === gv.key;
                return (
                  <div
                    key={gv.key}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                      activeEdit
                        ? 'border-sky-400/35 bg-sky-500/[0.07]'
                        : 'border-white/[0.06] bg-[#0e1118]'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (copyText(`{{${gv.key}}}`)) {
                              setCopiedKey(gv.key);
                              notify('ok', t('gvars.copiedChip', { key: gv.key }));
                              window.setTimeout(() => {
                                setCopiedKey((cur) => (cur === gv.key ? null : cur));
                              }, 1400);
                            }
                          }}
                          className="code-font inline-flex items-center gap-1.5 rounded-lg border border-sky-400/25 bg-sky-500/10 px-2 py-0.5 text-[11.5px] font-medium text-sky-200 transition-colors hover:bg-sky-500/20"
                        >
                          <span>{`{{${gv.key}}}`}</span>
                          {copied ? (
                            <Check className="h-3 w-3 text-emerald-300" />
                          ) : (
                            <Copy className="h-3 w-3 opacity-65" />
                          )}
                        </button>

                        {gv.is_secret ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/25 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-200">
                            <Lock className="h-2.5 w-2.5" />
                            <span>{SECRET_VAR_MASK}</span>
                          </span>
                        ) : (
                          <span
                            title={gv.value}
                            className="code-font max-w-[240px] truncate text-[11.5px] text-[#d8dce6]"
                          >
                            = {gv.value || '""'}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#6f7688]">
                        {gv.description && (
                          <span className="truncate text-[#8b93a7]">{gv.description}</span>
                        )}
                        {gv.description && <span>·</span>}
                        <span>{formatRelativeTime(gv.updated_at, locale)}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        title={t('common.edit')}
                        onClick={() => startEdit(gv)}
                        className="rounded-lg p-1.5 text-[#8b93a7] transition-colors hover:bg-white/[0.07] hover:text-white"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title={t('common.delete')}
                        onClick={() => handleDelete(gv)}
                        className="rounded-lg p-1.5 text-[#8b93a7] transition-colors hover:bg-rose-500/14 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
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
