'use client';

import { Button } from '@/components/ui/button';
import { kitchenTypeLabels } from './kitchen-queue';
import { ServeOrderButton } from './ServeOrderButton';
import { useKitchenTvQueue } from './useKitchenTvQueue';

export function PaidPendingServicePanel({ className = '' }: { className?: string } = {}) {
  const queue = useKitchenTvQueue();
  if (!queue.canRead) return null;
  const orders = queue.data?.filter((order) => order.status === 'PAID');
  const unavailable = queue.isError || queue.isStaleData;
  return (
    <section aria-label="Pagadas pendientes de servir" className={`rounded-2xl border border-stone-200 bg-white p-4 shadow-soft ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold">Pagadas pendientes de servir</h2>
        <Button variant="ghost" size="sm" disabled={queue.isFetching} onClick={() => { void queue.refetch(); }}>Actualizar</Button>
      </div>
      {unavailable ? <p role="alert" className="mt-3 text-sm font-semibold text-danger">
        No se pudo actualizar la cola. Los datos pueden estar desactualizados; actualiza antes de servir.
      </p> : null}
      {queue.data === undefined && !queue.isError ? <p role="status" className="mt-3 text-sm text-stone-600">Cargando comandas pagadas...</p> : null}
      {orders?.length === 0 && !unavailable ? <p className="mt-3 text-sm text-stone-600">Sin pagadas pendientes de servir.</p> : null}
      {orders?.length ? <ul className="mt-3 divide-y divide-stone-100">
        {orders?.map((order) => <li key={order.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="break-all text-sm font-bold text-ink">{order.number}</p>
            <p className="text-xs font-medium text-stone-600">{kitchenTypeLabels[order.type]}</p>
          </div>
          <ServeOrderButton orderId={order.id} expectedRevision={order.revision} disabled={unavailable} />
        </li>)}
      </ul> : null}
    </section>
  );
}
