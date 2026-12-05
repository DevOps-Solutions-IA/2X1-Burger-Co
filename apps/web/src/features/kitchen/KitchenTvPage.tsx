'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-provider';
import { canViewKitchenTv } from './kitchen-queue';
import { useKitchenTvQueue } from './useKitchenTvQueue';
import { useKitchenTiming } from './useKitchenTiming';
import { useKitchenAlerts } from './useKitchenAlerts';
import { KitchenClock, KitchenTvDisplay } from './KitchenTvDisplay';
import styles from './kitchen-display.module.css';

export function KitchenTvPage() {
  const { user, loading } = useAuth();
  if (loading || !user || !canViewKitchenTv(user)) {
    return (
      <main id="main-content" data-testid="kitchen-login-shell"
        className="relative min-h-screen overflow-x-hidden bg-black px-4 py-5 text-stone-50 sm:px-6 lg:py-6">
        <div className="relative mx-auto grid min-h-[calc(100vh-2.5rem)] max-w-6xl items-center gap-8 lg:grid-cols-[1fr_420px] lg:gap-12">
          <section className="flex items-center justify-center px-4 py-8 lg:py-0" aria-label="2X1 Burger Co">
            <div className="w-full max-w-[480px]">
              {/* Same official asset and proportions as the existing login. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/sidebar-logo.png" alt="2X1 Burger Co." width={500} height={180}
                className="h-auto w-full object-contain" />
            </div>
          </section>
          <div className="flex items-center justify-center px-4">
            <section className="relative w-full max-w-lg overflow-hidden rounded-3xl border border-brand-500/20 bg-black p-8 text-stone-50 shadow-soft lg:p-10">
              <p className="text-sm font-bold uppercase tracking-[0.28em] text-brand-500">2X1 / Cocina</p>
              <h1 className="mt-3 text-[1.9rem] font-bold text-white">
                {loading ? 'Cargando sesion...' : !user ? 'Inicia sesion para ver cocina' : 'Acceso restringido'}
              </h1>
              {!loading ? <>
                <p className="mt-4 text-stone-300">
                  {!user ? 'Inicia sesion y vuelve a /cocina en esta pantalla.' :
                    'Se requiere un rol de administracion, caja o supervision y el permiso orders.read.'}
                </p>
                <Button asChild className="mt-6"><Link href={user ? '/' : '/login'}>{user ? 'Volver al inicio' : 'Iniciar sesion'}</Link></Button>
              </> : null}
            </section>
          </div>
        </div>
      </main>
    );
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
    return <main id="main-content" className={styles.board}><section className={styles.empty} role="alert">
      <h1>Acceso de cocina no disponible</h1><p>La sesion o el permiso ya no son validos. Inicia sesion de nuevo.</p>
      <Link href="/login">Iniciar sesion</Link>
    </section></main>;
  }
  const hasSnapshot = queue.data !== undefined;
  const unavailable = queue.isError || queue.isStaleData;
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
          <p className={styles.pending}><strong data-testid="kitchen-pending-count">{hasSnapshot ? queue.data?.length : '...'}</strong> pendientes por servir</p>
          <p className={`${styles.diagnostic} sr-only`}>{unavailable ? 'Conexion: vista desactualizada' : !hasSnapshot ? 'Conexion: cargando' :
            queue.streamStatus === 'open' ? 'Conexion: en vivo' : 'Conexion: reconectando / consulta cada 4 s'}</p>
          <p className={`${styles.diagnostic} sr-only`} data-testid="kitchen-audio-status" data-audio-state={audio.status}>
            {audioLabels[audio.status]}
          </p>
        </div>
      </header>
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
    </main>
  );
}
