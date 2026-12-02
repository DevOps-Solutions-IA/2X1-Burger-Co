import type { ActiveOrder } from './pos.types';

type NamedStaff = Readonly<{ fullName?: string | null }>;

// Structural subset: also accepts the privacy-reduced KitchenTvOrder projection.
// createdBy is optional evidence returned by the orders API, not a role assertion.
export type PosOrderPresentationInput = Readonly<Pick<ActiveOrder, 'number' | 'type'> & {
  table?: Readonly<{ label: string }> | null;
  customerName?: string | null;
  waiterNameSnapshot?: string | null;
  assignedWaiter?: NamedStaff | null;
  createdBy?: NamedStaff | null;
}>;

export function normalizePosOrderSearch(value: string | null | undefined): string {
  return (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

export function matchesPosOrderSearch(order: PosOrderPresentationInput, query: string): boolean {
  const normalized = normalizePosOrderSearch(query);
  if (!normalized) return true;
  // Never reconstruct customer data from notes, phone, agent or delivery metadata.
  const fields = [order.number, order.table?.label, order.customerName].map(normalizePosOrderSearch);
  return normalized.split(' ').every((term) => fields.some((field) => field.includes(term)));
}

export function filterPosOrders<T extends PosOrderPresentationInput>(
  orders: readonly T[] | null | undefined,
  query: string,
): T[] {
  return (orders ?? []).filter((order) => matchesPosOrderSearch(order, query));
}

export type PosOrderOperatorPresentation = Readonly<{
  label: 'Mesero' | 'Responsable';
  name: string | null;
  source: 'waiter_snapshot' | 'assigned_waiter' | 'created_by' | 'unavailable';
  text: string;
}>;

function name(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

export function getPosOrderOperatorPresentation(order: PosOrderPresentationInput): PosOrderOperatorPresentation {
  if (order.type === 'DINE_IN' || (order.type === 'TAKEAWAY' && order.assignedWaiter)) {
    const snapshot = name(order.waiterNameSnapshot);
    const assigned = name(order.assignedWaiter?.fullName);
    const waiter = snapshot ?? assigned;
    if (waiter) return {
      label: 'Mesero', name: waiter,
      source: snapshot ? 'waiter_snapshot' : 'assigned_waiter', text: `Mesero: ${waiter}`,
    };
  }

  const creator = name(order.createdBy?.fullName);
  if (creator) return {
    label: 'Responsable', name: creator, source: 'created_by', text: `Responsable: ${creator}`,
  };

  // A creator is not necessarily a cashier; stale waiter data on another channel
  // does not prove responsibility. Missing projection fields remain unknown.
  return order.type === 'DINE_IN'
    ? { label: 'Mesero', name: null, source: 'unavailable', text: 'Mesero: Sin asignar' }
    : { label: 'Responsable', name: null, source: 'unavailable', text: 'Responsable: No disponible' };
}

export function getPosOrderCustomerLine(order: PosOrderPresentationInput): string {
  return `Cliente: ${name(order.customerName) ?? 'No disponible'}`;
}
