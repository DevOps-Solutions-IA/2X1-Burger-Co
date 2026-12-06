'use client';

import { useState } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { Bike, LogOut, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { StatusBanner } from '@/components/ui/status-banner';
import { useAuth } from '@/features/auth/auth-provider';
import { DeliveryOrderCard } from '@/features/delivery/DeliveryOrderCard';
import { DeliveryHistoryPanel } from '@/features/delivery/DeliveryHistoryPanel';
import { useDeliveryHistory } from '@/features/delivery/useDeliveryHistory';
import { canViewAllDeliveryOrders, deliveryErrorMessage } from '@/features/delivery/delivery-workspace';
import { useDeliveryWorkspace } from '@/features/delivery/useDeliveryWorkspace';
import { matchesDeliverySearch } from '../../(app)/deliveries/operations-presentation';

export default function DeliveryPanelPage() {
  const router = useRouter();
  const { logout } = useAuth();
  const history = useDeliveryHistory();
  const workspace = useDeliveryWorkspace(history.refresh);
  const { user, query, orders, ready, online, notice, pendingOrderId, lockedOrderId } = workspace;
  const [view, setView] = useState<'all' | 'mine' | 'available' | 'history'>('all');
  const [loggingOut, setLoggingOut] = useState(false);
  const [search, setSearch] = useState('');
  const mine = orders.filter(order => order.assignedRiderId === user?.sub);
  const available = orders.filter(order => !order.assignedRiderId);
  const canViewAll = canViewAllDeliveryOrders(user);
  const canViewHistory = user?.roles.some(role => ['delivery', 'admin', 'supervisor'].includes(role));
  const visibleView = (view === 'all' && !canViewAll) || (view === 'history' && !canViewHistory) ? 'mine' : view;
  const scopedOrders = visibleView === 'all' ? orders : visibleView === 'mine' ? mine : available;
  const visible = scopedOrders.filter(order => matchesDeliverySearch(order, search));
  const readOnly = !user?.permissions.includes('delivery.update') || workspace.mutationDenied;
  const statusQuery = visibleView === 'history' ? history.query : query;
  const updatedLabel = statusQuery.dataUpdatedAt ? new Date(statusQuery.dataUpdatedAt).toLocaleTimeString('es-CO', {
    hour: '2-digit', minute: '2-digit',
  }) : null;

  if (!workspace.canRead) return null;

  return (
    <div className="min-w-0 space-y-4 p-3.5 sm:p-5 lg:p-6" style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}>
      <header className="role-sticky-header -mx-3.5 -mt-3.5 rounded-b-2xl border-b-4 border-brand-500 bg-black px-4 py-4 sm:-mx-5 sm:-mt-5 sm:px-5 lg:-mx-6 lg:-mt-6 lg:px-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Image src="/brand/sidebar-logo.png" alt="2X1" width={32} height={32} className="h-8 w-8 shrink-0 rounded-lg object-contain opacity-90" />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-extrabold leading-tight text-white">{user?.fullName || 'Domiciliario'}</h1>
              <p className="mt-1 text-xs text-stone-300">Reparto · Tus entregas</p>
            </div>
          </div>
          <Button type="button" variant="ghost" className="h-11 min-w-11 px-3 text-stone-300 hover:bg-white/10 hover:text-white"
            aria-label="Cerrar sesión de domiciliario" disabled={loggingOut || Boolean(pendingOrderId)} onClick={async () => {
              setLoggingOut(true);
              try { await logout(); router.replace('/delivery/login'); }
              finally { setLoggingOut(false); }
            }}>
            <LogOut aria-hidden="true" className="h-4 w-4" /><span className="hidden sm:inline">Salir</span>
          </Button>
        </div>
      </header>

      <section aria-label="Estado y actualización" className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-extrabold text-ink">{visibleView === 'history' ? 'Historial de entregas' : visibleView === 'all' ? 'Entregas del turno' : 'Tus entregas activas'}</h2>
          <p role="status" className="mt-1 text-xs text-stone-600">
            {!online ? 'Sin conexión' : statusQuery.isFetching ? 'Actualizando…' : updatedLabel ? 'Última consulta ' + updatedLabel : 'Esperando la primera consulta'}
            {online && workspace.streamStatus !== 'open' ? ' · Consulta automática cada 10 s' : ''}
          </p>
        </div>
        <Button type="button" variant="secondary" className="min-w-0 px-3" disabled={statusQuery.isFetching || !online || Boolean(pendingOrderId)}
          onClick={() => { void workspace.refresh(); void history.refresh(); }}>
          <RefreshCw aria-hidden="true" className={'h-4 w-4 ' + (statusQuery.isFetching ? 'motion-safe:animate-spin' : '')} />Actualizar
        </Button>
      </section>

      {visibleView !== 'history' && query.isError ? <StatusBanner tone="danger" title="No pudimos actualizar tus entregas"
        description={deliveryErrorMessage(query.error)} action={<Button type="button" variant="secondary" disabled={query.isFetching || !online}
          onClick={() => { void workspace.refresh(); }}>Reintentar consulta</Button>} /> : null}
      {!online ? <StatusBanner tone="warning" title="Sin conexión"
        description="Puedes consultar el último estado recibido en esta sesión. Las actualizaciones de entrega están bloqueadas hasta recuperar la conexión." /> : null}
      {visibleView !== 'history' && online && !query.isError && !query.isLoading && !ready ? <StatusBanner tone="warning" title="Confirma el estado antes de continuar"
        description="La lista necesita una consulta reciente. Actualiza para habilitar las acciones." /> : null}
      {visibleView !== 'history' && readOnly ? <StatusBanner tone="info" title="Acceso de consulta"
        description="Puedes revisar las entregas. Para tomar o actualizar una necesitas el permiso delivery.update." /> : null}
      {notice ? <StatusBanner tone={notice.tone} title={notice.tone === 'success' ? 'Estado confirmado' : 'Revisa el estado de la entrega'}
        description={notice.text} /> : null}

      {visibleView !== 'history' ? <section aria-label="Resumen del reparto" className="grid grid-cols-3 gap-2">
        {[['A tu cargo', mine.length], ['Por tomar', available.length], ['En camino', mine.filter(order => order.deliveryWorkflowStatus === 'IN_TRANSIT').length]].map(([label, count]) => <div key={label} className="rounded-2xl border border-stone-200 bg-stone-50 p-3 sm:p-4">
          <p className="text-xs font-semibold text-stone-600">{label}</p>
          <p className="mt-1 text-2xl font-extrabold tabular-nums text-ink">{count}</p>
        </div>)}
      </section> : null}

      <div role="group" aria-label="Filtrar entregas" className="grid grid-cols-2 gap-2 rounded-2xl bg-stone-100 p-1.5 sm:flex sm:flex-wrap [&>button]:sm:flex-1">
        {canViewAll ? <button type="button" aria-pressed={visibleView === 'all'} onClick={() => setView('all')}
          className={'min-h-11 rounded-xl px-3 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' + (visibleView === 'all' ? 'bg-brand-500 text-ink shadow-sm' : 'text-stone-600 hover:bg-white')}>
          Todos <span className="ml-1 tabular-nums">{orders.length}</span>
        </button> : null}
        <button type="button" aria-pressed={visibleView === 'mine'} onClick={() => setView('mine')}
          className={'min-h-11 rounded-xl px-3 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' + (visibleView === 'mine' ? 'bg-brand-500 text-ink shadow-sm' : 'text-stone-600 hover:bg-white')}>
          Mis activas <span className="ml-1 tabular-nums">{mine.length}</span>
        </button>
        <button type="button" aria-pressed={visibleView === 'available'} onClick={() => setView('available')}
          className={'min-h-11 rounded-xl px-3 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' + (visibleView === 'available' ? 'bg-brand-500 text-ink shadow-sm' : 'text-stone-600 hover:bg-white')}>
          Por tomar <span className="ml-1 tabular-nums">{available.length}</span>
        </button>
        {canViewHistory ? <button type="button" aria-pressed={visibleView === 'history'} onClick={() => setView('history')}
          className={'min-h-11 rounded-xl px-3 py-2 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 ' + (visibleView === 'history' ? 'bg-brand-500 text-ink shadow-sm' : 'text-stone-600 hover:bg-white')}>
          Realizadas
        </button> : null}
      </div>

      {visibleView !== 'history' ? <div className="rounded-2xl border border-stone-200 bg-white p-3 sm:p-4">
        <label htmlFor="rider-search" className="mb-2 block text-sm font-bold text-ink">Buscar pedido, cliente, teléfono o dirección</label>
        <Input id="rider-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Busca entre las entregas de esta vista" />
        {search ? <p role="status" className="mt-2 text-xs text-stone-600">{visible.length} coincidencia(s) en esta vista</p> : null}
      </div> : null}

      {visibleView === 'history' ? <DeliveryHistoryPanel history={history} /> : <section aria-label={visibleView === 'all' ? 'Todas las entregas' : visibleView === 'mine' ? 'Mis entregas' : 'Entregas por tomar'} aria-busy={query.isLoading} className="grid items-start gap-3 md:grid-cols-2">
        {query.isLoading ? Array.from({ length: 2 }, (_, index) => <div key={index} role="status" aria-label="Cargando entrega">
          <Skeleton className="h-72 rounded-2xl" />
        </div>) : null}
        {query.isSuccess && !query.isError && !visible.length ? <div className="rounded-2xl border border-dashed border-stone-200 p-6 text-center md:col-span-2">
          <Bike aria-hidden="true" className="mx-auto h-7 w-7 text-stone-400" />
          <h3 className="mt-3 text-base font-extrabold text-ink">{search ? 'Sin coincidencias en esta vista' : visibleView === 'all' ? 'No hay entregas activas' : visibleView === 'mine' ? 'No tienes entregas a cargo' : 'No hay entregas por tomar'}</h3>
          <p className="mt-2 text-sm leading-6 text-stone-600">{visibleView === 'mine' && available.length
            ? 'Revisa «Por tomar» para consultar los pedidos disponibles.'
            : 'Los pedidos aparecerán aquí cuando el servidor los deje disponibles para reparto.'}</p>
          {search ? <Button variant="secondary" className="mt-3" onClick={() => setSearch('')}>Limpiar búsqueda</Button> : null}
        </div> : null}
        {visible.map(order => <DeliveryOrderCard key={order.id} order={order} actor={user}
          disabled={!ready || workspace.mutationDenied || Boolean(pendingOrderId) || lockedOrderId === order.id} pending={pendingOrderId === order.id}
          onWorkflow={(orderId, status) => { void workspace.transition(orderId, status); }} />)}
      </section>}
    </div>
  );
}
