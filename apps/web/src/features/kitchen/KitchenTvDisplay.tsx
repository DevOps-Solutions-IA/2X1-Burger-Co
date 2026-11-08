'use client';

import { useEffect, useRef, useState } from 'react';
import { kitchenQueueOpenedAt, type KitchenTvOrder } from './kitchen-queue';
import { formatKitchenElapsed, kitchenBogotaTime, kitchenCreationHour, kitchenDestination, type KitchenFragment } from './kitchen-display';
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

function Elapsed({ openedAt, measuring = false }: { openedAt: string; measuring?: boolean }) {
  const [now, setNow] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (measuring) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [measuring]);
  return <span className={styles.elapsed} data-measure={measuring ? 'elapsed' : undefined} suppressHydrationWarning>{measuring ? '' : formatKitchenElapsed(openedAt, now)}</span>;
}

function TicketHeader({ order, position, measuring = false }: {
  order: KitchenTvOrder; position: number; measuring?: boolean;
}) {
  return <header className={styles.ticketHeader} data-measure="header" data-testid={measuring ? undefined : 'kitchen-ticket-header'}>
    <div className={styles.titleRow}>
      <h2 className={styles.title} data-measure="title" data-testid={measuring ? undefined : 'kitchen-ticket-title'}>{measuring ? '' : kitchenDestination(order)}</h2>
      <div className={styles.ticketTop}>
        {position <= 2 ? <span className={styles.badge} data-measure="badge">{measuring ? '' : position === 2 ? 'SIGUIENTE' : 'LÍDER'}</span> : null}
        <span data-measure="turn">{measuring ? '' : `Turno ${position}`}</span>
      </div>
    </div>
    <div className={styles.identity}>
      <p className={styles.reference} data-measure="reference">{measuring ? '' : `Referencia ${order.number}`}</p>
      <p className={styles.waiter} data-measure="waiter" hidden={order.type !== 'DINE_IN' || !order.assignedWaiter}>
        {measuring ? '' : `Mesero: ${order.assignedWaiter?.fullName ?? ''}`}
      </p>
    </div>
    <div className={styles.timing}>
      <time dateTime={order.openedAt} data-measure="created">{measuring ? '' : `Creada ${kitchenCreationHour(order.openedAt)}`}</time>
      <Elapsed openedAt={kitchenQueueOpenedAt(order)} measuring={measuring} />
    </div>
  </header>;
}

function fragmentIndex(fragments: KitchenFragment[], cursor: { key: string | null; index: number }) {
  const exact = fragments.findIndex((fragment) => fragment.key === cursor.key);
  return exact >= 0 ? exact : Math.min(cursor.index, Math.max(0, fragments.length - 1));
}

function Ticket({ order, position, fragments }: { order: KitchenTvOrder; position: number; fragments: KitchenFragment[] }) {
  const [cursor, setCursor] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });
  const fragmentsRef = useRef(fragments);
  useEffect(() => { fragmentsRef.current = fragments; }, [fragments]);
  const rotating = fragments.length > 1;
  useEffect(() => {
    if (!rotating) return;
    // Snapshot refreshes must not restart this order's reading interval.
    const timer = window.setInterval(() => setCursor((current) => {
      const latest = fragmentsRef.current;
      const next = (fragmentIndex(latest, current) + 1) % Math.max(1, latest.length);
      return { key: latest[next]?.key ?? null, index: next };
    }), 12000);
    return () => window.clearInterval(timer);
  }, [rotating]);
  const fragment = fragments[fragmentIndex(fragments, cursor)];
  if (!fragment) return null;
  return <li className={styles.ticket} data-testid="kitchen-ticket" data-order-id={order.id}
    data-part={fragment.part} data-parts={fragment.parts} data-position={position}>
    <article aria-label={`Comanda ${order.number}, parte ${fragment.part} de ${fragment.parts}`}>
      <TicketHeader order={order} position={position} />
      <div className={styles.blocks} data-testid="kitchen-ticket-content">
        {fragment.context ? <p className={styles.block} data-kind="context" data-testid="kitchen-product-context">{fragment.context.text}</p> : null}
        {fragment.blocks.map((block) => <p className={styles.block} data-kind={block.kind}
          data-source-id={block.sourceId} data-offset={block.offset} key={`${block.sourceId}:${block.offset}`}>{block.text}</p>)}
      </div>
      {fragment.parts > 1 ? <footer className={styles.ticketFooter}>
        <div className={styles.partProgress} aria-hidden="true"><span style={{ width: `${fragment.part / fragment.parts * 100}%` }} /></div>
        <span className={styles.part} data-testid="kitchen-ticket-part">{fragment.part}/{fragment.parts}</span>
      </footer> : null}
    </article>
  </li>;
}

export function KitchenTvDisplay({ orders, warning }: { orders: KitchenTvOrder[]; warning?: string }) {
  const { cards, columns, rows, capacity, waitingCount, viewportRef, measurementRef, ready, error } = useKitchenDisplay(orders);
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
        {cards.map((card) => <Ticket key={card.order.id} {...card} />)}
      </ol> : null}
    </div>
    <footer className={styles.pageFooter} data-testid="kitchen-page-status" aria-hidden={!ready || !!error || (waitingCount === 0 && !warning)}>
      {ready && !error && warning ? <span role="alert" className={styles.queueWarning}>{warning}</span> : null}
      {ready && !error && waitingCount > 0 ? <span>{waitingCount} en espera</span> : null}
    </footer>
    <div className={styles.measurement} ref={measurementRef} aria-hidden="true" inert data-testid="kitchen-measurement">
      {orders[0] ? <article className={styles.ticket}>
        <TicketHeader order={orders[0]} position={1} measuring />
        <div className={styles.blocks}><p className={styles.block} data-kind="item" data-measure="block" /></div>
        <span className={styles.part} data-measure="part" />
      </article> : null}
    </div>
  </section>;
}
