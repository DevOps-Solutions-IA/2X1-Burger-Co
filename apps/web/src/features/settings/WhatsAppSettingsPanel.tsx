'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useAuth } from '@/features/auth/auth-provider';
import { WhatsAppSystemChannel } from './WhatsAppSystemChannel';
import { WhatsAppClosingGroupSelector } from './WhatsAppClosingGroupSelector';
import { TransactionalWhatsappApprovals } from './TransactionalWhatsappApprovals';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { apiFetchSchema } from '@/lib/api';
import { whatsappUsagePresentation, whatsappControlSchema, whatsappUsageKeys, type WhatsappControl, type WhatsappUsageKey } from './whatsapp-control-contracts';

const USAGES: Record<WhatsappUsageKey, string> = {
  invoice: 'Comprobantes de compra', paymentReceipt: 'Confirmaciones de pago', orderReady: 'Pedido listo para recoger',
  deliveryDispatch: 'Domicilio en camino', cashClose: 'Cierre de caja', sofia: 'Agente SOFIA',
};


export function WhatsAppSettingsPanel() {
  const { user, loading } = useAuth();
  if (loading || !user) return null;
  const scope = JSON.stringify([user.sub, [...user.roles].sort(), [...user.permissions].sort()]);
  return <WhatsAppControls key={scope} scope={scope} />;
}

function WhatsAppControls({ scope }: { scope: string }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const key = ['settings', 'whatsapp-control-plane', scope];
  const canRead = !!user?.permissions.includes('settings.read') && user.roles.some(role => role === 'admin' || role === 'supervisor');
  const canWrite = !!user?.roles.includes('admin') && user.permissions.includes('settings.update');
  const query = useQuery({ queryKey: key, queryFn: () => apiFetchSchema('/settings/whatsapp', whatsappControlSchema),
    enabled: canRead, refetchInterval: 10_000, refetchIntervalInBackground: false, refetchOnWindowFocus: true });
  const [draft, setDraft] = useState<WhatsappControl | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const current = draft ?? query.data;
  const anyReady = !query.isError && Object.values(query.data?.effective ?? {}).some(value => value.enabled);
  const readyCount = !query.isError ? Object.values(query.data?.effective ?? {}).filter(value => value.enabled).length : 0;
  const save = useMutation({
    mutationFn: (value: WhatsappControl) => apiFetchSchema('/settings/whatsapp/requested', whatsappControlSchema, {
      method: 'PATCH', body: JSON.stringify({ expectedRevision: value.revision, requested: value.requested }),
    }),
    onSuccess: data => { client.setQueryData(key, data); setDraft(null); setSaveError(null); setSaved(true); void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-closing-group'] }); },
    onError: (error: unknown) => {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      setSaveError(status === 409 ? 'La configuración cambió en otra sesión. Recarga antes de volver a guardar.' : 'No se pudo guardar la configuración. No se habilitó ningún envío.');
    },
  });
  const reload = async () => {
    if (draft && !window.confirm('¿Descartar los cambios sin guardar y consultar la configuración actual?')) return;
    setDraft(null); setSaved(false); setSaveError(null); await query.refetch();
  };
  return <Card className="space-y-5" data-testid="settings-whatsapp-control-plane" id="whatsapp">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 pb-4">
      <div className="flex items-center gap-3"><span className="rounded-xl bg-ink p-2.5 text-brand-400"><MessageCircle className="h-5 w-5" aria-hidden="true" /></span><h2 className="text-lg font-extrabold text-ink">WhatsApp del sistema</h2></div>
      <Badge tone={anyReady ? 'success' : 'warning'}>{query.isPending ? 'Consultando…' : query.isError ? 'Estado no disponible' : anyReady ? `${readyCount} usos disponibles` : 'Sin usos disponibles'}</Badge>
    </header>
    {!canRead ? <p role="alert" className="text-sm text-red-800">No tienes permiso para consultar la configuración del canal.</p> : <>
      <WhatsAppSystemChannel />
      {query.isPending ? <p role="status" className="text-sm text-stone-600">Consultando usos del canal…</p> : null}
      {query.isError ? <div role="alert" className="space-y-2"><p className="text-sm text-red-800">No se pudo consultar la configuración de WhatsApp.</p><Button type="button" variant="secondary" onClick={() => void reload()}>Reintentar</Button></div> : null}
      {current && !query.isError ? <form onSubmit={event => { event.preventDefault(); if (canWrite && draft && !save.isPending) { setSaved(false); setSaveError(null); save.mutate(draft); } }} className="space-y-4">
        <div className="space-y-2">
          {whatsappUsageKeys.map(usage => {
            const state = query.data?.effective[usage] ?? current.effective[usage];
            const presentation = whatsappUsagePresentation(usage, state, current.requested[usage], query.data?.requested[usage] !== current.requested[usage]);
            return <div key={usage} className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white p-4" data-testid={`whatsapp-usage-${usage}`}>
              <div className="min-w-0 basis-full sm:basis-0 sm:flex-1"><h3 className="text-sm font-bold text-ink">{USAGES[usage]}</h3>
                <p className="mt-1 text-xs leading-5 text-stone-600">{presentation.description}</p>
              </div>
              <div className="flex items-center gap-4"><Badge tone={presentation.tone}>{presentation.label}</Badge>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs font-semibold text-ink">
                  <input type="checkbox" checked={current.requested[usage]} disabled={!canWrite || save.isPending} aria-label={`Solicitar uso: ${USAGES[usage]}`}
                    onChange={event => { setSaved(false); setDraft({ ...current, requested: { ...current.requested, [usage]: event.target.checked } }); }} className="h-5 w-5 accent-brand-500" />Solicitar uso
                </label>
              </div>
            </div>{usage === 'cashClose' ? <WhatsAppClosingGroupSelector available={state.state === 'READY' && state.enabled && !query.isError && !query.isFetching} /> : null}</div>;
          })}
        </div>
        <p className="text-xs leading-5 text-stone-600">Los usos disponibles corresponden a la sesión y autorización actuales. Guardar no envía mensajes.</p>
        {saveError ? <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-800"><p>{saveError}</p><Button type="button" variant="secondary" onClick={() => void reload()} disabled={save.isPending}>Recargar configuración</Button></div> : null}
        {saved ? <p role="status" className="text-sm font-semibold text-emerald-800">Preferencias guardadas. Estado actualizado.</p> : null}
        {canWrite ? <Button type="submit" disabled={!draft || save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar usos de WhatsApp'}</Button> : <p className="text-xs text-stone-600">Solo un administrador autorizado puede cambiar los usos del canal.</p>}
      </form> : null}
      <TransactionalWhatsappApprovals />
    </>}
  </Card>;
}
