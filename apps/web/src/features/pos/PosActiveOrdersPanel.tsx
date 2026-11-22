'use client';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Search } from 'lucide-react';
import { formatDateTime } from '@/lib/format';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import type { KitchenTvOrder } from '@/features/kitchen/kitchen-queue';
import { getOrderTypeVisual, orderStatusLabels } from './pos.helpers';
import type { ActiveOrder, OrderStatus, PosPendingServiceOrder } from './pos.types';
import { filterPosOrders, getPosOrderCustomerLine, getPosOrderOperatorPresentation } from './pos-order-presentation';

const sofiaPaymentStatusLabels: Record<string, string> = {
  UNSELECTED: 'Pago sin seleccionar',
  CASH_ON_DELIVERY: 'Efectivo contra entrega',
  PENDING_MANUAL_VERIFICATION: 'Nequi por verificar',
  PENDING_ONLINE_PAYMENT: 'Online pendiente',
  PAID: 'Pagado',
  FAILED: 'Pago fallido',
  MANUAL_REVIEW: 'Revisión manual',
  CANCELLED: 'Pago cancelado',
};

function sofiaPaymentSummary(order: ActiveOrder) {
  const payment = order.whatsappDeliveryOrder;
  if (!payment) return 'Pago sin seleccionar';
  const statusLabel = sofiaPaymentStatusLabels[payment.paymentStatus] ?? payment.paymentStatus;
  const methodLabel =
    payment.paymentMethod === 'CASH'
      ? 'Efectivo'
      : payment.paymentMethod === 'NEQUI_MANUAL'
        ? 'Nequi manual'
        : payment.paymentMethod === 'ONLINE'
          ? 'Online futuro'
          : 'Sin método';
  return `${statusLabel} · ${methodLabel}`;
}

export function PosActiveOrdersPanel({
  orders,
  isLoading,
  activeOrderId,
  onSelectOrder,
  pendingServiceOrders = [],
  pendingOrderDetails = [],
  onSelectPaidOrder,
  serviceQueueUnavailable = false,
  search = '',
  onSearchChange,
}: {
  orders: ActiveOrder[] | undefined;
  isLoading: boolean;
  activeOrderId: string | null;
  onSelectOrder: (order: ActiveOrder) => void;
  pendingServiceOrders?: KitchenTvOrder[];
  pendingOrderDetails?: PosPendingServiceOrder[];
  onSelectPaidOrder?: (orderId: string) => void;
  serviceQueueUnavailable?: boolean;
  search?: string;
  onSearchChange?: (value: string) => void;
}) {
  const seen = new Set(orders?.map(order => order.id));
  const allPaidOrders = [...pendingOrderDetails, ...pendingServiceOrders].filter(order => {
    if (order.status !== 'PAID' || order.servedAt || seen.has(order.id)) return false;
    seen.add(order.id);
    return true;
  });
  const visibleOrders = filterPosOrders(orders, search);
  const paidOrders = filterPosOrders(allPaidOrders, search);
  const count = visibleOrders.length + paidOrders.length;
  return (
    <Card data-testid="pos-open-orders">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold lg:text-[1.12rem]">Pedidos abiertos</h2>
          <p className="mt-1 text-[13px] leading-6 text-stone-500">
            {count > 10
              ? 'Las comandas siguen disponibles con scroll interno.'
              : 'Retoma o cobra una comanda sin perder el contexto del POS.'}
          </p>
        </div>
        <Badge tone="default">{count}</Badge>
      </div>
      <div className="mt-4 space-y-2">
        <label htmlFor="pos-order-search" className="text-[12px] font-bold text-ink">Buscar comanda</label>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
          <Input id="pos-order-search" data-testid="pos-order-search" type="search" autoComplete="off"
            placeholder="Mesa, cliente o numero de comanda" value={search}
            onChange={event => onSearchChange?.(event.target.value)} className="h-12 pl-10" />
        </div>
      </div>
      {serviceQueueUnavailable ? <p role="alert" className="mt-3 text-sm font-semibold text-danger">
        No se pudo actualizar el estado de entrega de las comandas pagadas. Verifica la comanda antes de servir.
      </p> : null}

      <div className="hide-scrollbar mt-6 max-h-[54rem] overflow-y-auto pr-1">
        <div className="grid gap-3 lg:grid-cols-2">
          {isLoading
            ? Array.from({ length: 4 }).map((_, index) => (
                <Skeleton key={index} className="h-32 rounded-[1.5rem]" />
              ))
            : null}

          {!isLoading && count === 0 ? (
            <div className="lg:col-span-2">
              <EmptyState
                title={search.trim() ? 'No hay comandas que coincidan.' : 'No hay pedidos abiertos ahora.'}
                description={search.trim() ? 'Busca por mesa, cliente o numero de comanda.' : 'Aquí aparecerán para retomarlas o cobrarlas.'}
              />
            </div>
          ) : null}

          {visibleOrders.map((order) => (
            (() => {
              const isSofiaOrder =
                order.whatsappDeliveryOrder?.source === 'WHATSAPP_SOFIA' ||
                order.whatsappDeliveryOrder?.createdByAgentNameSnapshot === 'Sofía';
              return (
            <div key={order.id} className="relative min-w-0">
            <button
              type="button"
              className={`flex min-h-[9.5rem] w-full min-w-0 flex-col rounded-[1.5rem] border p-4 text-left transition  ${
                activeOrderId === order.id
                  ? isSofiaOrder
                    ? 'border-violet-400 bg-violet-50 shadow-[0_8px_24px_rgba(124,58,237,0.12)]'
                    : 'border-brand-400 bg-brand-50 shadow-[0_8px_24px_rgba(255,159,28,0.12)]'
                  : isSofiaOrder
                    ? 'border-violet-200 bg-violet-50/50 hover:border-violet-300 hover:shadow-[0_8px_24px_rgba(124,58,237,0.10)]'
                    : 'border-stone-200 bg-white hover:border-brand-300 hover:shadow-soft'
              }`}
              onClick={() => onSelectOrder(order)}
              data-testid={`order-card-${order.number.toLowerCase()}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={getOrderTypeVisual(order.type).pillClass}>
                      {getOrderTypeVisual(order.type).label}
                    </span>
                    {isSofiaOrder ? (
                      <span
                        className="rounded-full border border-violet-200 bg-violet-100 px-2 py-0.5 text-[10px] font-black uppercase tracking-[0.08em] text-violet-800"
                        data-testid="pos-sofia-order-chip"
                      >
                        Sofía
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 truncate text-[13px] font-bold text-ink">
                    {order.type === 'DINE_IN'
                      ? (order.customerName ? `${order.table?.label ?? 'Mesa'} · ${order.customerName}` : order.table?.label ?? 'Mesa sin asignar')
                      : getPosOrderCustomerLine(order)}
                  </p>
                  <p className="mt-1 truncate text-[11px] font-semibold text-stone-500">
                    {getPosOrderOperatorPresentation(order).text}
                  </p>
                  {isSofiaOrder ? (
                    <p className="mt-1 truncate text-[11px] font-semibold text-violet-700" data-testid="pos-sofia-order-origin">
                      Origen: Sofía · {sofiaPaymentSummary(order)}
                      {order.whatsappDeliveryOrder?.orderReference ? ` · ${order.whatsappDeliveryOrder.orderReference}` : ''}
                    </p>
                  ) : null}
                </div>
                <Badge tone={order.status === 'PAYMENT_PENDING' ? 'success' : 'neutral'} className="shrink-0">
                  {order.status === 'PAYMENT_PENDING'
                    ? 'Cobrar'
                    : orderStatusLabels[order.status as OrderStatus] ?? order.status}
                </Badge>
              </div>
              <div className="mt-auto grid gap-2 pt-4 text-[12px] text-stone-500 sm:grid-cols-[1fr_auto] sm:items-end">
                <span className="min-w-0 truncate">{formatDateTime(order.updatedAt)}</span>
                <span className="numeric-tabular text-[15px] font-bold text-ink">{formatCurrency(order.subtotal)}</span>
              </div>
            </button>

            </div>
              );
            })()
          ))}
          {paidOrders.map(order => (
            <div key={order.id} className="relative min-w-0">
            <button type="button" onClick={() => onSelectPaidOrder?.(order.id)}
              disabled={!onSelectPaidOrder}
              data-testid={`order-card-${order.number.toLowerCase()}`}
              aria-pressed={activeOrderId === order.id}
              className={`flex min-h-[9.5rem] w-full min-w-0 flex-col rounded-[1.5rem] border p-4 text-left transition  ${
                activeOrderId === order.id
                  ? 'border-brand-400 bg-brand-50 shadow-[0_8px_24px_rgba(255,159,28,0.12)]'
                  : 'border-stone-200 bg-white hover:border-brand-300 hover:shadow-soft'
              }`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className={getOrderTypeVisual(order.type).pillClass}>{getOrderTypeVisual(order.type).label}</span>
                  {order.table ? <p className="mt-1 text-[13px] font-bold text-ink">{order.table.label}</p> : null}
                  <p className="mt-1 truncate text-[13px] font-bold text-ink">{getPosOrderCustomerLine(order)}</p>
                  <p className="mt-1 truncate text-[11px] font-semibold text-stone-500">{getPosOrderOperatorPresentation(order).text}</p>
                  {order.items.length > 0 ? (
                    <p className="mt-2 line-clamp-2 text-[12px] text-stone-600">
                      {order.items.map(item => `${item.quantity} × ${item.product.name}`).join(' · ')}
                    </p>
                  ) : null}
                </div>
                <Badge tone="success">Pagada</Badge>
              </div>
              <div className="mt-auto space-y-1 pt-4 text-[12px] text-stone-500">
                <p>{formatDateTime(order.updatedAt)}</p>
                <p>Pendiente de servir</p>
              </div>
            </button>

            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
