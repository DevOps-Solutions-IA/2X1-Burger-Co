export type DeliveryWorkflowStatus = 'PENDING_ASSIGNMENT' | 'ASSIGNED' | 'IN_TRANSIT' | 'DELIVERED' | 'ISSUE';
export type DeliveryAction = 'ASSIGNED' | 'IN_TRANSIT' | 'DELIVERED';

export type DeliveryActor = {
  sub: string;
  roles: string[];
  permissions: string[];
};

export type DeliveryOrder = {
  id: string;
  number: string;
  type: 'DELIVERY';
  status: 'OPEN' | 'IN_PREPARATION' | 'SERVED' | 'PAYMENT_PENDING' | 'PAID' | 'CANCELLED';
  deliveryWorkflowStatus: DeliveryWorkflowStatus | null;
  assignedRiderId: string | null;
  assignedRider?: { id: string; fullName: string } | null;
  customerName: string | null;
  customerPhone: string | null;
  deliveryAddressNormalized: string | null;
  deliveryReference: string | null;
  deliveryLatitude: number | string | null;
  deliveryLongitude: number | string | null;
  deliveryLogisticsLatitude?: number | string | null;
  deliveryLogisticsLongitude?: number | string | null;
  deliveryDestinationProvenance?: string | null;
  notes: string | null;
  subtotal: number | string;
  deliveryFee: number | string;
  servedAt?: string | null;
  openedAt?: string;
  updatedAt: string;
  deliveryIssues?: Array<{ id: string; summary: string }>;
  items: Array<{
    productId: string;
    quantity: number | string;
    notes?: string | null;
    product: { name: string; code?: string };
  }>;
};

const privilegedRoles = ['admin', 'cashier', 'supervisor'];
const deliveryRoles = ['delivery', ...privilegedRoles];

export function canReadDeliveryWorkspace(actor: DeliveryActor | null | undefined): actor is DeliveryActor {
  return Boolean(actor?.sub && actor.roles.some(role => deliveryRoles.includes(role)) &&
    actor.permissions.includes('delivery.read') && actor.permissions.includes('orders.read'));
}

export function deliveryWorkspaceKey(actor: DeliveryActor | null | undefined) {
  return ['delivery-workspace', actor?.sub ?? null,
    [...(actor?.roles ?? [])].sort(), [...(actor?.permissions ?? [])].sort()] as const;
}

export function canViewAllDeliveryOrders(actor: DeliveryActor | null | undefined) {
  return canReadDeliveryWorkspace(actor) && !actor.roles.includes('delivery') &&
    actor.roles.some(role => privilegedRoles.includes(role));
}

export function isDeliveryOrderReady(order: Pick<DeliveryOrder, 'status' | 'servedAt'>) {
  return order.status === 'SERVED' || ((order.status === 'PAID' || order.status === 'PAYMENT_PENDING') &&
    typeof order.servedAt === 'string' && Number.isFinite(Date.parse(order.servedAt)));
}

// These are UI affordances only. The existing server workflow remains the authority.
export function getDeliveryActions(order: DeliveryOrder, actor: DeliveryActor | null | undefined): DeliveryAction[] {
  if (!canReadDeliveryWorkspace(actor) || !actor.permissions.includes('delivery.update') ||
    order.type !== 'DELIVERY' || order.status === 'CANCELLED') return [];

  const workflow = order.deliveryWorkflowStatus ?? 'PENDING_ASSIGNMENT';
  if (!order.assignedRiderId && workflow === 'PENDING_ASSIGNMENT') {
    return actor.roles.includes('delivery') && !actor.roles.some(role => privilegedRoles.includes(role)) ? ['ASSIGNED'] : [];
  }
  if (order.assignedRiderId !== actor.sub) return [];
  if (workflow === 'IN_TRANSIT') return ['DELIVERED'];

  if (isDeliveryOrderReady(order) && (workflow === 'ASSIGNED' || workflow === 'ISSUE')) return ['IN_TRANSIT'];
  return [];
}

export function deliveryContact(order: Pick<DeliveryOrder, 'deliveryReference' | 'customerPhone' |
  'deliveryLatitude' | 'deliveryLongitude' | 'deliveryLogisticsLatitude' | 'deliveryLogisticsLongitude'> &
  Partial<Pick<DeliveryOrder, 'deliveryAddressNormalized' | 'deliveryDestinationProvenance'>>) {
  const address = order.deliveryAddressNormalized?.trim() || order.deliveryReference?.trim() || null;
  const rawReference = order.deliveryReference?.trim();
  const reference = rawReference && rawReference !== address ? rawReference : null;
  const phone = order.customerPhone?.trim() ?? '';
  const digits = phone.replace(/\D/g, '');
  const phoneHref = /^[+\d\s().-]+$/.test(phone) && digits.length >= 7 && digits.length <= 15
    ? `tel:${phone.startsWith('+') ? '+' : ''}${digits}` : null;
  const coordinate = (value: number | string | null, bound: number) => {
    if (value == null || (typeof value === 'string' && !value.trim())) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && Math.abs(parsed) <= bound ? parsed : null;
  };
  const logisticsLat = coordinate(order.deliveryLogisticsLatitude ?? null, 90);
  const logisticsLng = coordinate(order.deliveryLogisticsLongitude ?? null, 180);
  const hasLogistics = logisticsLat !== null && logisticsLng !== null;
  const latitude = hasLogistics ? logisticsLat : coordinate(order.deliveryLatitude, 90);
  const longitude = hasLogistics ? logisticsLng : coordinate(order.deliveryLongitude, 180);
  const destination = latitude !== null && longitude !== null ? `${latitude},${longitude}` : address;
  const mapHref = destination ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(destination)}` : null;
  const mapSource: 'LOGISTICS' | 'COMMERCIAL' | 'HISTORICAL' | 'ADDRESS' = hasLogistics ? 'LOGISTICS'
    : latitude === null || longitude === null ? 'ADDRESS'
      : order.deliveryDestinationProvenance ? 'COMMERCIAL' : 'HISTORICAL';
  return { address, reference, phoneHref, mapHref, mapSource };
}

export function isDeliverySnapshotFresh(updatedAt: number, now = Date.now()) {
  return Number.isFinite(updatedAt) && updatedAt > 0 && updatedAt <= now && now - updatedAt <= 45_000;
}

export function deliveryErrorStatus(error: unknown): number {
  return error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error.status : 0;
}

export function deliveryErrorMessage(error: unknown): string {
  switch (deliveryErrorStatus(error)) {
    case 401: return 'No pudimos validar tu sesión. Inicia sesión de nuevo antes de continuar.';
    case 403: return 'No tienes permiso para esta operación. Consulta con el responsable del turno.';
    case 409:
    case 412: return 'La entrega cambió. Actualiza la lista antes de volver a intentar.';
    default: return 'No pudimos confirmar la operación. Actualiza la lista para comprobar el estado antes de reintentar.';
  }
}

export function isDeliveryWorkflowAcknowledgement(value: unknown, orderId: string, status: DeliveryAction) {
  return Boolean(value && typeof value === 'object' && 'id' in value && value.id === orderId &&
    'deliveryWorkflowStatus' in value && value.deliveryWorkflowStatus === status);
}
