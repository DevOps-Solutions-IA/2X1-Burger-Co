'use client';

import { useState } from 'react';
import { Bike, CheckCircle2, MapPinned, Navigation, Phone, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import { deliveryContact, getDeliveryActions, isDeliveryOrderReady, type DeliveryAction, type DeliveryActor,
  type DeliveryOrder, type DeliveryWorkflowStatus } from './delivery-workspace';

const workflowLabels: Record<DeliveryWorkflowStatus, string> = {
  PENDING_ASSIGNMENT: 'Por tomar', ASSIGNED: 'Asignado', IN_TRANSIT: 'En camino',
  DELIVERED: 'Entregado', ISSUE: 'Con novedad',
};

export function DeliveryOrderCard({ order, actor, disabled, pending, onWorkflow }: {
  order: DeliveryOrder; actor: DeliveryActor | null; disabled: boolean; pending: boolean;
  onWorkflow: (orderId: string, status: DeliveryAction) => void;
}) {
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const snapshot = JSON.stringify([order.id, order.assignedRiderId, order.deliveryWorkflowStatus, order.updatedAt]);
  const actions = getDeliveryActions(order, actor);
  const confirming = confirmation === snapshot && actions.includes('DELIVERED');
  const contact = deliveryContact(order);
  const workflow = order.deliveryWorkflowStatus ?? 'PENDING_ASSIGNMENT';
  const opened = order.openedAt ? new Date(order.openedAt) : null;
  const openedLabel = opened && Number.isFinite(opened.getTime())
    ? opened.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }) : null;
  const preparationLabel = order.status === 'PAID' ? 'Pagado' : order.status === 'PAYMENT_PENDING'
    ? (isDeliveryOrderReady(order) ? 'Listo para recoger · Pago pendiente' : 'Pago pendiente')
    : order.status === 'SERVED' ? 'Listo para recoger' : order.status === 'IN_PREPARATION' ? 'En cocina' : 'Pedido abierto';

  return (
    <article aria-label={'Entrega ' + order.number} className="min-w-0 overflow-hidden rounded-2xl border border-stone-200 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-100 bg-stone-50/70 px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="break-all text-base font-extrabold text-ink">{order.number}</h3>
            <Badge tone={workflow === 'IN_TRANSIT' ? 'info' : workflow === 'ISSUE' ? 'warning' : 'neutral'}>
              {workflowLabels[workflow] ?? 'Estado por confirmar'}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-stone-600">{preparationLabel}{openedLabel ? ' · Recibido ' + openedLabel : ''}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-xs text-stone-600">Total del pedido</p>
          <p className="mt-0.5 text-lg font-extrabold tabular-nums text-ink">{formatCurrency(order.subtotal)}</p>
          <p className="text-xs text-stone-500">Domicilio incluido</p>
        </div>
      </div>

      <div className="space-y-3 p-4">
        <p className="break-words text-xs text-stone-600">
          <span className="font-bold text-ink">Responsable: </span>
          {!order.assignedRiderId ? 'Sin asignar' : order.assignedRiderId === actor?.sub
            ? 'A tu cargo' : order.assignedRider?.fullName || 'Otro domiciliario'}
        </p>
        <div className="min-w-0">
          <p className="break-words text-base font-bold text-ink">{order.customerName?.trim() || 'Cliente sin nombre registrado'}</p>
          <p className="mt-0.5 break-all text-sm text-stone-600">{order.customerPhone?.trim() || 'Sin teléfono registrado'}</p>
        </div>
        <dl className="space-y-2 text-sm">
          <div>
            <dt className="font-bold text-ink">Dirección</dt>
            <dd className="mt-0.5 whitespace-pre-line break-words text-base leading-6 text-stone-700 [overflow-wrap:anywhere]">
              {contact.address || 'Sin dirección registrada. Confirma con el responsable antes de salir.'}
            </dd>
          </div>
          {contact.reference ? <div>
            <dt className="font-bold text-ink">Referencias</dt>
            <dd className="mt-0.5 whitespace-pre-line break-words text-stone-600 [overflow-wrap:anywhere]">{contact.reference}</dd>
          </div> : null}
        </dl>

        <div className="grid grid-cols-2 gap-2">
          {contact.phoneHref ? <Button asChild variant="secondary" className="min-w-0 px-3">
            <a href={contact.phoneHref}><Phone aria-hidden="true" className="h-4 w-4" /> Llamar</a>
          </Button> : null}
          {contact.mapHref ? <Button asChild variant="secondary" className="min-w-0 px-3">
            <a href={contact.mapHref} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
              <MapPinned aria-hidden="true" className="h-4 w-4" /> Abrir mapa
            </a>
          </Button> : null}
        </div>

        <section aria-label="Productos del pedido" className="rounded-xl border border-stone-200">
          <div className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs font-bold text-stone-600">
            <span>Cant.</span><span>Productos</span>
          </div>
          <ul className="divide-y divide-stone-100">
            {order.items.map((item, index) => <li key={item.productId + '-' + index} className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-2 px-3 py-2.5 text-sm">
              <span className="font-extrabold tabular-nums text-ink">{String(item.quantity)}</span>
              <div className="min-w-0">
                <p className="break-words font-semibold text-ink [overflow-wrap:anywhere]">{item.product.name}</p>
                {item.notes ? <p className="mt-0.5 whitespace-pre-line break-words text-stone-600 [overflow-wrap:anywhere]">{item.notes}</p> : null}
              </div>
            </li>)}
            {!order.items.length ? <li className="px-3 py-3 text-sm text-stone-600">Sin productos informados. Confirma el pedido antes de salir.</li> : null}
          </ul>
        </section>

        {order.notes ? <p className="whitespace-pre-line break-words rounded-xl bg-stone-50 px-3 py-2 text-sm leading-6 text-stone-700 [overflow-wrap:anywhere]">
          <span className="font-bold">Indicaciones del pedido: </span>{order.notes}
        </p> : null}
        {order.deliveryIssues?.[0] ? <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="min-w-0 break-words"><span className="font-bold">Novedad: </span>{order.deliveryIssues[0].summary}</p>
        </div> : null}

        {confirming ? <div role="group" aria-label="Confirmar entrega" className="space-y-3 rounded-xl border border-brand-200 bg-brand-50 p-3">
          <p className="text-sm font-semibold leading-6 text-ink">Confirma que entregaste este pedido al cliente. Esta acción no registra un pago.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" autoFocus disabled={disabled || pending} onClick={() => {
              if (disabled || pending || !actions.includes('DELIVERED')) return;
              setConfirmation(null);
              onWorkflow(order.id, 'DELIVERED');
            }}>Confirmar entrega</Button>
            <Button type="button" variant="secondary" disabled={pending} onClick={() => setConfirmation(null)}>Cancelar</Button>
          </div>
        </div> : <div className="space-y-2">
          {actions.includes('ASSIGNED') ? <Button type="button" className="w-full" disabled={disabled || pending}
            onClick={() => { if (!disabled && !pending) onWorkflow(order.id, 'ASSIGNED'); }}>
            <Bike aria-hidden="true" className="h-4 w-4" />{pending ? 'Confirmando…' : 'Tomar entrega'}
          </Button> : null}
          {actions.includes('IN_TRANSIT') ? <Button type="button" className="w-full" disabled={disabled || pending}
            onClick={() => { if (!disabled && !pending) onWorkflow(order.id, 'IN_TRANSIT'); }}>
            <Navigation aria-hidden="true" className="h-4 w-4" />{pending ? 'Confirmando…' : workflow === 'ISSUE' ? 'Retomar entrega' : 'Marcar en camino'}
          </Button> : null}
          {actions.includes('DELIVERED') ? <Button type="button" className="w-full" disabled={disabled || pending}
            onClick={() => { if (!disabled && !pending) setConfirmation(snapshot); }}>
            <CheckCircle2 aria-hidden="true" className="h-4 w-4" />{pending ? 'Confirmando…' : 'Marcar entregado'}
          </Button> : null}
          {order.assignedRiderId === actor?.sub && workflow === 'ASSIGNED' && !actions.includes('IN_TRANSIT') ?
            <p className="text-sm text-stone-600">La salida se habilita cuando cocina confirma que está listo y tienes permiso para actualizar.</p> : null}
        </div>}
      </div>
    </article>
  );
}
