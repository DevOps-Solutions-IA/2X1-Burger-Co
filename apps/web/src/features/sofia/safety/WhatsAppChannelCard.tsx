'use client';

import Image from 'next/image';
import { LogOut, Plug, Smartphone, Unplug } from 'lucide-react';
import { StatusBadge } from '@/components/sofia';
import { Button } from '@/components/ui/button';
import { useSofiaQrConnect, useSofiaQrDisconnect, useSofiaQrLogout, useSofiaQrStatus } from '@/features/sofia/queries';
import { useAuth } from '@/features/auth/auth-provider';
import { operationalText, translateQrBlockerOrWarning } from './labels';

// Both pages share the same query cache and explicit, permission-checked actions.
export function WhatsAppChannelCard({ showNotices = true }: { showNotices?: boolean } = {}) {
  const { user, loading } = useAuth();
  const statusQuery = useSofiaQrStatus();
  const connect = useSofiaQrConnect();
  const disconnect = useSofiaQrDisconnect();
  const logout = useSofiaQrLogout();

  const status = statusQuery.data;
  const canManage = !loading && !!user?.sub && user.roles.includes('admin')
    && user.permissions.includes('settings.update');
  const anyError = connect.error ?? disconnect.error ?? logout.error;
  const anyPending = connect.isPending || disconnect.isPending || logout.isPending;
  const unavailable = !canManage || !status || statusQuery.isError || statusQuery.isLoading || anyPending;
  const connectDisabled = unavailable || !!status?.adapterReal || !!status?.connected || status?.status === 'DISABLED';
  const disconnectDisabled = unavailable || !status?.adapterReal;
  const logoutDisabled = unavailable || status?.status === 'LOGGED_OUT';

  function handleConnect() {
    if (connectDisabled) return;
    connect.mutate();
  }

  function handleDisconnect() {
    if (disconnectDisabled) return;
    if (
      window.confirm(
        '¿Desconectar el canal de WhatsApp? SOFIA dejará de recibir mensajes por este canal hasta que se vuelva a conectar. La sesión guardada no se invalida.',
      )
    ) {
      disconnect.mutate();
    }
  }

  function handleLogout() {
    if (logoutDisabled) return;
    if (
      window.confirm(
        '¿Cerrar sesión de WhatsApp? Esto invalida las credenciales guardadas: será necesario escanear un nuevo código QR para volver a conectar.',
      )
    ) {
      logout.mutate();
    }
  }

  return (
    <div className="rounded-[1.1rem] border border-stone-200 bg-stone-50 p-3.5" data-testid="sofia-safety-governance-whatsapp-group">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] font-bold text-ink">Canal WhatsApp</p>
      {status && !statusQuery.isError ? (
          <StatusBadge tone={status.connected ? 'success' : 'blocked'} label={status.connected ? 'Conectado' : 'No conectado'} />
        ) : <StatusBadge tone="warning" label="Estado sin confirmar" />}
      </div>

      {statusQuery.isError ? <div className="mt-2 space-y-2" role="alert">
        <p className="text-[12px] text-red-800">No se pudo verificar la conexión. Las acciones están bloqueadas hasta actualizar el estado.</p>
        <Button size="sm" variant="secondary" disabled={statusQuery.isFetching} onClick={() => void statusQuery.refetch()}>Actualizar estado</Button>
      </div> : null}
      {!status && !statusQuery.isError ? <p className="mt-2 text-[12px] text-stone-600">Consultando el estado de WhatsApp…</p> : null}
      {!canManage && !loading ? <p className="mt-2 text-[12px] text-stone-600">Solo un administrador autorizado puede gestionar la conexión global.</p> : null}

      {status ? (
        <>
          <p className="mt-1.5 text-[11.5px] leading-5 text-stone-600" data-testid="sofia-safety-governance-whatsapp-operator-message">
            {operationalText(status.operatorMessage)}
          </p>
          {status.deviceName ? (
            <p className="mt-1 flex items-center gap-1 text-[11px] text-stone-500">
              <Smartphone className="h-3.5 w-3.5" aria-hidden="true" /> {status.deviceName}
            </p>
          ) : null}

          {!statusQuery.isError && status.qrAvailable && status.qrImageDataUrl ? (
            <div className="mt-3 flex flex-col items-center gap-2 rounded-xl border border-dashed border-brand-200 bg-brand-50/60 p-3">
              <Image
                src={status.qrImageDataUrl}
                alt="Código QR de vinculación de WhatsApp"
                width={220}
                height={220}
                unoptimized
                className="h-auto max-w-full rounded-lg"
              />
              <p className="text-center text-[11px] font-medium text-stone-600">Escanea con WhatsApp para vincular.</p>
            </div>
          ) : null}

          {showNotices && (status.blockers.length > 0 || status.warnings.length > 0) ? (
            <ul className="mt-2.5 space-y-1" data-testid="sofia-safety-governance-whatsapp-notices">
              {[...new Set([...status.blockers, ...status.warnings])].map((code) => (
                <li key={code} className="text-[11px] leading-4 text-stone-500">
                  • {translateQrBlockerOrWarning(code)}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="disabled:bg-stone-100 disabled:text-stone-700 disabled:ring-stone-300 disabled:opacity-100"
          disabled={connectDisabled}
          onClick={handleConnect}
          data-testid="sofia-safety-action-qr-connect"
        >
          <Plug className="h-4 w-4" />
          {connect.isPending ? 'Conectando…' : 'Conectar'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="disabled:bg-stone-100 disabled:text-stone-700 disabled:ring-stone-300 disabled:opacity-100"
          disabled={disconnectDisabled}
          onClick={handleDisconnect}
          data-testid="sofia-safety-action-qr-disconnect"
        >
          <Unplug className="h-4 w-4" />
          {disconnect.isPending ? 'Desconectando…' : 'Desconectar'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="disabled:bg-stone-100 disabled:text-stone-700 disabled:ring-stone-300 disabled:opacity-100"
          disabled={logoutDisabled}
          onClick={handleLogout}
          data-testid="sofia-safety-action-qr-logout"
        >
          <LogOut className="h-4 w-4" />
          {logout.isPending ? 'Cerrando sesión…' : 'Cerrar sesión'}
        </Button>
      </div>

      {anyError ? (
        <p className="mt-2.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11.5px] font-semibold text-red-900" role="alert">
          No se pudo completar la acción sobre el canal de WhatsApp. Intenta de nuevo.
        </p>
      ) : null}
    </div>
  );
}
