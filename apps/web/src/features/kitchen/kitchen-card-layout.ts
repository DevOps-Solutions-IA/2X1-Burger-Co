import { kitchenBoardAlternatives, kitchenBoardGeometry, type KitchenBoardGeometry } from './kitchen-board';
import { kitchenCounterCustomerDetail, kitchenDestination, kitchenHeaderDetail, kitchenOrderBlocks, type KitchenBlock } from './kitchen-display';
import type { KitchenBoardOrder } from './kitchen-queue';

export type KitchenBoardCard = { order: KitchenBoardOrder; position: number; blocks: KitchenBlock[]; autoScroll: boolean };
type Options = {
  width: number; height: number; scale: number;
  measure: (order: KitchenBoardOrder, position: number, blocks: KitchenBlock[], geometry: KitchenBoardGeometry) => {
    header: number; content: number;
  };
};

/** Fit a FIFO prefix as whole tickets; only an oversized single ticket may scroll. */
export function fitKitchenCards(orders: KitchenBoardOrder[], options: Options) {
  const { width, height, scale, measure } = options;
  if (orders.length > 10000) throw new Error('El contenido supera el limite seguro de pantalla.');
  if (!orders.length) return { cards: [] as KitchenBoardCard[], columns: 1, rows: 1, capacity: 0, waitingCount: 0 };
  let lastCapacity = Infinity;
  const prepared = orders.slice(0, 12).map(order => ({ order, blocks: kitchenOrderBlocks(order) }));
  // A 1280×720 display has one usable row after the TV header. Keep two
  // comfortably sized FIFO tickets, even when an unusually short third order
  // could mathematically fit. Content is never discarded: the remainder waits.
  const maximumVisible = width <= 1300 && height <= 720 ? 2 : 12;
  let contentWarning: string | undefined;
  for (let requested = Math.min(maximumVisible, orders.length); requested >= 1; requested--) {
    const preferred = kitchenBoardGeometry(requested, width, height, scale);
    if (preferred.capacity >= lastCapacity) continue;
    lastCapacity = preferred.capacity;
    const visible = prepared.slice(0, preferred.capacity);
    if (visible.reduce((sum, card) => sum + card.blocks.length, 0) > 20000 ||
      visible.reduce((sum, card) => sum + card.blocks.reduce((total, block) => total + block.text.length, 0), 0) > 600000 ||
      visible.some(({ order }) => kitchenDestination(order).length > 512 || (kitchenHeaderDetail(order)?.text.length ?? 0) > 520 || (kitchenCounterCustomerDetail(order)?.length ?? 0) > 520 || (order.number?.length ?? 0) > 256 || (order.assignedWaiter?.fullName.length ?? 0) > 512)) {
      contentWarning = 'Contenido extenso en espera; requiere revision de cocina.';
      continue;
    }
    for (const geometry of kitchenBoardAlternatives(preferred, width, height, scale)) {
      const cards: KitchenBoardCard[] = [];
      for (const { order, blocks } of visible) {
        const position = cards.length + 1;
        const { header, content } = measure(order, position, blocks, geometry);
        if (![header, content].every(value => Number.isFinite(value) && value >= 0)) throw new Error('Medicion de contenido incompatible.');
        const available = Math.floor(geometry.cardHeight) - header - 40 * scale;
        if (available < 48 * scale || (content > available && geometry.capacity > 1)) break;
        cards.push({ order, position, blocks, autoScroll: content > available });
      }
      if (cards.length === geometry.capacity) return { cards, columns: geometry.columns, rows: geometry.rows, capacity: geometry.capacity, waitingCount: orders.length - geometry.capacity, contentWarning };
    }
  }
  throw new Error(contentWarning ?? 'No hay espacio suficiente para una comanda legible.');
}
