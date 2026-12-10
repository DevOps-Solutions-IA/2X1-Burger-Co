import { kitchenModifierLabels, kitchenQueueOpenedAt, kitchenTypeLabels, type KitchenBoardOrder } from './kitchen-queue';

export type KitchenBlock = { sourceId: string; offset: number; kind: 'item' | 'modifier' | 'note' | 'context'; text: string; itemContext?: string };
export type KitchenFragment = {
  key: string; order: KitchenBoardOrder; position: number; part: number; parts: number; blocks: KitchenBlock[]; context: KitchenBlock | null;
};
export type KitchenPage = KitchenFragment[];
export type KitchenCursor = { key: string | null; orderId?: string; index: number };
type Geometry = {
  height: number; columns: number;
  measureHeader: (order: KitchenBoardOrder, position: number) => number;
  measureBlock: (block: KitchenBlock) => number;
};

export function kitchenDestination(order: KitchenBoardOrder) {
  if (order.type === 'DINE_IN') return order.table?.label ?? 'Sin mesa asignada';
  if (order.type === 'DELIVERY') return kitchenTypeLabels.DELIVERY;
  return order.counterLabel || kitchenTypeLabels[order.type];
}

// The public queue supplies a restricted counterCustomerLabel, never raw customerName.
export function kitchenCounterCustomerDetail(order: KitchenBoardOrder): string | null {
  if (order.type !== 'COUNTER' && order.type !== 'TAKEAWAY') return null;
  const customer = (order.counterCustomerLabel ?? order.customerName)?.trim();
  return customer ? 'Cliente: ' + customer : null;
}

export function kitchenWaiterLabel(order: KitchenBoardOrder) {
  if (order.type !== 'DINE_IN' && order.type !== 'TAKEAWAY') return null;
  return order.waiterLabel ?? order.assignedWaiter?.fullName ?? null;
}

export function kitchenHeaderDetail(order: KitchenBoardOrder): { kind: 'customer' | 'waiter'; text: string } | null {
  if (order.type === 'DELIVERY') {
    // The anonymous device snapshot never includes a customer's name.
    const customer = order.customerName?.trim();
    return customer ? { kind: 'customer', text: `Cliente: ${customer}` } : null;
  }
  const waiter = kitchenWaiterLabel(order);
  return waiter ? { kind: 'waiter', text: `Mesero: ${waiter}` } : null;
}

export function kitchenService(order: Pick<KitchenBoardOrder, 'type'>): { kind: 'pack' | 'table' | 'counter'; label: string } {
  if (order.type === 'TAKEAWAY' || order.type === 'DELIVERY') return { kind: 'pack', label: 'Para empacar' };
  return order.type === 'DINE_IN' ? { kind: 'table', label: 'En mesa' } : { kind: 'counter', label: 'Venta directa' };
}

export function formatKitchenElapsed(order: string | Pick<KitchenBoardOrder, 'openedAt' | 'kitchenPendingSince'>, now = Date.now()) {
  const timestamp = Date.parse(typeof order === 'string' ? order : kitchenQueueOpenedAt(order));
  if (!Number.isFinite(timestamp)) return '--';
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  return `${days ? `${days} d ` : ''}${hours || days ? `${hours} h ` : ''}${minutes % 60} min`;
}

// Commercial timing policy: display only; the canonical queue remains authoritative.
export const KITCHEN_TIMING_MINUTES = { attention: 20, delayed: 25 } as const;
export type KitchenTiming = { attention: number; delayed: number };
export function kitchenTimingStatus(openedAt: string, now: number | undefined, policy: KitchenTiming = KITCHEN_TIMING_MINUTES) {
  const start = Date.parse(openedAt);
  if (now === undefined || !Number.isFinite(now) || !Number.isFinite(start) || start > now) {
    return { state: 'unknown', label: 'SIN TIEMPO', elapsed: '--' } as const;
  }
  const elapsed = formatKitchenElapsed(openedAt, now);
  const minutes = (now - start) / 60000;
  if (minutes >= policy.delayed) return { state: 'delayed', label: 'RETRASO', elapsed } as const;
  if (minutes >= policy.attention) return { state: 'attention', label: 'ATENCIÓN', elapsed } as const;
  return { state: 'normal', label: 'NORMAL', elapsed } as const;
}

export function kitchenBogotaTime(value: string | Date, seconds = false) {
  return new Date(value).toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' as const } : {}),
    hour12: true, timeZone: 'America/Bogota',
  });
}

export function kitchenCreationHour(openedAt: string) { return kitchenBogotaTime(openedAt); }

export function kitchenOrderBlocks(order: KitchenBoardOrder): KitchenBlock[] {
  if (order.preparationBlocked === 'KITCHEN_BASELINE_INVALID' ||
    order.preparationBlocked === 'KITCHEN_SERVED_QUANTITY_PROTECTED') {
    return [{ sourceId: `${order.id}:preparation-blocked`, offset: 0, kind: 'context',
      text: 'Comanda requiere validaci\u00f3n de cocina; no preparar cantidades sin confirmar.' }];
  }
  const blocks: KitchenBlock[] = [];
  const add = (sourceId: string, kind: KitchenBlock['kind'], text: string, itemContext?: string) =>
    blocks.push({ sourceId, kind, text, offset: 0, itemContext });
  for (const item of order.items) {
    // Bound only the repeated context, never the actual product source text.
    const name = item.product.name.length > 80 ? `${item.product.name.slice(0, 80).replace(/[\uD800-\uDBFF]$/, '')}...` : item.product.name;
    const context = `${item.quantity} x ${name}`;
    add(`${item.id}:item`, 'item', `${item.quantity} x ${item.product.name}`, context);
    kitchenModifierLabels(item.modifiersSnapshot).forEach((label, index) => add(`${item.id}:modifier:${index}`, 'modifier', label, context));
    if (item.notes) add(`${item.id}:note`, 'note', `Nota de producto: ${item.notes}`, context);
  }
  if (order.notes) add(`${order.id}:note`, 'note', `Nota de comanda: ${order.notes}`);
  return blocks;
}

// Each column is one full-height fragment. Oversize rows are split by measured
// prefix height, never by guessed character counts or reduced font sizes.
export function paginateKitchenOrders(orders: KitchenBoardOrder[], geometry: Geometry): KitchenPage[] {
  const fragments: KitchenFragment[] = [];
  let characters = 0;
  let blockCount = 0;
  let measurements = 0;
  const measured = (block: KitchenBlock) => {
    if (++measurements > 60000) throw new Error('El contenido supera el limite seguro de medicion.');
    const height = geometry.measureBlock(block);
    if (!Number.isFinite(height) || height <= 0) throw new Error('Medicion de contenido incompatible.');
    return height;
  };
  if (!Number.isFinite(geometry.height) || geometry.height <= 0 || !Number.isInteger(geometry.columns) || geometry.columns < 1) {
    throw new Error('No hay espacio suficiente en esta pantalla.');
  }
  for (const [index, order] of orders.entries()) {
    const blocks = kitchenOrderBlocks(order);
    characters += blocks.reduce((sum, block) => sum + block.text.length, 0);
    blockCount += blocks.length;
    if (characters > 600000 || blockCount > 20000 || orders.length > 10000 ||
      kitchenDestination(order).length > 512 || (kitchenHeaderDetail(order)?.text.length ?? 0) > 520 || (kitchenCounterCustomerDetail(order)?.length ?? 0) > 520 || (order.number?.length ?? 0) > 256 || (order.assignedWaiter?.fullName.length ?? 0) > 512) {
      throw new Error('El contenido supera el limite seguro de pantalla; no se ha recortado.');
    }
    const available = geometry.height - geometry.measureHeader(order, index + 1);
    if (!Number.isFinite(available) || available < 48) throw new Error('No hay espacio suficiente en esta pantalla para una comanda legible.');
    const parts: { blocks: KitchenBlock[]; context: KitchenBlock | null }[] = [];
    let current: KitchenBlock[] = [];
    let context: KitchenBlock | null = null;
    let used = 0;
    const flush = () => { if (current.length) parts.push({ blocks: current, context }); current = []; context = null; used = 0; };
    for (const original of blocks) {
      let block = original;
      while (block.text.length) {
        if (parts.length + fragments.length > 20000) throw new Error('El contenido supera el limite seguro de partes.');
        if (!current.length && block.itemContext && (block.kind !== 'item' || block.offset > 0)) {
          context = { sourceId: `${block.sourceId}:context`, kind: 'context', offset: 0, text: `Continua: ${block.itemContext}` };
          used = measured(context);
        }
        const height = measured(block);
        if (height <= available - used) { current.push(block); used += height; break; }
        if (current.length) { flush(); continue; }
        // Binary search a Unicode-safe prefix. Keep every character, including
        // whitespace/newlines; continuation blocks retain their source identity.
        let low = 1;
        let high = block.text.length;
        let end = 0;
        while (low <= high) {
          const midpoint = Math.floor((low + high) / 2);
          const boundary = /[\uD800-\uDBFF]/.test(block.text.charAt(midpoint - 1)) ? midpoint - 1 : midpoint;
          if (boundary > 0 && measured({ ...block, text: block.text.slice(0, boundary) }) <= available - used) {
            end = boundary; low = midpoint + 1;
          } else high = midpoint - 1;
        }
        if (!end) throw new Error('No hay espacio suficiente para mostrar el contenido sin recortes.');
        current.push({ ...block, text: block.text.slice(0, end) });
        flush();
        block = { ...block, text: block.text.slice(end), offset: block.offset + end };
      }
    }
    flush();
    if (!parts.length) parts.push({ blocks: [], context: null });
    parts.forEach((part, partIndex) => fragments.push({
      key: JSON.stringify([order.id, part.blocks[0]?.sourceId ?? '', part.blocks[0]?.offset ?? 0]),
      order, position: index + 1, part: partIndex + 1, parts: parts.length, blocks: part.blocks, context: part.context,
    }));
  }
  const pages: KitchenPage[] = [];
  for (let index = 0; index < fragments.length; index += geometry.columns) pages.push(fragments.slice(index, index + geometry.columns));
  return pages;
}

export function kitchenPageIndex(pages: KitchenPage[], cursor: KitchenCursor) {
  const exact = pages.findIndex((page) => page.some((fragment) => fragment.key === cursor.key));
  if (exact >= 0) return exact;
  const sameOrder = pages.findIndex((page) => page.some((fragment) => fragment.order.id === cursor.orderId));
  return sameOrder >= 0 ? sameOrder : Math.min(cursor.index, Math.max(0, pages.length - 1));
}
