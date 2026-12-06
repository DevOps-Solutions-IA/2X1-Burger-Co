'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetchSchema } from '@/lib/api';
import { Button } from '@/components/ui/button';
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
      setSaved(true);
    },
    onError: () => {
      setError('No se confirmó la selección del grupo. Actualiza la lista y vuelve a revisar.');
      setSaved(false);
    },
  });
  if (!canRead) return null;
  const status = query.isError ? undefined : query.data;
  const chosen = draftId ?? status?.selectedGroupId ?? '';
  const canSubmit = Boolean(canWrite && status?.connected && chosen &&
    status.groups.some(group => group.id === chosen) &&
    chosen !== status.selectedGroupId && !select.isPending && !query.isFetching);
  return <section aria-label="Grupo de WhatsApp para el cierre de caja"
      data-testid="whatsapp-cash-close-group-selector"
      className="mt-2 space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h4 className="text-sm font-bold text-ink">Grupo para cierre de caja</h4>
        <p className="mt-1 text-xs leading-5 text-stone-600">
          {status?.connected ? status.selectedGroupId ? 'Destino guardado para los cierres de caja.' : 'Selecciona uno de los grupos de esta cuenta.' : 'Conecta WhatsApp para consultar los grupos.'}
        </p>
      </div>
      <span className="rounded-full border border-stone-200 bg-white px-3 py-1 text-xs text-stone-600">
        {query.isPending ? 'Consultando…' : query.isError ? 'No disponible' : status?.connected ? status.selectedGroupId ? 'Grupo verificado' : 'Grupos disponibles' : 'Sin conexión'}
      </span>
    </div>
    {query.isPending ? <p role="status" className="text-xs text-stone-600">Consultando grupos del WhatsApp conectado…</p> : null}
    {query.isError ? <p role="alert" className="text-xs text-red-800">No fue posible consultar los grupos. No se ha modificado ninguna selección.</p> : null}
    {status ? <>
      {status.needsReverification && status.selectedGroupLabel
        ? <p role="status" className="text-xs text-amber-800">
            Selección anterior: {status.selectedGroupLabel}. Requiere verificar que sigue perteneciendo a esta cuenta.
          </p> : null}
      {!status.connected ? <p className="text-xs text-amber-800">
        El canal no pudo verificar los grupos en este momento. Comprueba el estado de la sesión y actualiza.
      </p> : status.groups.length === 0 ? <p className="text-xs text-stone-600">
        No se encontraron grupos a los que pertenezca esta cuenta. Agrégala al grupo desde WhatsApp y actualiza.
      </p> : <label className="block space-y-1.5 text-xs font-semibold text-ink">
        Seleccionar grupo
        <select aria-label="Seleccionar grupo del cierre de caja" value={chosen}
          disabled={!canWrite || select.isPending}
          onChange={event => { setDraftId(event.target.value); setSaved(false); setError(null); }}
          className="block min-h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-sm text-ink">
          <option value="">Selecciona un grupo…</option>
          {status.groups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
        </select>
      </label>}
      {status.selectedGroupId && status.selectedGroupLabel && !status.needsReverification ?
        <p role="status" className="text-xs font-semibold text-stone-700">
          Grupo seleccionado: {status.selectedGroupLabel}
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
      {saved ? <p role="status" className="text-xs text-emerald-800">Grupo guardado. No se ha realizado ningún envío.</p> : null}
    </> : null}
    <p className="text-xs leading-5 text-stone-600">
      {status?.connected && status.selectedGroupId ? available ? 'Destino autorizado para el cierre.' : 'Grupo seleccionado; consulta la disponibilidad del uso Cierre de caja.' : null}
    </p>
  </section>;
}
