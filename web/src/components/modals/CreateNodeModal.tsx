import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Loader2, Plus, RefreshCw, X } from 'lucide-react';
import { api, type NodeRow, type TemplateRow } from '../../api';
import {
  CopyBox,
  Drawer,
  StatusBadge,
  btnGhostCls,
  btnPrimaryCls,
  inputCls,
} from '../ui';

export function CreateNodeModal({
  open,
  onClose,
  templates,
  onCreated,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  templates: TemplateRow[];
  onCreated: () => Promise<void>;
  notify: (kind: 'ok' | 'err', text: string) => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(2222);
  const [templateId, setTemplateId] = useState('');
  const [varsList, setVarsList] = useState<Array<{ key: string; value: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);

  const [createdNode, setCreatedNode] = useState<NodeRow | null>(null);
  const [issuedEnv, setIssuedEnv] = useState<string>('');

  useEffect(() => {
    if (open) {
      setStep(1);
      setName('');
      setRegion('');
      setHost('');
      setPort(2222);
      const firstTpl = templates[0];
      setTemplateId(firstTpl?.id ?? '');
      setVarsList(
        firstTpl
          ? Object.entries(firstTpl.default_vars ?? {}).map(([key, v]) => ({
              key,
              value: typeof v === 'string' ? v : JSON.stringify(v),
            }))
          : [],
      );
      setCreatedNode(null);
      setIssuedEnv('');
    }
  }, [open, templates]);

  const checkNow = async (nodeId: string) => {
    setChecking(true);
    try {
      const updated = await api.pollNode(nodeId);
      setCreatedNode(updated);
      if (updated.status === 'online') await onCreated();
    } catch {
      // Agent not ready yet
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!open || step !== 2 || !createdNode) return;
    if (createdNode.status === 'online') return;
    const timer = setInterval(() => void checkNow(createdNode.id), 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, step, createdNode?.id, createdNode?.status]);

  const handleCreate = async () => {
    setBusy(true);
    try {
      const vars: Record<string, string> = {};
      for (const row of varsList) {
        if (row.key.trim()) vars[row.key.trim()] = row.value;
      }
      const res = await api.createNode({
        name: name.trim(),
        host: host.trim(),
        agent_port: Number(port),
        region: region.trim(),
        template_id: templateId || null,
        vars,
      });
      setCreatedNode(res.node);
      setIssuedEnv(res.agent_env_snippet);
      setStep(2);
      await onCreated();
      notify('ok', `Нода «${res.node.name}» создана`);
    } catch (e) {
      notify('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const formValid = name.trim().length > 0 && host.trim().length > 0 && port > 0 && port <= 65535;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      widthClass="max-w-[480px]"
      title="Добавить ноду"
      subtitle={`Шаг ${step} из 2 · ${step === 1 ? 'Параметры сервера и профиль' : 'Подключение raddy-agent'}`}
      footer={
        step === 1 ? (
          <>
            <button type="button" onClick={onClose} className={btnGhostCls}>
              Отмена
            </button>
            <button
              type="button"
              disabled={!formValid || busy}
              onClick={() => void handleCreate()}
              className={btnPrimaryCls}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busy ? 'Создание...' : 'Создать и получить ключ →'}
            </button>
          </>
        ) : (
          <>
            {createdNode && createdNode.status !== 'online' ? (
              <button
                type="button"
                disabled={checking}
                onClick={() => void checkNow(createdNode.id)}
                className={btnGhostCls}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
                Проверить сейчас
              </button>
            ) : (
              <button type="button" onClick={() => setStep(1)} className={btnGhostCls}>
                <ArrowLeft className="h-3.5 w-3.5" />
                Назад
              </button>
            )}
            <button type="button" onClick={onClose} className={btnPrimaryCls}>
              Готово
            </button>
          </>
        )
      }
    >
      {step === 1 ? (
        <div className="animate-page-enter space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">Имя ноды *</label>
              <input
                placeholder="de-edge-1"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">Регион</label>
              <input
                placeholder="DE"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-[11px] text-[#838a9c]">IP или домен *</label>
              <input
                placeholder="203.0.113.10"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className={`${inputCls} tabular-nums`}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#838a9c]">Порт агента</label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className={`${inputCls} tabular-nums`}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#838a9c]">Профиль конфига</label>
            <select
              value={templateId}
              onChange={(e) => {
                const nextId = e.target.value;
                setTemplateId(nextId);
                const tpl = templates.find((t) => t.id === nextId);
                if (tpl) {
                  setVarsList(
                    Object.entries(tpl.default_vars ?? {}).map(([k, v]) => ({
                      key: k,
                      value: typeof v === 'string' ? v : JSON.stringify(v),
                    })),
                  );
                }
              }}
              className={inputCls}
            >
              <option value="">Без профиля (назначить позже)</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.format === 'caddyfile' ? 'Raddyfile' : 'JSON'})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2 border-t border-white/[0.06] pt-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-[#838a9c]">Переменные ноды (необязательно)</span>
              <button
                type="button"
                onClick={() => setVarsList((prev) => [...prev, { key: '', value: '' }])}
                className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
              >
                <Plus className="h-3 w-3" />
                Добавить
              </button>
            </div>
            {varsList.length > 0 && (
              <div className="space-y-2">
                {varsList.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <input
                      placeholder="ключ"
                      value={row.key}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                        )
                      }
                      className={`${inputCls} max-w-[155px]`}
                    />
                    <input
                      placeholder="значение"
                      value={row.value}
                      onChange={(e) =>
                        setVarsList((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                        )
                      }
                      className={inputCls}
                    />
                    <button
                      type="button"
                      onClick={() => setVarsList((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded-lg p-1.5 text-[#6f7688] hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        createdNode && (
          <div className="animate-page-enter space-y-4">
            <div className="flex items-center justify-between rounded-2xl border border-white/[0.06] bg-[#12151c] px-4 py-3 text-xs">
              <div className="flex items-center gap-2.5">
                {createdNode.status === 'online' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                )}
                <span className="text-[#eceef2]">
                  {createdNode.status === 'online'
                    ? `Агент подключён (${createdNode.raddy_version ?? 'raddy'})`
                    : `Ожидание ответа агента (${createdNode.host}:${createdNode.agent_port})...`}
                </span>
              </div>
              <StatusBadge status={createdNode.status} />
            </div>

            <CopyBox
              label="/etc/raddy/agent.env (показывается один раз)"
              value={issuedEnv}
              onCopy={() => notify('ok', 'Скопирован agent.env')}
            />

            <p className="text-xs leading-relaxed text-[#7e8599]">
              Сохраните файл в <span className="text-[#d1d5db]">/etc/raddy/agent.env</span> (права
              0600) и запустите{' '}
              <span className="text-[#d1d5db]">systemctl enable --now raddy-agent</span>.
            </p>
          </div>
        )
      )}
    </Drawer>
  );
}
