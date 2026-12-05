'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { SectionHeader } from '@/components/ui/section-header';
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
  notificationAction,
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
  notificationAction?: ReactNode;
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
      <SectionHeader
        title="Pedidos abiertos"
        description={count > 10
          ? 'Las comandas siguen disponibles con scroll interno.'
          : 'Retoma o cobra una comanda sin perder el contexto del POS.'}
        badge={<Badge tone="default">{count}</Badge>}
      />
      <div className="mt-3">
        <label htmlFor="pos-order-search" className="sr-only">Buscar comanda</label>
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
          <Input id="pos-order-search" data-testid="pos-order-search" type="search" autoComplete="off"
            placeholder="Mesa, cliente o comanda" value={search}
            onChange={event => onSearchChange?.(event.target.value)} className="h-10 pl-9 text-[13px] sm:h-11 sm:pl-10 sm:text-sm" />
        </div>
      </div>
      {serviceQueueUnavailable ? <p role="alert" className="mt-3 text-sm font-semibold text-danger">
        No se pudo actualizar el estado de entrega de las comandas pagadas. Verifica la comanda antes de servir.
      </p> : null}

      <div className="hide-scrollbar mt-4 max-h-none overflow-visible pr-0 lg:mt-6 lg:max-h-[54rem] lg:overflow-y-auto lg:pr-1">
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
              className={`flex w-full min-w-0 flex-col rounded-2xl border p-3 text-left transition sm:min-h-[9.5rem] sm:rounded-[1.5rem] sm:p-4 ${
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
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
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
                <Badge tone={order.status === 'PAYMENT_PENDING' ? 'success' : 'neutral'} className="shrink-0">
                  {order.status === 'PAYMENT_PENDING'
                    ? 'Cobrar'
                    : orderStatusLabels[order.status as OrderStatus] ?? order.status}
                </Badge>
              </div>
              <p className="mt-2 min-w-0 break-words text-[14px] font-bold leading-tight text-ink [overflow-wrap:anywhere] sm:text-[13px]">
                {order.type === 'DINE_IN'
                  ? (order.customerName ? `${order.table?.label ?? 'Mesa'} · ${order.customerName}` : order.table?.label ?? 'Mesa sin asignar')
                  : getPosOrderCustomerLine(order)}
              </p>
              <p className="mt-0.5 min-w-0 break-words text-[11px] font-medium text-stone-500 [overflow-wrap:anywhere]">
                {getPosOrderOperatorPresentation(order).text}
              </p>
              {isSofiaOrder ? (
                <p className="mt-0.5 truncate text-[10.5px] font-semibold text-violet-700" data-testid="pos-sofia-order-origin">
                  Sofía · {sofiaPaymentSummary(order)}
                  {order.whatsappDeliveryOrder?.orderReference ? ` · ${order.whatsappDeliveryOrder.orderReference}` : ''}
                </p>
              ) : null}
              <div className="mt-2.5 flex items-end justify-between gap-2 border-t border-stone-100 pt-2 sm:mt-auto sm:pt-4">
                <span className="min-w-0 truncate text-[10.5px] text-stone-500 sm:text-[12px]">{formatDateTime(order.updatedAt)}</span>
                <span className="numeric-tabular shrink-0 text-[15px] font-extrabold text-ink">{formatCurrency(order.subtotal)}</span>
              </div>
            </button>
            {activeOrderId === order.id && notificationAction ? (
              <div className="mt-2 px-1" data-testid="pos-selected-order-notice">{notificationAction}</div>
            ) : null}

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
              className={`flex w-full min-w-0 flex-col rounded-2xl border p-3 text-left transition sm:min-h-[9.5rem] sm:rounded-[1.5rem] sm:p-4 ${
                activeOrderId === order.id
                  ? 'border-brand-400 bg-brand-50 shadow-[0_8px_24px_rgba(255,159,28,0.12)]'
                  : 'border-stone-200 bg-white hover:border-brand-300 hover:shadow-soft'
              }`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className={getOrderTypeVisual(order.type).pillClass}>{getOrderTypeVisual(order.type).label}</span>
                  {order.table ? <span className="text-[11px] font-semibold text-stone-500">{order.table.label}</span> : null}
                </div>
                <Badge tone="success" className="shrink-0">Pagada</Badge>
              </div>
              <p className="mt-2 min-w-0 break-words text-[14px] font-bold leading-tight text-ink [overflow-wrap:anywhere] sm:text-[13px]">{getPosOrderCustomerLine(order)}</p>
              <p className="mt-0.5 min-w-0 break-words text-[11px] font-medium text-stone-500 [overflow-wrap:anywhere]">{getPosOrderOperatorPresentation(order).text}</p>
              {order.items.length > 0 ? (
                <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-4 text-stone-600">
                  {order.items.map(item => `${item.quantity} × ${item.product.name}`).join(' · ')}
                </p>
              ) : null}
              <div className="mt-2.5 flex items-end justify-between gap-2 border-t border-stone-100 pt-2 sm:mt-auto sm:pt-4">
                <span className="min-w-0 truncate text-[10.5px] text-stone-500 sm:text-[12px]">{formatDateTime(order.updatedAt)}</span>
                <span className="shrink-0 text-[10.5px] font-semibold text-emerald-700 sm:text-[12px]">Pendiente de servir</span>
              </div>
            </button>

            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
