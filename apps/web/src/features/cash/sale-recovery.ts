export type RecoveryOrder = {
  id: string;
  number: string;
  status: string;
  cashSessionId?: string;
  sale?: { id: string; status: string } | null;
  orderCheckout?: { status: string; paymentIntents?: Array<{ status: string }> } | null;
  whatsappDeliveryOrder?: {
    status?: string;
    paymentStatus: string;
    onlinePaymentProvider?: string | null;
    providerPaymentId?: string | null;
  } | null;
};

export type RecoverySale = {
  id: string;
  status?: string;
  cashSessionId?: string;
  orderTicketId?: string | null;
  orderTicket?: RecoveryOrder | null;
  conversion?: { orderTicket: RecoveryOrder } | null;
  customerName?: string | null;
  deliveryReference?: string | null;
  notes?: string | null;
};

type Actor = { roles: string[]; permissions: string[] } | null;
type RecoveryAction = {
  kind: 'reopen' | 'restore' | 'convert' | 'open' | 'blocked';
  order?: RecoveryOrder;
  message?: string;
};

function hasUncertainPayment(order: RecoveryOrder) {
  const uncertain = ['UNKNOWN_RESULT', 'FINANCIAL_REVIEW_REQUIRED', 'MANUAL_REVIEW'];
  return uncertain.includes(order.orderCheckout?.status ?? '') ||
    order.orderCheckout?.paymentIntents?.some((intent) => uncertain.includes(intent.status)) ||
    uncertain.includes(order.whatsappDeliveryOrder?.paymentStatus ?? '') ||
    uncertain.includes(order.whatsappDeliveryOrder?.status ?? '');
}

// Presentation only: the server must revalidate this evidence under its recovery row lock.
function recoveryFinancialBlock(order: RecoveryOrder): string | null {
  if (hasUncertainPayment(order)) {
    return 'FINANCIAL_REVIEW_REQUIRED: pago incierto o en revisión financiera. No se permite recuperar ni repetir el cobro.';
  }
  if (order.orderCheckout) {
    return 'CANONICAL_PAYMENT_RECOVERY_REQUIRES_REVIEW: esta comanda tiene un pago canónico vinculado. Requiere gestión financiera supervisada, aunque el pago figure aprobado.';
  }
  const whatsapp = order.whatsappDeliveryOrder;
  if (whatsapp?.providerPaymentId || (whatsapp?.onlinePaymentProvider && whatsapp.onlinePaymentProvider !== 'NONE')) {
    return 'PROVIDER_PAYMENT_RECOVERY_REQUIRES_REVIEW: esta comanda tiene un pago externo. La recuperación manual no realiza reembolsos al proveedor; requiere revisión financiera.';
  }
  return null;
}

export function getSaleRecoveryAction(
  sale: RecoverySale,
  actor: Actor,
  cashSessionId: string | undefined,
): RecoveryAction {
  const order = sale.orderTicket ?? sale.conversion?.orderTicket;
  const blocked = (message: string): RecoveryAction => ({ kind: 'blocked', order, message });
  if (!actor || !['admin', 'cashier', 'supervisor'].some((role) =>
    actor.roles.includes(role) || actor.permissions.includes(role))) {
    return blocked('No tienes permisos para recuperar esta venta.');
  }
  if (sale.orderTicketId && sale.orderTicket?.id !== sale.orderTicketId) {
    return blocked('Falta el vínculo de la comanda. Recarga las ventas antes de continuar.');
  }
  const financialBlock = order ? recoveryFinancialBlock(order) : null;
  if (financialBlock) return blocked(financialBlock);
  if (order && ['OPEN', 'IN_PREPARATION', 'SERVED', 'PAYMENT_PENDING'].includes(order.status)) {
    return { kind: 'open', order };
  }
  if (!cashSessionId || sale.cashSessionId !== cashSessionId ||
    (order?.cashSessionId && order.cashSessionId !== cashSessionId)) {
    return blocked('La caja asociada a esta venta debe seguir abierta para recuperarla.');
  }
  // The final paid receipt must preserve the current order, not restore the legacy source snapshot.
  if (sale.orderTicket) {
    if (sale.status !== 'PAID' || sale.orderTicket.status !== 'PAID') {
      return blocked('Solo una comanda cobrada con venta pagada activa se puede reabrir.');
    }
    if (!actor.permissions.includes('orders.update')) {
      return blocked('Necesitas permiso orders.update para reabrir la comanda.');
    }
    return { kind: 'reopen', order: sale.orderTicket };
  }
  if (sale.conversion) {
    return sale.conversion.orderTicket.status === 'PAID'
      ? { kind: 'restore', order: sale.conversion.orderTicket }
      : blocked('La comanda vinculada está cancelada o no admite recuperación.');
  }
  return sale.status === 'PAID' ? { kind: 'convert' }
    : blocked('Solo una venta pagada activa y sin comanda puede convertirse.');
}

export type RecoveryState = { busy: boolean; unknownResults: Set<string> };
export type RecoveryResponse = { success: boolean; orderTicket: { id: string; number: string } };
type Request = <T>(url: string, init?: RequestInit) => Promise<T>;

export async function recoverSale({
  sale, actor, cashSessionId, reason, conversion, state, request,
}: {
  sale: RecoverySale;
  actor: Actor;
  cashSessionId: string | undefined;
  reason: string;
  conversion: { type: 'COUNTER' | 'DINE_IN' | 'DELIVERY'; tableId: string };
  state: RecoveryState;
  request: Request;
}): Promise<RecoveryResponse> {
  if (state.busy) throw new Error('Ya hay una recuperación en curso.');
  const key = sale.orderTicket?.id ?? sale.orderTicketId ?? sale.conversion?.orderTicket.id ?? sale.id;
  if (state.unknownResults.has(key)) {
    throw new Error('UNKNOWN_RESULT: resultado incierto. Verifica la venta y la comanda con supervisión antes de otra operación.');
  }
  const trimmedReason = reason.trim();
  if (trimmedReason.length < 8) throw new Error('El motivo debe tener al menos 8 caracteres.');
  const initial = getSaleRecoveryAction(sale, actor, cashSessionId);
  if (initial.kind === 'blocked' || initial.kind === 'open') {
    throw new Error(initial.message ?? 'La comanda ya está abierta. Recarga las ventas.');
  }
  if (initial.kind === 'convert' && conversion.type === 'DINE_IN' && !conversion.tableId) {
    throw new Error('Selecciona la mesa para convertir esta venta.');
  }

  state.busy = true;
  let posted = false;
  let expectedSaleId: string | undefined;
  try {
    const freshSale = await request<RecoverySale>(`/sales/${sale.id}`);
    const freshAction = getSaleRecoveryAction(freshSale, actor, cashSessionId);
    if (freshAction.kind === 'blocked') throw new Error(freshAction.message);
    if (freshSale.id !== sale.id || freshAction.kind !== initial.kind || freshAction.order?.id !== initial.order?.id) {
      throw new Error('La venta cambió. Recarga el detalle antes de recuperarla.');
    }
    if (freshAction.order) {
      const canonical = await request<RecoveryOrder>(`/orders/${freshAction.order.id}`);
      const financialBlock = recoveryFinancialBlock(canonical);
      if (financialBlock) throw new Error(financialBlock);
      if (canonical.id !== freshAction.order.id || canonical.status !== 'PAID' ||
        canonical.cashSessionId !== cashSessionId || !canonical.sale || canonical.sale.status !== 'PAID' ||
        (freshAction.kind === 'reopen' && canonical.sale.id !== sale.id)) {
        throw new Error('La comanda o su venta activa cambió. Recarga antes de reabrir.');
      }
      expectedSaleId = canonical.sale.id;
    }
    const url = freshAction.kind === 'reopen' ? `/orders/${freshAction.order!.id}/reopen`
      : `/sales/${sale.id}/${freshAction.kind === 'restore' ? 'reopen-converted-order' : 'convert-to-order'}`;
    const body = freshAction.kind === 'convert' ? {
      type: conversion.type,
      tableId: conversion.type === 'DINE_IN' ? conversion.tableId : undefined,
      customerName: freshSale.customerName ?? undefined,
      deliveryReference: freshSale.deliveryReference ?? undefined,
      notes: freshSale.notes ?? undefined,
      reason: trimmedReason,
    } : { reason: trimmedReason, expectedSaleId };
    posted = true;
    const response = await request<RecoveryResponse>(url, { method: 'POST', body: JSON.stringify(body) });
    if (response?.success !== true || !response.orderTicket?.id || !response.orderTicket.number ||
      (freshAction.order && response.orderTicket.id !== freshAction.order.id)) {
      throw new Error('Respuesta de recuperación incompatible.');
    }
    return response;
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    // Never replay a monetary operation whose response may have been lost after commit.
    if (posted && (status === undefined || status === 0 || status === 408 || status >= 500)) {
      state.unknownResults.add(key);
      throw new Error('UNKNOWN_RESULT: no pudimos confirmar la recuperación. No repitas la operación; verifica la venta y la comanda con supervisión.');
    }
    throw error;
  } finally {
    state.busy = false;
  }
}

export const recoveryQueryKeys = [
  'sales', 'tables', 'orders-active', 'orders', 'reports-operational', 'sale-counters', 'cash-current',
  'cash-history', 'cash-daily-summary', 'cash-close-checklist', 'cash-operational-log',
  'inventory-stock', 'inventory-movements', 'inventory-summary', 'inventory-reorder-suggestions',
  'inventory-stock-count-preview', 'products', 'ingredients',
];
