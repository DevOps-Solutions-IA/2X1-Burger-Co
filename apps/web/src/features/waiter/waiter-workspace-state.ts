export function waiterWorkspaceKey(actorId: string, cashSessionId: string | null, tableId: string): string {
  return JSON.stringify([actorId, cashSessionId, tableId]);
}

type WaiterAccessTable = { id: string; isActive: boolean; status: string };
type WaiterAccessOrder = { id: string; tableId: string | null; type?: string; status: string;
  assignedWaiterId: string | null; createdById: string };

export function isWaiterTableAssignable(table: WaiterAccessTable) {
  return table.isActive && table.status !== 'RESERVED' && table.status !== 'OUT_OF_SERVICE';
}

export function canAccessWaiterTable(table: WaiterAccessTable | undefined | null,
  orders: readonly WaiterAccessOrder[], actorId: string | undefined, orderId?: string | null) {
  if (!actorId || !table?.isActive || table.status === 'OUT_OF_SERVICE') return false;
  if (table.status !== 'RESERVED') return true;
  // A reservation never authorizes a new ticket. Preserve only the existing owned service.
  if (orderId === null) return false;
  return orders.some(order => order.tableId === table.id && order.type === 'DINE_IN'
    && (order.assignedWaiterId ?? order.createdById) === actorId
    && ['OPEN', 'IN_PREPARATION', 'SERVED', 'PAYMENT_PENDING', 'PAID'].includes(order.status)
    && (orderId === undefined || order.id === orderId));
}

export function assertWaiterTableAccess(context: { tables?: readonly WaiterAccessTable[];
  orders?: readonly WaiterAccessOrder[]; actorId?: string; ready: boolean }, tableId: string, orderId: string | null) {
  if (!context.ready) throw new Error('Espera a que se sincronicen las mesas antes de enviar.');
  if (!canAccessWaiterTable(context.tables?.find(table => table.id === tableId),
    context.orders ?? [], context.actorId, orderId)) {
    throw new Error('La mesa esta reservada o no esta disponible. No se abrira una nueva comanda.');
  }
}

export interface WaiterDraftEnvelope<T> {
  version: 2;
  workspace: string;
  orderId: string | null;
  revision: number | null;
  data: T;
}

export function assertWaiterOperationContext(operation: { actorId?: string; cashSessionId?: string;
  workspace?: string; tableId: string }, actorId: string | undefined, cashSessionId: string | null) {
  if (!actorId || !cashSessionId || operation.actorId !== actorId || operation.cashSessionId !== cashSessionId
    || operation.workspace !== waiterWorkspaceKey(actorId, cashSessionId, operation.tableId)) {
    throw new Error('El pendiente pertenece a otra sesion de caja o requiere revision. No se envio.');
  }
}

interface DraftStorage {
  readSession(key: string): unknown;
  read(key: string): unknown;
  writeSession(key: string, value: unknown): void;
  write(key: string, value: unknown, ttl: number | null): void;
  removeSession(key: string): void;
  remove(key: string): void;
}

export function quarantineWaiterDraft(store: DraftStorage, key: string, archiveKey: string): boolean {
  if (key === archiveKey) return false;
  try {
    const session = store.readSession(key), local = store.read(key);
    if (session != null) {
      store.writeSession(archiveKey, session);
      if (JSON.stringify(store.readSession(archiveKey)) !== JSON.stringify(session)) return false;
    }
    if (local != null) {
      store.write(archiveKey, local, null);
      if (JSON.stringify(store.read(archiveKey)) !== JSON.stringify(local)) return false;
    }
    if (JSON.stringify(store.readSession(key)) !== JSON.stringify(session)
      || JSON.stringify(store.read(key)) !== JSON.stringify(local)) return false;
    store.removeSession(key); store.remove(key);
    return true;
  } catch { return false; }
}

export function waiterDraftMatchesOperation(value: unknown, operation: {
  customerName: string; customerPhone: string; notes: string; orderStatus: string;
  items: readonly { productId: string; quantity: number; unitPrice?: number; notes?: string }[];
}): boolean {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Record<string, unknown>;
  if (!['customerName', 'customerPhone', 'notes', 'orderStatus'].every(key => draft[key] === operation[key as keyof typeof operation])
    || !Array.isArray(draft.cart) || draft.cart.length !== operation.items.length) return false;
  return draft.cart.every((line: Record<string, unknown>, index: number) => {
    const sent = operation.items[index];
    if (!sent) return false;
    return line.productId === sent.productId && line.quantity === sent.quantity && line.price === sent.unitPrice
      && (line.notes ?? '') === (sent.notes ?? '');
  });
}

export function shouldCloseWaiterWorkspace(current: { workspace: string; viewMode: string; data: unknown },
  operation: Parameters<typeof waiterDraftMatchesOperation>[1] & { workspace?: string }): boolean {
  return current.viewMode === 'compose' && current.workspace === operation.workspace
    && waiterDraftMatchesOperation(current.data, operation);
}

export function readCompatibleWaiterDraft<T>(value: unknown, workspace: string,
  orderId: string | null, revision: number | null, now: number, ttl: number): T | null {
  if (!value || typeof value !== 'object') return null;
  const draft = value as Partial<WaiterDraftEnvelope<unknown>>;
  if (draft.version !== 2 || draft.workspace !== workspace || draft.orderId !== orderId || draft.revision !== revision
    || !draft.data || typeof draft.data !== 'object') return null;
  const data = draft.data as Record<string, unknown>;
  const savedAt = typeof data.updatedAt === 'string' ? Date.parse(data.updatedAt) : NaN;
  if (!Number.isFinite(savedAt) || savedAt > now || now - savedAt > ttl || !Array.isArray(data.cart)
    || !['customerName', 'customerPhone', 'notes'].every(key => typeof data[key] === 'string')
    || !['OPEN', 'IN_PREPARATION', 'SERVED', 'PAYMENT_PENDING'].includes(String(data.orderStatus))) return null;
  for (const entry of data.cart) {
    if (!entry || typeof entry !== 'object') return null;
    const line = entry as Record<string, unknown>;
    if (!['productId', 'name', 'code', 'categoryName'].every(key => typeof line[key] === 'string')
      || !['PREPARED', 'DIRECT_STOCK'].includes(String(line.kind))
      || typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0
      || typeof line.price !== 'number' || !Number.isFinite(line.price) || line.price < 0
      || typeof line.stock !== 'number' || !Number.isFinite(line.stock)
      || (line.notes !== undefined && line.notes !== null && typeof line.notes !== 'string')) return null;
  }
  return draft.data as T;
}
