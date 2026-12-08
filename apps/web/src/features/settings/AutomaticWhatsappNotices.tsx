'use client';

import { Fragment, useState } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetchSchema } from '@/lib/api';
import { approvalScopeLabel, approvalStatusLabel } from './transactional-whatsapp-approvals.contracts';
import { WhatsAppClosingGroupSelector } from './WhatsAppClosingGroupSelector';
import { noticePolicySchema, noticeReasonLabel, noticeServices, noticeSettingsSchema, noticeStatusLabels, type NoticePolicy } from './automatic-whatsapp-notices';

const endpoint = '/settings/whatsapp/automatic-notices';
const historicalSchema = z.array(z.object({
  id: z.string(), scope: z.string(), status: z.string(), failureClass: z.string().nullable(), createdAt: z.string(),
}));

const HISTORY_PAGE_SIZE = 5;

function HistoryPager({ count, page, onPage }: { count: number; page: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(count / HISTORY_PAGE_SIZE));
  if (!count) return null;
  const active = Math.min(page, pages - 1);
  return <nav aria-label="Paginación del historial" className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 px-3 py-2">
    <p role="status" className="text-xs text-stone-600">{active * HISTORY_PAGE_SIZE + 1}–{Math.min((active + 1) * HISTORY_PAGE_SIZE, count)} de {count}</p>
    <div className="flex gap-2">
      <Button type="button" variant="secondary" size="sm" className="!min-w-0" disabled={active === 0} onClick={() => onPage(active - 1)}>Anterior</Button>
      <Button type="button" variant="secondary" size="sm" className="!min-w-0" disabled={active + 1 >= pages} onClick={() => onPage(active + 1)}>Siguiente</Button>
    </div>
  </nav>;
}

function HistoricalNotices({ scope }: { scope: string }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const history = useQuery({
    queryKey: ['settings', 'whatsapp-historical-notices', scope], enabled: open, gcTime: 0,
    queryFn: ({ signal }) => apiFetchSchema('/settings/whatsapp/approvals/history', historicalSchema, { signal }),
  });
  const rows = history.data ?? [];
  const active = Math.min(page, Math.max(0, Math.ceil(rows.length / HISTORY_PAGE_SIZE) - 1));
  return <details className="rounded-xl border border-stone-200 px-3" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Historial de mensajes anteriores</summary>
    {history.isPending && open ? <p role="status">Consultando historial…</p> : null}
    {history.isError ? <p role="alert">El historial no está disponible.</p> : null}
    {history.data?.length === 0 ? <p className="text-sm">Sin mensajes anteriores.</p> : null}
    <ul className="divide-y divide-stone-200">
      {open && rows.slice(active * HISTORY_PAGE_SIZE, (active + 1) * HISTORY_PAGE_SIZE).map(row => <li key={row.id} className="py-2 text-sm">
        {approvalScopeLabel(row.scope)} · {row.failureClass === 'UNKNOWN_RESULT' ? 'Resultado desconocido' :
          row.status === 'SUCCEEDED' ? 'Procesado por el flujo anterior' : approvalStatusLabel(row.status)}
        {' · '}<time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString('es-CO')}</time>
      </li>)}
    </ul>
    {open ? <HistoryPager count={rows.length} page={active} onPage={setPage} /> : null}
  </details>;
}
const defaultPolicy: NoticePolicy = {
  schemaVersion: 1, revision: 0, accountId: '', paused: false, customerMode: 'VERIFIED_CONSENT', allowedCustomerIds: [],
  dailyLimit: 100, perDestinationDailyLimit: 5, remindersEnabled: false,
  enabled: { PURCHASE: false, PAYMENT: false, TAKEAWAY_SERVED: false, DELIVERY_KITCHEN_EXIT: false, CASH_CLOSED: false },
};

export function AutomaticWhatsappNotices({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const queryKey = ['settings', 'automatic-whatsapp-notices', scope];
  const client = useQueryClient();
  const query = useQuery({ queryKey, queryFn: ({ signal }) => apiFetchSchema(endpoint, noticeSettingsSchema, { signal }),
    refetchInterval: 5000, refetchIntervalInBackground: false, gcTime: 0 });
  const [draft, setDraft] = useState<NoticePolicy | null>(null);
  const [feedback, setFeedback] = useState('');
  const [historyPage, setHistoryPage] = useState(0);
  const current = draft ?? query.data?.policy ?? { ...defaultPolicy, accountId: query.data?.accounts[0]?.id ?? '' };
  const disabled = !canWrite || query.isError;
  const history = query.data?.history ?? [];
  const activeHistoryPage = Math.min(historyPage, Math.max(0, Math.ceil(history.length / HISTORY_PAGE_SIZE) - 1));
  const recent = history.slice(activeHistoryPage * HISTORY_PAGE_SIZE, (activeHistoryPage + 1) * HISTORY_PAGE_SIZE);
  const change = (value: Partial<NoticePolicy>) => {
    setFeedback('');
    setDraft({ ...current, ...value });
  };
  const save = useMutation({
    mutationFn: (value: NoticePolicy) => {
      const { schemaVersion: _schema, revision, ...policy } = value;
      return apiFetchSchema(endpoint, noticePolicySchema, {
        method: 'PATCH', body: JSON.stringify({ expectedRevision: revision, policy }),
      });
    },
    onSuccess: async policy => {
      client.setQueryData(queryKey, { ...query.data, policy });
      setDraft(null);
      setFeedback('Preferencias guardadas.');
      await client.invalidateQueries({ queryKey });
    },
    onError: () => setFeedback('No se pudo guardar. Actualiza la configuración antes de intentar de nuevo.'),
  });
  return <section className="space-y-4" aria-labelledby="automatic-whatsapp-heading">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="automatic-whatsapp-heading" className="text-base font-extrabold text-ink">Avisos automáticos del negocio</h3>
      <Badge tone={query.data?.state === 'READY' ? 'success' : 'warning'}>{query.data?.state === 'READY' ? 'Envío automático disponible' : query.data?.state === 'DISCONNECTED' ? 'WhatsApp desconectado' : query.data?.state === 'DISABLED' ? 'Avisos desactivados' : 'Canal pendiente de habilitación'}</Badge>
    </header>
    <p className="text-sm leading-5 text-stone-600">Los avisos se generan automáticamente al registrar una venta, servir un pedido o cerrar caja. No requieren aprobación individual.</p>
    {query.isPending ? <p role="status">Consultando preferencias…</p> : null}
    {query.isError ? <p role="alert" className="text-red-800">No se pudo consultar la configuración.</p> : null}
    {query.data && !query.isError ? <>
      <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (draft && !disabled && current.accountId && !save.isPending) save.mutate(current);
      }}>
        <fieldset disabled={disabled || save.isPending} className="space-y-4">
          <label className="block text-sm font-semibold">Cuenta de WhatsApp
            <select className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 px-3"
              value={current.accountId} onChange={event => change({ accountId: event.target.value })}>
              <option value="">Conecta una cuenta de WhatsApp</option>
              {query.data.accounts.map((account, index) => <option key={account.id} value={account.id}>WhatsApp vinculado {index + 1}</option>)}
            </select>
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(noticeServices) as (keyof typeof noticeServices)[]).map(service => (
              <Fragment key={service}>
                <label className="flex min-h-11 items-center gap-3 rounded-lg border border-stone-200 px-3 text-sm">
                  <input type="checkbox" checked={current.enabled[service]} className="h-5 w-5 accent-brand-500"
                    onChange={event => change({ enabled: { ...current.enabled, [service]: event.target.checked } })} />
                  {noticeServices[service]}
                </label>
                {service === 'CASH_CLOSED' ? <div className="sm:col-span-2"><WhatsAppClosingGroupSelector available={query.data?.groupReady === true} /></div> : null}
              </Fragment>
            ))}
          </div>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" checked={current.paused} onChange={event => change({ paused: event.target.checked })} />
            Pausar todos los avisos automáticos
          </label>
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" checked={current.remindersEnabled} onChange={event => change({ remindersEnabled: event.target.checked })} />
            Permitir un recordatorio por pedido
          </label>
          {current.customerMode === 'ALLOWLIST' ? <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Está activa una lista específica de clientes. Puedes revisar el alcance en Configuración avanzada.</p> : null}
          <details className="rounded-xl border border-stone-200 px-3">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Configuración avanzada</summary>
            <div className="space-y-3 pb-3">
              <p className="text-xs leading-5 text-stone-600">Controles técnicos de destinatarios y volumen. No solicitan confirmación por mensaje. Los avisos respetan el teléfono registrado y el consentimiento de servicio del cliente.</p>
              <label className="block text-sm">Alcance de los avisos
                <select className="mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-stone-300 px-3" value={current.customerMode}
                  onChange={event => change({ customerMode: event.target.value === 'ALLOWLIST' ? 'ALLOWLIST' : 'VERIFIED_CONSENT' })}>
                  <option value="ALLOWLIST">Solo clientes de una lista específica</option>
                  <option value="VERIFIED_CONSENT">Operación habitual (clientes habilitados)</option>
                </select>
              </label>
              {current.customerMode === 'ALLOWLIST' ? <label className="block text-sm">IDs de clientes autorizados, separados por espacio
                <textarea className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 px-3 py-2"
                  defaultValue={current.allowedCustomerIds.join(' ')}
                  onChange={event => change({ allowedCustomerIds: event.target.value.trim().split(/\s+/).filter(Boolean) })} />
              </label> : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm">Límite diario del negocio
                  <input type="number" min={1} max={2000} className="mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-stone-300 px-3"
                    value={current.dailyLimit} onChange={event => change({ dailyLimit: Number(event.target.value) })} />
                </label>
                <label className="block text-sm">Límite diario por destinatario
                  <input type="number" min={1} max={100} className="mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-stone-300 px-3"
                    value={current.perDestinationDailyLimit} onChange={event => change({ perDestinationDailyLimit: Number(event.target.value) })} />
                </label>
              </div>
            </div>
          </details>
        </fieldset>
        {canWrite ? <Button type="submit" disabled={!draft || !current.accountId || save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar avisos'}</Button> : null}
        {feedback ? <p role={save.isError ? 'alert' : 'status'} className="text-sm">{feedback}</p> : null}
      </form>
      <section aria-label="Historial de avisos automáticos" className="overflow-hidden rounded-xl border border-stone-200">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-3 py-3">
          <div>
            <h4 className="font-semibold">Historial de avisos</h4>
            <p className="text-xs text-stone-600">Últimos avisos registrados · 5 por página</p>
          </div>
          <Button type="button" variant="ghost" size="sm" className="!min-w-0" disabled={query.isFetching} onClick={() => { setHistoryPage(0); void query.refetch(); }}>Actualizar</Button>
        </header>
        {history.length === 0 ? <p className="px-3 py-4 text-sm text-stone-600">Aún no hay avisos registrados.</p> : null}
        <ul className="divide-y divide-stone-200 px-3">
          {recent.map(row => <li key={row.key} className="space-y-1 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{noticeServices[row.event as keyof typeof noticeServices] ?? 'Recordatorio'}</span>
              <Badge tone={row.status === 'DELIVERED' ? 'success' : 'neutral'}>{row.event === 'CASH_CLOSED' && row.status === 'DELIVERED' ? 'Recibido por al menos un miembro' : row.status === 'ACCEPTED' ? 'Envío registrado · sin recibo' : noticeStatusLabels[row.status]}</Badge>
            </div>
            <time dateTime={row.occurredAt} className="text-stone-600">{new Date(row.occurredAt).toLocaleString('es-CO')}</time>
            {row.reason ? <p>{noticeReasonLabel(row.reason)}</p> : null}
          </li>)}
        </ul>
        <HistoryPager count={history.length} page={activeHistoryPage} onPage={setHistoryPage} />
        <p className="px-3 pb-3 text-xs text-stone-500">Consulta los últimos 100 avisos disponibles. La paginación no elimina registros.</p>
      </section>
      <HistoricalNotices scope={scope} />
    </> : null}
  </section>;
}
