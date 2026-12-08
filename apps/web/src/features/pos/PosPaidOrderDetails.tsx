'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAuth } from '@/features/auth/auth-provider';
import { canViewKitchenTv, kitchenTypeLabels } from '@/features/kitchen/kitchen-queue';
import { ServeOrderButton } from '@/features/kitchen/ServeOrderButton';
import { PosAutomaticNotice } from './PosAutomaticNotice';
import { apiFetch } from '@/lib/api';
import { formatMoney } from '@/lib/money-format';

const money = z.union([z.number(), z.string().regex(/^\d+(?:\.\d{1,2})?$/)])
  .transform(Number).pipe(z.number().finite().nonnegative());
const paidOrderSchema = z.object({
  id: z.string().min(1), number: z.string(), status: z.literal('PAID'),
  type: z.enum(['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY']),
  revision: z.number().int().nonnegative(), servedAt: z.string().datetime({ offset: true }).nullable(),
  table: z.object({ label: z.string() }).nullable(), notes: z.string().nullable(), subtotal: money,
  items: z.array(z.object({
    productId: z.string(), quantity: z.union([z.number(), z.string()]).transform(Number).pipe(z.number().positive().finite()),
    notes: z.string().nullable(), product: z.object({ name: z.string() }),
  })),
});

export function usePosPaidOrder(orderId: string | null) {
  const { user, loading } = useAuth();
  const canRead = !loading && canViewKitchenTv(user);
  const query = useQuery({
    queryKey: ['orders', orderId, 'paid-service', user?.sub ?? null],
    enabled: Boolean(orderId) && canRead,
    queryFn: async ({ signal }) => {
      if (!orderId) throw new Error('Comanda no seleccionada.');
      const result = paidOrderSchema.parse(await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}`, { signal, cache: 'no-store' }));
      if (result.id !== orderId) throw new Error('Respuesta de comanda incompatible.');
      return result;
    },
    retry: false, staleTime: 2000, refetchInterval: 4000,
  });
  return { canRead, query, order: canRead && !query.isError ? query.data : undefined };
}

export function PosPaidOrderDetails({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const { canRead, query, order } = usePosPaidOrder(orderId);
  const stale = now - query.dataUpdatedAt > 12000;
  return (
    <Card className="min-w-0 xl:sticky xl:top-24 xl:self-start" data-testid="pos-paid-order-details">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{order?.type === 'TAKEAWAY' || order?.type === 'COUNTER' ? 'Mostrador' : order?.number ?? 'Comanda pagada'}</h2>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>Volver</Button>
      </div>
      {!canRead ? <p role="alert" className="mt-4 text-sm text-danger">No tienes acceso a esta comanda.</p>
        : query.isError ? <div className="mt-4">
          <p role="alert" className="text-sm text-danger">No se pudo verificar la comanda pagada. Actualiza antes de servir.</p>
          <Button type="button" variant="secondary" disabled={query.isFetching} onClick={() => { void query.refetch(); }}>Actualizar</Button>
        </div> : !order ? <p role="status" className="mt-4 text-sm text-stone-600">Cargando comanda...</p> : <>
          <p className="mt-2 text-sm text-stone-600">{kitchenTypeLabels[order.type]}{order.table ? ` · ${order.table.label}` : ''} · Pagada</p>
          <ul className="mt-4 divide-y divide-stone-100">
            {order.items.map((item, index) => <li key={`${item.productId}:${index}`} className="py-3 text-sm">
              <p className="font-semibold">{item.quantity} {item.product.name}</p>
              {item.notes ? <p className="mt-1 whitespace-pre-wrap text-stone-600">{item.notes}</p> : null}
            </li>)}
          </ul>
          {order.notes ? <p className="mt-3 whitespace-pre-wrap text-sm text-stone-600">{order.notes}</p> : null}
          <p className="mt-4 text-base font-bold">Total: {formatMoney(order.subtotal)}</p>
          <p className="mt-2 text-sm text-stone-600">Solo lectura. El cobro y los productos no se modifican al servir.</p>
          {order.servedAt ? <p role="status" className="mt-4 font-semibold">Servida</p> : <div className="mt-4">
            <ServeOrderButton orderId={order.id} expectedRevision={order.revision} disabled={stale || query.isFetching} className="w-full font-bold" />
            {stale ? <p role="alert" className="mt-2 text-sm text-danger">El estado puede estar desactualizado. Actualiza antes de servir.</p> : null}
          </div>}
          {['TAKEAWAY', 'COUNTER', 'DELIVERY'].includes(order.type) ? <div className="mt-3">
            <PosAutomaticNotice orderId={order.id}
              disabled={stale || query.isFetching} />
          </div> : null}
        </>}
    </Card>
  );
}
