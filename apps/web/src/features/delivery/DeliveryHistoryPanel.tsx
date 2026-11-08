'use client';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBanner } from '@/components/ui/status-banner';
import { formatDeliveryHistoryMoney } from './delivery-history';
import { deliveryErrorMessage } from './delivery-workspace';
import type { useDeliveryHistory } from './useDeliveryHistory';

export function DeliveryHistoryPanel({ history }: { history: ReturnType<typeof useDeliveryHistory> }) {
  const { query, period, periodError, data, page } = history;
  return (
    <section aria-label="Historial de entregas realizadas" className="space-y-4">
      <div className="rounded-2xl border border-stone-200 bg-white p-4">
        <h2 className="text-lg font-extrabold text-ink">Mis entregas realizadas</h2>
        <p className="mt-1 text-xs text-stone-600">Período: {period.from} al {period.to}</p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="min-w-0 flex-1 text-sm font-bold text-ink">Desde
            <input type="date" value={period.from} max={period.to} onChange={event => history.setPeriod({ ...period, from: event.target.value })}
              className="mt-1 block min-h-11 w-full rounded-xl border border-stone-300 bg-white px-3 font-normal focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100" />
          </label>
          <label className="min-w-0 flex-1 text-sm font-bold text-ink">Hasta
            <input type="date" value={period.to} min={period.from} onChange={event => history.setPeriod({ ...period, to: event.target.value })}
              className="mt-1 block min-h-11 w-full rounded-xl border border-stone-300 bg-white px-3 font-normal focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100" />
          </label>
          <Button type="button" variant="secondary" onClick={() => history.setPeriod(null)}>Hoy</Button>
        </div>
        <p className="mt-3 text-xs text-stone-600">Hasta 366 días.</p>
      </div>

      {periodError ? <StatusBanner tone="warning" title="Revisa el período" description={periodError} /> : null}
      {query.isError ? <StatusBanner tone="danger" title="No pudimos actualizar el historial"
        description={deliveryErrorMessage(query.error)} action={<Button type="button" variant="secondary"
          disabled={query.isFetching} onClick={() => { void history.refresh(); }}>Reintentar consulta</Button>} /> : null}
      {!periodError && !query.isError && !data ? <div role="status" aria-live="polite">
        <p className="mb-2 text-sm text-stone-600">Cargando historial...</p>
        <Skeleton className="h-28 rounded-2xl" />
      </div> : null}

      {data && !query.isError && !periodError ? <>
        <div className="rounded-2xl border border-brand-200 bg-brand-50 p-4" aria-live="polite">
          <p className="text-sm font-bold text-ink">Importe de domicilios realizados</p>
          <p className="mt-2 break-words text-2xl font-extrabold tabular-nums text-ink">{formatDeliveryHistoryMoney(data.summary.deliveryFeeTotal)}</p>
          <p className="mt-2 text-sm text-stone-700">{data.summary.deliveredCount} entregas realizadas.</p>
          <p className="mt-2 text-xs leading-5 text-stone-600">Tarifas registradas; no equivale a liquidación.</p>
          {query.isFetching ? <p role="status" className="mt-2 text-xs text-stone-600">Actualizando historial...</p> : null}
        </div>
        {!data.items.length ? <div className="rounded-2xl border border-dashed border-stone-200 p-6 text-center">
          <h3 className="text-base font-extrabold text-ink">{data.total === 0 ? 'No hay entregas realizadas en este período' : 'No hay entregas en esta página'}</h3>
          <p className="mt-2 text-sm text-stone-600">{data.total === 0 ? 'Prueba con otro período.' : 'Vuelve a la página anterior.'}</p>
        </div> : <ol className="grid gap-3 md:grid-cols-2" aria-label="Comandas entregadas">
          {data.items.map(item => <li key={item.id} className="min-w-0 rounded-2xl border border-stone-200 bg-white p-4">
            <div className="flex flex-wrap justify-between gap-2">
              <h3 className="break-all font-extrabold text-ink">{item.number}</h3>
              <span className="text-xs font-bold text-stone-600">Entregada</span>
            </div>
            <p className="mt-2 text-sm text-stone-600"><time dateTime={item.deliveryDeliveredAt}>{new Date(item.deliveryDeliveredAt).toLocaleString('es-CO', {
              timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short',
            })}</time></p>
            <p className="mt-3 text-sm text-stone-600">Tarifa de domicilio <strong className="float-right ml-2 tabular-nums text-ink">{formatDeliveryHistoryMoney(item.deliveryFee)}</strong></p>
          </li>)}
        </ol>}
        <nav aria-label="Páginas del historial" className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="secondary" disabled={page <= 1 || query.isFetching}
            onClick={() => history.setPage(page - 1)}>Anterior</Button>
          <span className="text-sm tabular-nums text-stone-600">Página {page} de {Math.max(1, Math.ceil(data.total / data.pageSize))}</span>
          <Button type="button" variant="secondary" disabled={page * data.pageSize >= data.total || query.isFetching}
            onClick={() => history.setPage(page + 1)}>Siguiente</Button>
        </nav>
      </> : null}
    </section>
  );
}
