'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetchSchema } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { canReadWhatsAppChannel, canWriteWhatsAppChannel, whatsappChannelScope } from './whatsapp-channel-contracts';

const responseSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().nonnegative(),
  connected: z.boolean(),
  groups: z.array(z.object({ id: z.string().regex(/^[0-9a-f]{64}$/), label: z.string().min(1).max(100) }).strict()).max(100),
  selectedGroupId: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  selectedGroupLabel: z.string().max(100).nullable(),
  needsReverification: z.boolean(),
  sendingAuthorized: z.literal(false),
}).strict();
type ClosingGroups = z.infer<typeof responseSchema>;
const endpoint = '/settings/whatsapp/channel/closing-group';

export function WhatsAppClosingGroupSelector({ available = false }: { available?: boolean }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const canRead = canReadWhatsAppChannel(user);
  const canWrite = canWriteWhatsAppChannel(user);
  const key = ['settings', 'whatsapp-closing-group', user ? whatsappChannelScope(user) : 'anonymous'];
  const query = useQuery<ClosingGroups>({
    queryKey: key,
    enabled: canRead,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: 15_000, refetchIntervalInBackground: false,
    queryFn: () => apiFetchSchema(endpoint, responseSchema),
  });
  const [draftId, setDraftId] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const select = useMutation({
    retry: false,
    mutationFn: async (input: { groupId: string; expectedRevision: number }) =>
      apiFetchSchema(endpoint, responseSchema, {
        method: 'POST', body: JSON.stringify(input),
      }),
    onSuccess: data => {
      client.setQueryData(key, data);
      void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-control-plane'] });
      setDraftId(null);
      setError(null);
      setSaved(data.connected && !data.needsReverification && Boolean(data.selectedGroupId));
    },
    onError: async (_error, input) => {
      // A response can fail after the server commits. Read the authoritative
      // selection once; never repeat the mutation or assume a successful save.
      setSaved(false);
      const fresh = await query.refetch({ cancelRefetch: true });
      const data = fresh.isSuccess ? fresh.data : undefined;
      if (data?.connected && !data.needsReverification && data.selectedGroupId === input.groupId
        && data.revision > input.expectedRevision) {
        setDraftId(null);
        setError(null);
        setSaved(true);
      } else {
        setError(data?.connected ? 'No se confirmó el destino elegido. Revisa el grupo actual antes de guardar.' : 'No se pudo verificar el resultado. Actualiza los grupos antes de continuar.');
      }
      void client.invalidateQueries({ queryKey: ['settings', 'whatsapp-control-plane'] });
    },
  });
  if (!canRead) return null;
  const status = query.isError ? undefined : query.data;
  const chosen = draftId ?? status?.selectedGroupId ?? '';
  const verified = Boolean(status?.connected && status.selectedGroupId && !status.needsReverification);
  const statusLabel = query.isPending ? 'Consultando' : query.isError ? 'No disponible' : !status?.connected ? 'Sin conexión' : verified ? 'Grupo confirmado' : 'Por configurar';
  const canSubmit = Boolean(canWrite && status?.connected && chosen &&
    status.groups.some(group => group.id === chosen) &&
    (chosen !== status.selectedGroupId || status.needsReverification) && !select.isPending && !query.isFetching);
  return <section aria-label="Grupo de WhatsApp para el cierre de caja"
      data-testid="whatsapp-cash-close-group-selector"
      className="space-y-3 border-t border-stone-200 pt-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h4 className="text-sm font-bold text-ink">Grupo para cierre de caja</h4>
        <p className="mt-1 text-xs leading-5 text-stone-600">
          {verified ? 'Destino de los informes de cierre diario.' : status?.connected ? 'Elige el grupo que recibirá los informes de caja.' : 'Conecta WhatsApp para consultar los grupos.'}
        </p>
      </div>
      <Badge tone={verified ? 'success' : 'neutral'}>{statusLabel}</Badge>
    </div>
    {query.isPending ? <p role="status" className="text-xs text-stone-600">Consultando grupos del WhatsApp conectado…</p> : null}
    {query.isError ? <p role="alert" className="text-xs text-red-800">No fue posible consultar los grupos. No se ha modificado ninguna selección.</p> : null}
    {status ? <>
      {status.connected && status.needsReverification ? <p role="status" className="text-sm text-stone-700">
        Confirma el grupo de cierres de la cuenta conectada.
      </p> : null}
      {!status.connected ? <p className="text-xs text-amber-800">
        Los grupos estarán disponibles cuando WhatsApp esté conectado.
      </p> : status.groups.length === 0 ? <p className="text-xs text-stone-600">
        Esta cuenta no tiene grupos disponibles. Agrégala al grupo de cierres y actualiza la lista.
      </p> : <label className="block space-y-1.5 text-xs font-semibold text-ink">
        Grupo de destino
        <select aria-label="Seleccionar grupo del cierre de caja" value={chosen}
          disabled={!canWrite || select.isPending}
          onChange={event => { setDraftId(event.target.value); setSaved(false); setError(null); }}
          className="block min-h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-sm text-ink">
          <option value="">Selecciona el grupo</option>
          {status.groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
        </select>
      </label>}
      {verified && status.selectedGroupLabel ?
        <p role="status" className="text-xs font-semibold text-stone-700">
          Destino confirmado: {status.selectedGroupLabel}
        </p> : null}
      <div className="flex flex-wrap gap-2">
        {canWrite ? <Button type="button" disabled={!canSubmit} onClick={() => {
          if (status && canSubmit) select.mutate({ groupId: chosen, expectedRevision: status.revision });
        }}>{select.isPending ? 'Guardando…' : 'Guardar grupo'}</Button> : null}
        <Button type="button" variant="secondary" disabled={select.isPending || query.isFetching}
          onClick={async () => {
            setDraftId(null);
            setSaved(false);
            setError(null);
            await query.refetch();
          }}>Actualizar grupos</Button>
      </div>
      {error ? <p role="alert" className="text-xs text-red-800">{error}</p> : null}
      {saved && verified && !draftId ? <p role="status" className="text-xs text-emerald-800">Grupo de cierres guardado. No se ha realizado ningún envío.</p> : null}
    </> : null}
    <p className="text-xs leading-5 text-stone-600">
      {verified ? available ? 'Envío automático al cerrar caja.' : 'Destino confirmado. Revisa la disponibilidad de los avisos automáticos.' : null}
    </p>
  </section>;
}
