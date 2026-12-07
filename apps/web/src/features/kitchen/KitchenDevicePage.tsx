'use client';

import { KitchenBoardFrame } from './KitchenTvPage';
import { KitchenTvDisplay } from './KitchenTvDisplay';
import { useKitchenAlerts } from './useKitchenAlerts';
import { useKitchenDeviceQueue } from './useKitchenDeviceQueue';
import styles from './kitchen-display.module.css';

const noOrders: [] = [];

export function KitchenDevicePage() {
  const queue = useKitchenDeviceQueue();
  const snapshot = queue.state === 'current' ? queue : undefined;
  const open = snapshot?.cashState === 'OPEN';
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

  const activateAudio = snapshot && (audio.status === 'blocked' || audio.status === 'checking')
    ? <button type="button" onClick={() => void audio.enableAudio()}
        className="min-h-11 rounded bg-stone-100 px-4 py-2 text-stone-900">Activar sonido</button>
    : null;

  return (
    <KitchenBoardFrame pending={open ? snapshot.orders.length : undefined}
      diagnostic={diagnostics[queue.state]} audioStatus={audio.status} actions={activateAudio}>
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
      {open && snapshot.orders.length > 0 ? <KitchenTvDisplay key={snapshot.sessionKey} orders={snapshot.orders}
        policy={snapshot.timing} /> : null}
    </KitchenBoardFrame>
  );
}
