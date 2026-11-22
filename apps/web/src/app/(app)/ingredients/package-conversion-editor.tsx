'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api';

type Conversion = {
  id: string; ingredientId: string; presentationCode: string;
  unitsPerPackage: string | number; isVerified: boolean;
};

export function PackageConversionEditor({ingredientId,ingredientName,unitName}:
  {ingredientId:string; ingredientName:string; unitName:string}) {
  const queryClient=useQueryClient();
  const [code,setCode]=useState('PACK40');
  const [units,setUnits]=useState('40');
  const [verified,setVerified]=useState(false);
  const conversions=useQuery({
    queryKey:['ingredient-package-conversions',ingredientId],
    queryFn:()=>apiFetch<Conversion[]>(`/ingredients/${ingredientId}/package-conversions`),
  });
  const save=useMutation({
    mutationFn:()=>apiFetch<Conversion>(`/ingredients/${ingredientId}/package-conversions/${code.trim()}`,{
      method:'PUT',
      body:JSON.stringify({unitsPerPackage:Number(units),isVerified:verified}),
    }),
    onSuccess:async()=>{
      toast.success('Equivalencia de compra guardada');
      await queryClient.invalidateQueries({queryKey:['ingredient-package-conversions',ingredientId]});
    },
    onError:(error)=>toast.error(error instanceof Error?error.message:'No se pudo guardar la equivalencia'),
  });
  const valid=/^[A-Za-z0-9_-]{2,40}$/.test(code.trim())
    && Number.isFinite(Number(units)) && Number(units)>0 && Number(units)<=9999999.999
    && /^\d+(\.\d{1,3})?$/.test(units.trim());
  return (
    <Card>
      <h2 className="text-lg font-semibold">Equivalencias de compra por paquete</h2>
      <p className="mt-2 text-sm text-stone-600">
        Insumo: <strong>{ingredientName}</strong>. Define cuántas {unitName} agrega una presentación
        comprada. La tocineta confirmada contiene 40 unidades por paquete; el cheddar
        de 160 tajadas no debe marcarse como verificado hasta revisar su etiqueta.
      </p>
      <div className="mt-4 space-y-2">
        {conversions.isError && <p role="alert" className="text-sm text-danger">No se pudieron cargar las equivalencias.</p>}
        {conversions.data?.map((item)=>(
          <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-stone-50 px-3 py-3 text-sm">
            <div><strong>{item.presentationCode}</strong> — {Number(item.unitsPerPackage).toLocaleString('es-CO')} {unitName} por paquete</div>
            <div className="flex items-center gap-2">
              <Badge>{item.isVerified?'Verificada':'Pendiente'}</Badge>
              <Button type="button" variant="secondary" size="sm" onClick={()=>{
                setCode(item.presentationCode);
                setUnits(String(Number(item.unitsPerPackage)));
                setVerified(item.isVerified);
              }}>Editar</Button>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field label="Código de presentación">
          <Input aria-label="Código de presentación" value={code} onChange={(e)=>setCode(e.target.value)} placeholder="PACK40"/>
        </Field>
        <Field label={`Cantidad de ${unitName} por paquete`}>
          <Input type="number" min="0.001" step="0.001" value={units} onChange={(e)=>setUnits(e.target.value)}/>
        </Field>
        <label className="flex items-center gap-2 pt-5 text-sm font-medium">
          <input type="checkbox" checked={verified} onChange={(e)=>setVerified(e.target.checked)}/>
          Equivalencia verificada
        </label>
      </div>
      <Button className="mt-4" disabled={!valid || save.isPending || conversions.isLoading}
        onClick={()=>save.mutate()}>
        {save.isPending?'Guardando...':'Guardar equivalencia'}
      </Button>
    </Card>
  );
}
