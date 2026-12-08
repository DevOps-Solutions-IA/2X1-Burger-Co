'use client';

import type { ReactNode } from 'react';
import { useAuth } from '@/features/auth/auth-provider';
import { canViewKitchenTv } from './kitchen-queue';
import { useKitchenTvQueue } from './useKitchenTvQueue';
import { useKitchenTiming } from './useKitchenTiming';
import { useKitchenAlerts } from './useKitchenAlerts';
import { KitchenClock, KitchenTvDisplay } from './KitchenTvDisplay';
import styles from './kitchen-display.module.css';

export function KitchenStandby() {
  return (
    <main id="main-content" data-testid="kitchen-login-shell"
      className="grid h-dvh w-full place-items-center overflow-hidden bg-black p-6">
      {/* Official identity only; no login prompt, data or controls in standby. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/sidebar-logo.png" alt="2X1 Burger Co." width={500} height={180}
        className="h-auto w-full max-w-[480px] object-contain" />
    </main>
  );
}

export function KitchenTvPage() {
  const { user, loading } = useAuth();
  if (loading || !user || !canViewKitchenTv(user)) {
    return <KitchenStandby />;
  }
  return <KitchenTvBoard />;
}

function KitchenTvBoard() {
  const queue = useKitchenTvQueue({ preparationOnly: true });
  const timing = useKitchenTiming();
  const audio = useKitchenAlerts({
    orders: queue.data ?? [], snapshotAt: queue.dataUpdatedAt,
    healthy: !queue.isError && !queue.isStaleData, continuityKey: queue.continuityKey ?? 0,
  });
  const status = queue.error && typeof queue.error === 'object' && 'status' in queue.error ? queue.error.status : null;
  if (queue.authorizationLost || status === 401 || status === 403) {
    return <KitchenStandby />;
  }
  const hasSnapshot = queue.data !== undefined;
  const unavailable = queue.isError || queue.isStaleData;
  return (
    <KitchenBoardFrame pending={hasSnapshot ? queue.data?.length : undefined} audioStatus={audio.status}
      actions={hasSnapshot && !unavailable ? <KitchenActivateAudio audio={audio} /> : null}
      diagnostic={unavailable ? 'Conexion: vista desactualizada' : !hasSnapshot ? 'Conexion: cargando' :
        queue.streamStatus === 'open' ? 'Conexion: en vivo' : 'Conexion: reconectando / consulta cada 4 s'}>
      {unavailable && !queue.data?.length ? <div role="alert" className={styles.warning}>
        {hasSnapshot ? 'Vista desactualizada. Se conserva la ultima cola confirmada; no asumas que esta al dia.' :
          'No se pudo cargar la cola de cocina. No significa que no haya comandas.'}
        {' '}La pantalla seguira intentando actualizar automaticamente.
      </div> : null}
      {!hasSnapshot && !queue.isError ? <p role="status" className={styles.message}>Cargando cola de cocina...</p> : null}
      {hasSnapshot && queue.data?.length === 0 && !unavailable ? <section className={styles.empty}>
        <h2>Sin comandas pendientes</h2>
      </section> : null}
      {queue.data && queue.data.length > 0 ? <KitchenTvDisplay orders={queue.data} policy={timing.data}
        warning={unavailable ? 'Vista desactualizada. Reintentando.' : timing.isError ? 'Tiempos: no se pudo actualizar la configuración.' : undefined} /> : null}
    </KitchenBoardFrame>
  );
}

export function KitchenActivateAudio({ audio }: {
  audio: Pick<ReturnType<typeof useKitchenAlerts>, 'status' | 'enableAudio'>;
}) {
  if (audio.status !== 'blocked' && audio.status !== 'checking') return null;
  return <button type="button" onClick={() => void audio.enableAudio()}
    className="min-h-11 rounded bg-stone-100 px-4 py-2 text-stone-900">Activar sonido</button>;
}

export function KitchenBoardFrame({ pending, diagnostic, audioStatus, actions, children }: {
  pending?: number; diagnostic: string; audioStatus: ReturnType<typeof useKitchenAlerts>['status']; actions?: ReactNode; children: ReactNode;
}) {
  const audioLabels = { checking: 'Sonido: comprobando', ready: 'Sonido: listo', blocked: 'Sonido: requiere activacion', unavailable: 'Sonido: no disponible' };
  return (
    <main id="main-content" className={styles.board} data-testid="kitchen-board">
      <header className={styles.boardHeader} data-testid="kitchen-board-header">
        <div className={styles.brand}>
          {/* Native image preserves the official asset without a transformation or dependency. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={styles.logo} src="/brand/sidebar-logo.png" width={100} height={72} alt="2X1 Burger Co" />
          <h1 className={styles.heading}>Cocina</h1>
        </div>
        <KitchenClock />
        <div className={styles.health} role="status">
          <p className={styles.pending}><strong data-testid="kitchen-pending-count">{pending ?? '...'}</strong> pendientes por servir</p>
          <p className={`${styles.diagnostic} sr-only`}>{diagnostic}</p>
          <p className={`${styles.diagnostic} sr-only`} data-testid="kitchen-audio-status" data-audio-state={audioStatus}>
            {audioLabels[audioStatus]}
          </p>
        </div>
        {actions}
      </header>
      {children}
    </main>
  );
}
