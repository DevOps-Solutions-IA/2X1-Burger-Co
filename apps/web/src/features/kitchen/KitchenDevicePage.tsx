'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { KitchenActivateAudio, KitchenBoardFrame } from './KitchenTvPage';
import { KitchenTvDisplay } from './KitchenTvDisplay';
import { useKitchenAlerts } from './useKitchenAlerts';
import { useKitchenDeviceQueue } from './useKitchenDeviceQueue';
import { kitchenPublicPresentation, kitchenStaffLoginHref } from './kitchen-queue';
import styles from './kitchen-display.module.css';

const noOrders: [] = [];

export function KitchenDevicePage({ showStaffLogin = false }: { showStaffLogin?: boolean } = {}) {
  const queue = useKitchenDeviceQueue();
  const snapshot = queue.state === 'current' ? queue : undefined;
  const open = snapshot?.cashState === 'OPEN';
  const orders = useMemo(() => snapshot?.orders.map(kitchenPublicPresentation) ?? noOrders, [snapshot?.orders]);
  const audio = useKitchenAlerts({
    orders: open ? snapshot.orders : noOrders,
    snapshotAt: snapshot?.version ?? 0,
    healthy: open,
    continuityKey: snapshot?.continuityKey ?? 0,
    sessionKey: snapshot?.sessionKey,
  });
  const diagnostics = {
    checking: 'Consultando la cola de cocina…',
    unavailable: 'No se pudo confirmar la cola de cocina. Reintentando automáticamente.',
    ambiguous: 'Hay más de una caja abierta. La cola se mostrará cuando haya una sola caja activa.',
    changing: 'La caja activa está cambiando. Actualizando la cola…',
    current: 'Conexión: consulta automática cada 4 s',
  };

  return (
    <KitchenBoardFrame pending={open ? snapshot.orders.length : undefined}
      diagnostic={diagnostics[queue.state]} audioStatus={audio.status}
      actions={<>
        <span data-testid="kitchen-public-mode">Vista pública · sin nombres</span>
        {snapshot ? <KitchenActivateAudio audio={audio} /> : null}
        {showStaffLogin ? <Link href={kitchenStaffLoginHref} prefetch={false}
          className="inline-flex min-h-11 items-center rounded border border-white/25 px-3 py-2 text-sm font-semibold text-white hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label="Iniciar sesión para ver nombres de meseros y mesas">Ver mesa y mesero con sesión</Link> : null}
      </>}>
      {!snapshot ? <div role={queue.state === 'checking' ? 'status' : 'alert'} className={styles.warning}>
        {diagnostics[queue.state]}
      </div> : null}
      {snapshot && !open ? <section className={styles.empty}>
        <h2>Caja cerrada</h2>
        <p>Esperando la apertura de una caja.</p>
      </section> : null}
      {open && snapshot.orders.length === 0 ? <section className={styles.empty}>
        <h2>Sin comandas pendientes</h2>
      </section> : null}
      {open && snapshot.orders.length > 0 ? <KitchenTvDisplay key={snapshot.sessionKey} orders={orders}
        policy={snapshot.timing} /> : null}
    </KitchenBoardFrame>
  );
}
