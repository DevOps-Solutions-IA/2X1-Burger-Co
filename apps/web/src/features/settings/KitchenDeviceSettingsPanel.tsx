'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';

const endpoint = '/kitchen-display/admin';
type DeviceStatus = { paired: boolean; pairingPending: boolean; deviceExpiresAt: string | null };
type Pairing = { code: string; expiresAt: string };

export function KitchenDeviceSettingsPanel() {
  const { user, loggingOut } = useAuth();
  if (loggingOut || !user?.roles.includes('admin') || !user.permissions.includes('settings.update')) return null;
  return <DeviceSettings key={user.sub} subject={user.sub} />;
}

function DeviceSettings({ subject }: { subject: string }) {
  const status = useQuery({
    queryKey: ['kitchen-device-admin', subject],
    queryFn: ({ signal }) => apiFetch<DeviceStatus>(`${endpoint}/status`, { signal, cache: 'no-store' }),
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const inFlight = useRef<AbortController | null>(null);
  const [origin, setOrigin] = useState('');
  const [action, setAction] = useState<'pairing' | 'revoke' | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const https = origin.startsWith('https://');

  useEffect(() => {
    setOrigin(window.location.origin);
    return () => inFlight.current?.abort();
  }, []);
  useEffect(() => {
    if (!pairing) return;
    const timer = window.setTimeout(() => setPairing(null), Math.max(0, Date.parse(pairing.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pairing]);

  async function change(kind: 'pairing' | 'revoke') {
    if (inFlight.current || !https) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    setPairing(null);
    setError(null);
    setAction(kind);
    try {
      const request = { method: 'POST', signal: controller.signal, cache: 'no-store' as const };
      if (kind === 'pairing') {
        const issued = await apiFetch<Pairing>(`${endpoint}/pairing`, request);
        if (!controller.signal.aborted) setPairing(issued);
      } else {
        await apiFetch(`${endpoint}/revoke`, request);
      }
    } catch {
      setError('No se pudo confirmar el cambio. Comprueba el estado de la pantalla.');
    } finally {
      window.clearTimeout(timeout);
      inFlight.current = null;
      setAction(null);
      void status.refetch();
    }
  }

  const device = status.isError ? undefined : status.data;
  return <Card className="space-y-4">
    <h2 className="text-lg font-bold">Pantalla autónoma de cocina</h2>
    <p className="text-sm text-stone-700">Abre <a className="font-semibold underline" href="/cocina/vincular">{origin}/cocina/vincular</a> en el TV e introduce el código de un solo uso. Guarda <a className="font-semibold underline" href="/cocina">{origin}/cocina</a> en ese navegador.</p>
    {!https && origin ? <p role="alert" className="text-sm text-amber-800">Abre Configuración desde el dominio HTTPS que utilizará el TV.</p> : null}
    <p role="status" className="text-sm">
      {status.isError ? 'No se pudo verificar el estado.' : !device ? 'Consultando pantalla…'
        : device.paired && device.deviceExpiresAt ? `Pantalla vinculada hasta ${new Date(device.deviceExpiresAt).toLocaleDateString('es-CO')}.`
          : 'Sin pantalla vinculada.'}
      {device?.pairingPending ? ' Hay un código pendiente.' : null}
    </p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={!https || !device || !!action} onClick={() => void change('pairing')}>Generar código</Button>
      <Button type="button" variant="secondary" disabled={!https || !!action || !(device?.paired || device?.pairingPending)}
        onClick={() => void change('revoke')}>Revocar acceso</Button>
    </div>
    {device?.paired ? <p className="text-sm text-stone-700">Si vinculas otra pantalla, reemplazará a la actual.</p> : null}
    {pairing && device?.pairingPending ? <div className="space-y-1" role="status">
      <p className="text-sm">Código de un solo uso. Vence a las {new Date(pairing.expiresAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}.</p>
      <code className="block select-all break-all rounded bg-stone-100 p-2">{pairing.code}</code>
    </div> : null}
    {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
  </Card>;
}
