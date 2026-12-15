'use client';

import { useEffect, useRef, useState } from 'react';
import { kitchenQueueOpenedAt, type KitchenBoardOrder } from './kitchen-queue';
import { type KitchenTiming, kitchenTimingStatus, kitchenBogotaTime, kitchenCreationHour, kitchenCounterCustomerDetail, kitchenDestination, kitchenHeaderDetail, kitchenService } from './kitchen-display';
import type { KitchenBoardCard } from './kitchen-card-layout';
import { useKitchenContentScroll } from './useKitchenContentScroll';
import { useKitchenDisplay } from './useKitchenDisplay';
import { useKitchenBoardMotion } from './useKitchenBoardMotion';
import styles from './kitchen-display.module.css';

export function KitchenClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <time className={styles.clock} suppressHydrationWarning aria-label="Hora de Colombia">
    {now ? kitchenBogotaTime(now, true) : '--:--:--'}
  </time>;
}

function Elapsed({ openedAt, measuring = false, policy }: { openedAt: string; measuring?: boolean; policy?: KitchenTiming }) {
  const [now, setNow] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (measuring) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [measuring]);
  const timing = kitchenTimingStatus(openedAt, now, policy);
  return <span className={styles.elapsed} data-measure={measuring ? 'elapsed' : undefined}
    data-testid={measuring ? undefined : 'kitchen-timing'} data-timing={measuring ? undefined : timing.state}
    suppressHydrationWarning>{measuring ? '' : `${timing.label} · ${timing.elapsed}`}</span>;
}

function TicketHeader({ order, position, measuring = false, policy }: {
  order: KitchenBoardOrder; position: number; measuring?: boolean; policy?: KitchenTiming;
}) {
  const detail = kitchenHeaderDetail(order);
  const counterCustomer = kitchenCounterCustomerDetail(order);
  return <header className={styles.ticketHeader} data-measure="header" data-testid={measuring ? undefined : 'kitchen-ticket-header'}>
    <div className={styles.titleRow}>
      <h2 className={styles.title} data-measure="title" data-testid={measuring ? undefined : 'kitchen-ticket-title'}>{measuring ? '' : kitchenDestination(order)}</h2>
      <div className={styles.ticketTop}>
        {position <= 2 ? <span className={styles.badge} data-measure="badge">{measuring ? '' : position === 2 ? 'SIGUIENTE' : 'LÍDER'}</span> : null}
        <span data-measure="turn">{measuring ? '' : `Turno ${position}`}</span>
      </div>
    </div>
    <div className={styles.identity}>
      <span className={styles.destination} data-measure="destination">{measuring ? '' : kitchenService(order).label}</span>
      <p className={styles.waiter} data-measure="detail" data-detail={detail?.kind} hidden={!detail}
        data-testid={measuring || detail?.kind !== 'customer' ? undefined : 'kitchen-ticket-customer'}>
        {measuring ? '' : detail?.text}
      </p>
      <p className={styles.waiter} data-measure="counter-customer" data-detail="customer" hidden={!counterCustomer}
        data-testid={measuring || !counterCustomer ? undefined : 'kitchen-ticket-customer'}>
        {measuring ? '' : counterCustomer}
      </p>
    </div>
    <div className={styles.timing}>
      <time dateTime={order.openedAt} data-measure="created">{measuring ? '' : `Creada ${kitchenCreationHour(order.openedAt)}`}</time>
      <Elapsed openedAt={kitchenQueueOpenedAt(order)} measuring={measuring} policy={policy} />
    </div>
  </header>;
}

function Ticket({ order, position, blocks, autoScroll, policy }: KitchenBoardCard & { policy?: KitchenTiming }) {
  const contentRef = useRef<HTMLDivElement>(null);
  useKitchenContentScroll(contentRef, autoScroll, `${order.id}:${order.kitchenRoundId ?? ''}`);
  return <li className={styles.ticket} data-testid="kitchen-ticket" data-order-id={order.id}
    data-service={kitchenService(order).kind} data-auto-scroll={autoScroll} data-position={position}>
    <article aria-label={`Comanda ${kitchenDestination(order)}, turno ${position}`}>
      <TicketHeader order={order} position={position} policy={policy} />
      <div className={styles.blocks} ref={contentRef} data-testid="kitchen-ticket-content">
        {blocks.map((block) => <p className={styles.block} data-kind={block.kind}
          data-source-id={block.sourceId} data-offset={block.offset} key={`${block.sourceId}:${block.offset}`}>{block.kind === 'quick' ? block.text.split(' · ').map((label, i) => <span key={i}>{label}</span>) : block.text}</p>)}
      </div>
    </article>
  </li>;
}

export function KitchenTvDisplay({ orders, warning, policy }: { orders: KitchenBoardOrder[]; warning?: string; policy?: KitchenTiming }) {
  const { cards, columns, rows, capacity, waitingCount, contentWarning, viewportRef, measurementRef, ready, error } = useKitchenDisplay(orders);
  const boardRef = useRef<HTMLOListElement>(null);
  useKitchenBoardMotion(boardRef, cards.map((card) => card.order.id));
  return <section className={styles.display} data-testid="kitchen-display" aria-label="Cola visual automatica">
    <div className={styles.viewport} ref={viewportRef} data-testid="kitchen-viewport" data-ready={ready}>
      {error ? <p role="alert" className={styles.layoutError}>{error} La cola no esta vacia. Revisa la resolucion de pantalla o el contenido de la comanda.</p> : null}
      {!ready ? <p className={styles.message} role="status">Ajustando comandas a la pantalla...</p> : null}
      {ready && !error ? <ol className={styles.page} ref={boardRef} style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      }} data-testid="kitchen-page" data-columns={columns} data-rows={rows} data-capacity={capacity}
        data-waiting={waitingCount} aria-label="Comandas pendientes por orden de llegada">
        {cards.map((card) => <Ticket key={card.order.id} {...card} policy={policy} />)}
      </ol> : null}
    </div>
    <footer className={styles.pageFooter} data-testid="kitchen-page-status" aria-hidden={!ready || !!error || (waitingCount === 0 && !warning && !contentWarning)}>
      {ready && !error && warning ? <span role="alert" className={styles.queueWarning}>{warning}</span> : null}
      {ready && !error && contentWarning ? <span role="alert" className={styles.queueWarning}>{contentWarning}</span> : null}
      {ready && !error && waitingCount > 0 ? <span>{waitingCount} en espera</span> : null}
    </footer>
    <div className={styles.measurement} ref={measurementRef} aria-hidden="true" inert data-testid="kitchen-measurement">
      {orders[0] ? <article className={styles.ticket}>
        <TicketHeader order={orders[0]} position={1} measuring />
        <div className={styles.blocks}><p className={styles.block} data-kind="item" data-measure="block" /></div>
      </article> : null}
    </div>
  </section>;
}
