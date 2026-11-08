'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { KitchenTvOrder } from './kitchen-queue';
import { kitchenBoardGeometry } from './kitchen-board';
import { kitchenDestination, kitchenOrderBlocks, paginateKitchenOrders, type KitchenFragment } from './kitchen-display';

export type KitchenBoardCard = { order: KitchenTvOrder; position: number; fragments: KitchenFragment[] };

export function useKitchenDisplay(orders: KitchenTvOrder[]) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const measurementRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<{
    cards: KitchenBoardCard[]; columns: number; rows: number; capacity: number; waitingCount: number;
    ready: boolean; error: string | null;
  }>(
    { cards: [], columns: 1, rows: 1, capacity: 0, waitingCount: 0, ready: false, error: null },
  );

  useLayoutEffect(() => {
    if (!orders.length) {
      setLayout(current => current.ready && !current.cards.length && !current.capacity && !current.waitingCount && !current.error
        ? current : { cards: [], columns: 1, rows: 1, capacity: 0, waitingCount: 0, ready: true, error: null });
      return;
    }
    const viewport = viewportRef.current;
    const host = measurementRef.current;
    if (!viewport || !host) return;
    let frame = 0;
    let disposed = false;
    let lastSize = '';
    const measure = (force = false) => {
      const { width, height } = viewport.getBoundingClientRect();
      const size = `${Math.floor(width)}:${Math.floor(height)}`;
      if (!force && size === lastSize) return;
      lastSize = size;
      const scale = Number.parseFloat(getComputedStyle(viewport).fontSize) / 20;
      const header = host.querySelector<HTMLElement>('[data-measure="header"]')!;
      const title = host.querySelector<HTMLElement>('[data-measure="title"]')!;
      const reference = host.querySelector<HTMLElement>('[data-measure="reference"]')!;
      const waiter = host.querySelector<HTMLElement>('[data-measure="waiter"]')!;
      const turn = host.querySelector<HTMLElement>('[data-measure="turn"]')!;
      const probe = host.querySelector<HTMLElement>('[data-measure="block"]')!;
      const part = host.querySelector<HTMLElement>('[data-measure="part"]')!;
      const badge = host.querySelector<HTMLElement>('[data-measure="badge"]')!;
      const created = host.querySelector<HTMLElement>('[data-measure="created"]')!;
      const elapsed = host.querySelector<HTMLElement>('[data-measure="elapsed"]')!;
      const heightCache = new Map<string, number>();
      try {
        let lastCapacity = Infinity;
        let measuredBlocks = 0;
        let fitted = false;
        let lastSpaceError: Error | undefined;
        // At most twelve attempts. Tall headers reduce density, not font size;
        // malformed content/measurements never become a misleading partial board.
        for (let requested = Math.min(12, orders.length); requested >= 1; requested--) {
          const geometry = kitchenBoardGeometry(requested, width, height, scale);
          if (geometry.capacity >= lastCapacity) continue;
          lastCapacity = geometry.capacity;
          heightCache.clear(); // A different column count changes wrapping.
          host.style.width = `${geometry.cardWidth}px`;
          const visible = orders.slice(0, geometry.capacity);
          const blocks = visible.flatMap(kitchenOrderBlocks);
          if (blocks.length > 20000 || blocks.reduce((sum, block) => sum + block.text.length, 0) > 600000) {
            throw new Error('El contenido supera el limite seguro de pantalla; no se ha recortado.');
          }
          try {
            // One order per equal cell. Only its content parts rotate, never its FIFO identity.
            const cards = visible.map((order, index) => {
              const position = index + 1;
              const fragments = paginateKitchenOrders([order], {
                columns: 1,
                // Card borders/body gutters + content pager; header measured separately.
                height: Math.floor(geometry.cardHeight) - 68 * scale,
                measureHeader: () => {
                  title.textContent = kitchenDestination(order);
                  reference.textContent = `Referencia ${order.number}`;
                  turn.textContent = `Turno ${position}`;
                  part.textContent = 'Parte 99999/99999';
                  badge.textContent = position === 1 ? 'LIDER' : position === 2 ? 'SIGUIENTE' : '';
                  created.textContent = 'Creada 12:59 PM';
                  elapsed.textContent = '999999 d 23 h 59 min';
                  waiter.hidden = order.type !== 'DINE_IN' || !order.assignedWaiter;
                  waiter.textContent = `Mesero: ${order.assignedWaiter?.fullName ?? ''}`;
                  return Math.ceil(header.getBoundingClientRect().height);
                },
                measureBlock: (block) => {
                  const key = `${block.kind}:${block.text}`;
                  const cached = heightCache.get(key);
                  if (cached !== undefined) return cached;
                  if (++measuredBlocks > 60000) throw new Error('El contenido supera el limite seguro de medicion.');
                  probe.dataset.kind = block.kind;
                  probe.textContent = block.text;
                  const measured = Math.ceil(probe.getBoundingClientRect().height);
                  heightCache.set(key, measured);
                  return measured;
                },
              }).flat().map(fragment => ({ ...fragment, position }));
              return { order, position, fragments };
            });
            setLayout({ cards, columns: geometry.columns, rows: geometry.rows, capacity: geometry.capacity,
              waitingCount: orders.length - geometry.capacity, ready: true, error: null });
            fitted = true;
            break;
          } catch (error) {
            if (!(error instanceof Error) || !/No hay espacio suficiente/.test(error.message)) throw error;
            lastSpaceError = error;
          }
        }
        if (!fitted) throw lastSpaceError ?? new Error('No hay espacio suficiente para una comanda legible.');
      } catch (error) {
        setLayout({ cards: [], columns: 1, rows: 1, capacity: 0, waitingCount: orders.length,
          ready: true, error: error instanceof Error ? error.message : 'No se pudo medir la pantalla.' });
      } finally {
        // Keep probes textless between synchronous measurements, so text/role
        // locators cannot mistake hidden templates for visible kitchen tickets.
        for (const element of [title, reference, waiter, turn, probe, part, badge, created, elapsed]) element.textContent = '';
      }
    };
    const schedule = (force = false) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!disposed) measure(force); });
    };
    const observer = new ResizeObserver(() => schedule());
    observer.observe(viewport);
    const fontsChanged = () => schedule(true);
    document.fonts?.addEventListener('loadingdone', fontsChanged);
    void document.fonts?.ready.then(() => { if (!disposed) schedule(true); });
    schedule(true);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', fontsChanged);
    };
  }, [orders]);

  return { ...layout, viewportRef, measurementRef };
}
