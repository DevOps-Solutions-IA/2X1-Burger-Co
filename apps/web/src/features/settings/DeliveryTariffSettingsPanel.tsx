'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

type Policy = {
  baseFare: number; minFare: number; maxAutoFare: number;
  includedKm: number; pricePerExtraKm: number; includedMinutes: number;
  timeBlockMinutes: number; pricePerExtraTimeBlock: number; roundTo: number;
  localFees: { condados: number; alborada: number };
  weatherSurcharge: { NONE: number; LIGHT: number; MODERATE: number; HEAVY: number; UNKNOWN: number };
  scheduleSurcharge: { NORMAL: number; PEAK: number; NIGHT: number; WEEKEND_PEAK: number };
  logisticsSurcharge: { NEAR: number; MEDIUM: number; FAR: number };
  subtotalBenefit: { minSubtotal: number; discount: number }[];
};
type Snapshot = { revision: number; policy: Policy };
const key = ['delivery-tariff-policy'];

export function DeliveryTariffSettingsPanel() {
  const { user } = useAuth();
  if (!user?.roles.includes('admin') || !user.permissions.includes('settings.update')) return null;
  return <TariffEditor />;
}

function TariffEditor() {
  const query = useQuery({ queryKey: key, queryFn: () => apiFetch<Snapshot>('/settings/delivery-tariffs') });
  const client = useQueryClient();
  const [draft, setDraft] = useState<Snapshot | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const active = draft ?? query.data;
  function edit(path: string, text: string) {
    if (!active) return;
    if (!draft) setDraft(structuredClone(active));
    setFields(old => ({ ...old, [path]: text }));
    setConfirmed(false);
  }
  function numberAt(path: string) {
    let value: unknown = active?.policy;
    for (const part of path.split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
    return fields[path] ?? String(value ?? '');
  }
  function payload() {
    if (!active) throw new Error('No hay una configuración verificada');
    const policy = structuredClone(active.policy);
    for (const [path, text] of Object.entries(fields)) {
      if (!text.trim() || !Number.isFinite(Number(text)) || Number(text) < 0) throw new Error('Tarifa inválida');
      const parts = path.split('.');
      let obj = policy as unknown as Record<string, unknown>;
      for (const part of parts.slice(0, -1)) obj = obj[part] as Record<string, unknown>;
      obj[parts[parts.length - 1]!] = Number(text);
    }
    return { expectedRevision: active.revision, policy };
  }
  const save = useMutation({
    mutationFn: () => apiFetch<Snapshot>('/settings/delivery-tariffs', { method: 'PATCH', body: JSON.stringify(payload()) }),
    onSuccess: result => { client.setQueryData(key, result); setDraft(null); setFields({}); setConfirmed(false); toast.success('Tarifas guardadas'); },
    onError: () => toast.error('No se guardaron las tarifas. Verifica los valores o recarga si otra persona modificó la configuración.'),
  });
  const stale = Boolean(draft && query.data && query.data.revision !== draft.revision);
  const field = (path: string, label: string, step: number | 'any' = 1, min = 0, max = 1000000) => (
    <Field key={path} label={label}>
      <Input type="number" min={min} max={max} step={step} required value={numberAt(path)}
        disabled={save.isPending || stale} onChange={e => edit(path, e.target.value)} />
    </Field>
  );
  return <Card className="space-y-4">
    <div><h2 className="text-lg font-bold">Tarifas de domicilios</h2>
      <p className="text-sm text-stone-600">Configura los valores en COP. Las nuevas cotizaciones usan la tarifa vigente; los pedidos guardados no se modifican por este cambio.</p>
    </div>
    {query.isError ? <p role="alert">No se pudo verificar la configuración. No guardes cambios hasta recuperar la consulta.</p> : null}
    {!active ? <Button type="button" variant="secondary" onClick={() => void query.refetch()}>Consultar tarifas</Button> : <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (confirmed && draft && !stale && !query.isError && !save.isPending) save.mutate(); }}>
      <p className="text-xs text-stone-600">Revisión {active.revision} {active.revision === 0 ? '· Valores iniciales' : ''}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {field('baseFare','Tarifa base (COP)')}{field('minFare','Tarifa mínima (COP)')}{field('maxAutoFare','Tarifa máxima automática (COP)')}
        {field('includedKm','Kilómetros incluidos','any',0,8)}{field('pricePerExtraKm','Kilómetro adicional (COP)')}
        {field('includedMinutes','Minutos incluidos',1,0,45)}{field('timeBlockMinutes','Minutos por bloque adicional',1,1,60)}
        {field('pricePerExtraTimeBlock','Precio por bloque (COP)')}{field('roundTo','Redondeo (COP)',1,1,10000)}
      </div>
      <h3 className="font-semibold">Tarifas especiales por zona</h3>
      <p className="text-sm text-stone-600">Cero significa domicilio gratis. Se conservan los controles de dirección y cobertura.</p>
      <div className="grid gap-3 sm:grid-cols-2">{field('localFees.condados','Condados de la Alborada (COP)')}{field('localFees.alborada','Alborada (COP)')}</div>
      <h3 className="font-semibold">Recargos de clima, horario y zona</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {field('weatherSurcharge.NONE','Sin lluvia')}{field('weatherSurcharge.LIGHT','Lluvia ligera')}{field('weatherSurcharge.MODERATE','Lluvia moderada')}{field('weatherSurcharge.HEAVY','Lluvia fuerte')}{field('weatherSurcharge.UNKNOWN','Clima desconocido')}
        {field('scheduleSurcharge.NORMAL','Horario normal')}{field('scheduleSurcharge.PEAK','Hora pico')}{field('scheduleSurcharge.NIGHT','Noche')}{field('scheduleSurcharge.WEEKEND_PEAK','Hora pico fin de semana')}
        {field('logisticsSurcharge.NEAR','Zona cercana')}{field('logisticsSurcharge.MEDIUM','Zona media')}{field('logisticsSurcharge.FAR','Zona lejana')}
      </div>
      <h3 className="font-semibold">Beneficios por subtotal</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {field('subtotalBenefit.0.minSubtotal','Compra mínima (nivel alto)')}{field('subtotalBenefit.0.discount','Descuento (nivel alto)')}
        {field('subtotalBenefit.1.minSubtotal','Compra mínima (nivel bajo)')}{field('subtotalBenefit.1.discount','Descuento (nivel bajo)')}
      </div>
      {stale ? <p role="alert">La revisión cambió. Descarta tu edición y vuelve a consultar.</p> : null}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={!draft || stale || save.isPending} /> Confirmo que estas tarifas se aplicarán a nuevas cotizaciones.</label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!draft || !confirmed || stale || query.isError || save.isPending}>{save.isPending ? 'Guardando…' : 'Guardar tarifas'}</Button>
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={() => { setDraft(null); setFields({}); setConfirmed(false); void query.refetch(); }}>Descartar y recargar</Button>
      </div>
    </form>}
  </Card>;
}
