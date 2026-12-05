'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useKitchenTiming } from '@/features/kitchen/useKitchenTiming';

export function KitchenTimingSettingsPanel() {
  const { user } = useAuth();
  if (!user?.roles.includes('admin') || !user.permissions.includes('orders.read')) return null;
  return <Editor />;
}
function Editor() {
  const query = useKitchenTiming();
  const client = useQueryClient();
  const [attention,setAttention] = useState('20');
  const [delayed,setDelayed] = useState('25');
  const [dirty,setDirty] = useState(false);
  useEffect(() => {
    if (query.data && !dirty) { setAttention(String(query.data.attention)); setDelayed(String(query.data.delayed)); }
  }, [query.data, dirty]);
  const a=Number(attention), d=Number(delayed);
  const valid=attention.trim()!=='' && delayed.trim()!=='' && Number.isInteger(a) && Number.isInteger(d) && a>=1 && d<=180 && a<d;
  const save = useMutation({
    mutationFn: () => apiFetch('/settings', { method:'PATCH', body:JSON.stringify({ items:[{ key:'kitchen.timing', category:'kitchen', description:'Tiempos de preparación', value:{ attention:a, delayed:d } }] }) }),
    onSuccess: async () => { await client.invalidateQueries({queryKey:['kitchen-timing']}); await client.invalidateQueries({queryKey:['settings']}); setDirty(false); toast.success('Tiempos de cocina guardados'); },
    onError: () => toast.error('No fue posible guardar los tiempos de cocina'),
  });
  return <Card className="space-y-4">
    <h2 className="text-lg font-bold">Tiempos de cocina</h2>
    <p className="text-sm text-stone-600">El reloj comienza cuando la comanda entra en preparación. No modifica el orden ni el estado de las comandas.</p>
    <form className="space-y-3" onSubmit={e=>{e.preventDefault();if(valid&&query.data&&!query.isError&&!save.isPending)save.mutate();}}>
      <Field label="Atención desde (minutos)"><Input type="number" min={1} max={179} step={1} value={attention} onChange={e=>{setDirty(true);setAttention(e.target.value);}} /></Field>
      <Field label="Retraso desde (minutos)"><Input type="number" min={2} max={180} step={1} value={delayed} onChange={e=>{setDirty(true);setDelayed(e.target.value);}} /></Field>
      <p className="text-sm"><span className="text-green-700">Normal antes de {attention}</span> · <span className="text-amber-700">Atención desde {attention}</span> · <span className="text-red-700">Retraso desde {delayed}</span></p>
      {query.isError ? <p role="alert">No se pudo verificar la configuración actual.</p> : null}
      {!valid ? <p role="alert">Los límites deben ser minutos enteros y el retraso debe ser posterior a la atención.</p> : null}
      <Button type="submit" disabled={!query.data||query.isError||!valid||!dirty||save.isPending}>Guardar tiempos de cocina</Button>
    </form>
  </Card>;
}
