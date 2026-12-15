'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { KitchenBoardOrder } from './kitchen-queue';
import { fitKitchenCards, type KitchenBoardCard } from './kitchen-card-layout';
import { kitchenCounterCustomerDetail, kitchenDestination, kitchenHeaderDetail, kitchenService } from './kitchen-display';

export function useKitchenDisplay(orders: KitchenBoardOrder[]) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const measurementRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<{
    cards: KitchenBoardCard[]; columns: number; rows: number; capacity: number; waitingCount: number;
    ready: boolean; error: string | null; contentWarning?: string;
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
      const detailProbe = host.querySelector<HTMLElement>('[data-measure="detail"]')!;
      const counterCustomerProbe = host.querySelector<HTMLElement>('[data-measure="counter-customer"]')!;
      const turn = host.querySelector<HTMLElement>('[data-measure="turn"]')!;
      const probe = host.querySelector<HTMLElement>('[data-measure="block"]')!;
      const destination = host.querySelector<HTMLElement>('[data-measure="destination"]')!;
      const badge = host.querySelector<HTMLElement>('[data-measure="badge"]')!;
      const created = host.querySelector<HTMLElement>('[data-measure="created"]')!;
      const elapsed = host.querySelector<HTMLElement>('[data-measure="elapsed"]')!;
      const heightCache = new Map<string, number>();
      try {
        let measuredBlocks = 0;
        let lastWidth = 0;
        const result = fitKitchenCards(orders, { width, height, scale, measure: (order, position, blocks, geometry) => {
          if (lastWidth !== geometry.cardWidth) heightCache.clear();
          lastWidth = geometry.cardWidth;
          host.style.width = `${geometry.cardWidth}px`;
          title.textContent = kitchenDestination(order);
          turn.textContent = `Turno ${position}`;
          destination.textContent = kitchenService(order).label;
          badge.hidden = position > 2;
          badge.textContent = position === 1 ? 'LÍDER' : position === 2 ? 'SIGUIENTE' : '';
          created.textContent = 'Creada 12:59 PM';
          elapsed.textContent = 'SIN TIEMPO · 999999 d 23 h 59 min';
          const detail = kitchenHeaderDetail(order);
          detailProbe.hidden = !detail;
          detailProbe.dataset.detail = detail?.kind ?? '';
          detailProbe.textContent = detail?.text ?? '';
          const counterCustomer = kitchenCounterCustomerDetail(order);
          counterCustomerProbe.hidden = !counterCustomer;
          counterCustomerProbe.textContent = counterCustomer ?? '';
          const headerHeight = Math.ceil(header.getBoundingClientRect().height);
          const content = blocks.reduce((sum, block) => {
            const key = `${block.kind}:${block.text}`;
            let measured = heightCache.get(key);
            if (measured === undefined) {
              if (++measuredBlocks > 60000) throw new Error('El contenido supera el limite seguro de medicion.');
              probe.dataset.kind = block.kind;
              probe.textContent = '';
              if (block.kind === 'quick') {
                for (const label of block.text.split(' · ')) {
                  const chip = document.createElement('span');
                  chip.textContent = label;
                  probe.appendChild(chip);
                }
              } else probe.textContent = block.text;
              measured = Math.ceil(probe.getBoundingClientRect().height);
              if (!Number.isFinite(measured) || measured <= 0) throw new Error('Medicion de contenido incompatible.');
              heightCache.set(key, measured);
            }
            return sum + measured;
          }, 0);
          return { header: headerHeight, content };
        } });
        setLayout({ ...result, ready: true, error: null });
      } catch (error) {
        setLayout({ cards: [], columns: 1, rows: 1, capacity: 0, waitingCount: orders.length,
          ready: true, error: error instanceof Error ? error.message : 'No se pudo medir la pantalla.' });
      } finally {
        // Keep probes textless between synchronous measurements, so text/role
        // locators cannot mistake hidden templates for visible kitchen tickets.
        for (const element of [title, detailProbe, turn, probe, destination, badge, created, elapsed]) element.textContent = '';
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
