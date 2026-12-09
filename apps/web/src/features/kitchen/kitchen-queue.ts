import { z } from 'zod';

export const kitchenTimestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)));
export const kitchenQuantity = z.union([
  z.number(),
  z.string().max(32).regex(/^\d+(?:\.\d{1,3})?$/).transform(Number),
]).pipe(z.number().finite().positive().max(9999999.999));
export const kitchenOrderType = z.enum(['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY']);
export const kitchenPreparationBlocked = z.enum(['KITCHEN_BASELINE_INVALID', 'KITCHEN_SERVED_QUANTITY_PROTECTED']);
const kitchenTvOrderSchema = z.object({
  id: z.string().min(1),
  number: z.string(),
  revision: z.number().int().nonnegative(),
  status: z.enum(['OPEN', 'IN_PREPARATION', 'PAYMENT_PENDING', 'PAID', 'SERVED', 'CANCELLED']),
  type: kitchenOrderType,
  servedAt: kitchenTimestamp.nullable(),
  openedAt: kitchenTimestamp,
  kitchenPendingSince: z.string().datetime({ offset: true }).nullable().optional(),
  kitchenRoundId: z.string().min(1).nullable().optional(),
  preparationBlocked: kitchenPreparationBlocked.optional(),
  updatedAt: kitchenTimestamp,
  notes: z.string().nullable(),
  customerName: z.string().trim().nullable().optional(),
  table: z.object({ label: z.string() }).nullable(),
  assignedWaiter: z.object({ fullName: z.string() }).nullable().optional(),
  items: z.array(z.object({
    id: z.string().min(1),
    productId: z.string().min(1),
    quantity: kitchenQuantity,
    notes: z.string().nullable(),
    modifiersSnapshot: z.unknown(),
    product: z.object({
      name: z.string(), code: z.string(),
      category: z.object({ slug: z.string() }).nullable().optional(),
    }),
  })),
}).refine(order => !order.preparationBlocked || order.items.length === 0, {
  message: 'Una comanda bloqueada no puede incluir cantidades de preparacion.',
  path: ['items'],
});

export type KitchenTvOrder = z.infer<typeof kitchenTvOrderSchema>;

export type KitchenBoardOrder = Pick<KitchenTvOrder,
  'id' | 'type' | 'openedAt' | 'kitchenPendingSince' | 'kitchenRoundId' | 'preparationBlocked' | 'table' |
  'notes' | 'customerName' | 'assignedWaiter'> & {
  number?: string;
  waiterLabel?: string | null;
  counterLabel?: string | null;
  items: (Pick<KitchenTvOrder['items'][number], 'id' | 'quantity' | 'notes' | 'modifiersSnapshot'> & {
    product: { name: string };
  })[];
};

/** The public board must never present a technical identifier as a person's name or a table. */
export function kitchenPublicPresentation(order: KitchenBoardOrder): KitchenBoardOrder {
  const tableLabel = order.table?.label.trim();
  const safeTable = tableLabel?.match(/^Mesa ([0-9]{1,3}[A-Z]?)$/);
  return {
    ...order,
    table: order.type === 'DINE_IN' ? { label: safeTable ? safeTable[0] : 'Mesa (ver con sesión)' } : null,
    waiterLabel: null,
    counterLabel: null,
    customerName: null,
    assignedWaiter: null,
  };
}

export function selectKitchenPreparationOrders(orders: KitchenTvOrder[]): KitchenTvOrder[] {
  return orders.flatMap(order => {
    if (order.preparationBlocked) return [order];
    // The server owns eligibility and incremental quantities. Never reconstruct
    // combo contents or classify a legacy projection from names/notes/modifiers.
    const items = order.items.filter(item =>
      item.product.category?.slug !== 'bebidas' && item.product.category?.slug !== 'aguas');
    if (items.length === order.items.length) return [order];
    return items.length ? [{ ...order, items }] : [];
  });
}

export function kitchenQueueOpenedAt(order: { openedAt: string; kitchenPendingSince?: string | null }): string {
  return order.kitchenPendingSince ?? order.openedAt;
}
export interface KitchenTvQueuePage {
  items: KitchenTvOrder[];
  page: number;
  limit: number;
  total: number;
}

const pageSchema = z.object({
  items: z.array(kitchenTvOrderSchema),
  page: z.number().int().positive(),
  limit: z.literal(100),
  total: z.number().int().nonnegative(),
});

export const kitchenTypeLabels: Record<KitchenTvOrder['type'], string> = {
  DINE_IN: 'Mesa', COUNTER: 'Mostrador', TAKEAWAY: 'Para llevar', DELIVERY: 'Domicilio',
};

export function canViewKitchenTv(user: { roles: string[]; permissions: string[] } | null | undefined) {
  return Boolean(user?.permissions.includes('orders.read') &&
    user.roles.some((role) => ['admin', 'cashier', 'supervisor'].includes(role)));
}

export const kitchenStaffLoginHref = '/login?cocina=1';

export function kitchenStaffLoginDestination(
  user: Parameters<typeof canViewKitchenTv>[0],
  search: string,
): '/cocina' | null {
  const entry = new URLSearchParams(search).getAll('cocina');
  // The query selects one fixed destination; it is never parsed as a URL.
  return entry.length === 1 && entry[0] === '1' && canViewKitchenTv(user) ? '/cocina' : null;
}

export function kitchenModifierLabels(snapshot: unknown): string[] {
  if (!Array.isArray(snapshot)) return [];
  return snapshot.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    if ('label' in entry && typeof entry.label === 'string' && entry.label.trim()) return [entry.label];
    if ('name' in entry && typeof entry.name === 'string' && entry.name.trim()) return [entry.name];
    return [];
  });
}

const completeSnapshotSchema = z.object({
  items: z.array(kitchenTvOrderSchema).max(10000),
  page: z.literal(1), limit: z.literal(10000), total: z.number().int().min(0).max(10000),
  snapshotComplete: z.literal(true),
});

export function parseCompleteKitchenSnapshot(payload: unknown): KitchenTvOrder[] {
  const parsed = completeSnapshotSchema.safeParse(payload);
  if (!parsed.success) throw new Error('Respuesta de snapshot de cocina incompatible.');
  const { items, total } = parsed.data;
  if (items.length !== total || new Set(items.map((item) => item.id)).size !== total) {
    throw new Error('La cola completa no coincide con la evidencia del servidor.');
  }
  for (let index = 1; index < items.length; index++) {
    const previous = items[index - 1];
    const current = items[index];
    if (!previous || !current) throw new Error('La cola contiene una posicion incompatible.');
    const before = Date.parse(kitchenQueueOpenedAt(previous));
    const after = Date.parse(kitchenQueueOpenedAt(current));
    if (before > after || (before === after && previous.id > current.id)) {
      throw new Error('La cola no conserva el orden de llegada.');
    }
  }
  return items.filter((item) => item.servedAt === null && item.status !== 'SERVED' && item.status !== 'CANCELLED');
}

// Publish only a complete read. A moving offset queue can overlap/skip rows;
// reject detectable drift and keep the previous successful query snapshot.
export async function fetchAllKitchenTvPages(
  fetchPage: (page: number) => Promise<unknown>,
): Promise<KitchenTvOrder[]> {
  const result: KitchenTvOrder[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  for (let number = 1; number <= 100; number++) {
    const parsed = pageSchema.safeParse(await fetchPage(number));
    if (!parsed.success) throw new Error('Respuesta de cola incompatible. Actualiza la pantalla.');
    const page = parsed.data;
    if (page.page !== number || (total !== undefined && total !== page.total)) {
      throw new Error('La cola cambio durante la lectura de paginas. Actualizando de nuevo.');
    }
    total = page.total;
    if (total > 10000) throw new Error('La cola supera el limite seguro de 10000 comandas.');
    const expected = Math.min(100, total - result.length);
    if (page.items.length !== expected) throw new Error('Pagina de cola incompleta. Actualizando de nuevo.');
    for (const item of page.items) {
      if (ids.has(item.id)) throw new Error('La cola cambio entre paginas. Actualizando de nuevo.');
      ids.add(item.id);
      result.push(item);
    }
    if (result.length === total) {
      return result.filter((order) => order.servedAt === null &&
        order.status !== 'SERVED' && order.status !== 'CANCELLED');
    }
  }
  throw new Error('No se pudo leer la cola completa dentro del limite de paginas.');
}
