'use client';

import { useQuery } from '@tanstack/react-query';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { apiFetch } from '@/lib/api';

type Conversion={
  id:string; presentationCode:string; unitsPerPackage:string|number; isVerified:boolean;
};

export function PurchasePresentationPicker({ingredientId,value,onChange,quantity}:{
  ingredientId:string; value:string; onChange:(value:string)=>void;quantity:number;
}) {
  const conversions=useQuery({
    queryKey:['ingredient-package-conversions',ingredientId],
    queryFn:()=>apiFetch<Conversion[]>(`/ingredients/${ingredientId}/package-conversions`),
  });
  const selected=conversions.data?.find((item)=>item.presentationCode===value);
  return <div className="mt-3 rounded-xl border border-brand-100 bg-brand-50/30 p-3">
    <Field label="Presentación de compra (insumo)">
      <Select aria-label="Presentación de compra" value={value}
        disabled={conversions.isLoading || conversions.isError} onChange={event=>onChange(event.target.value)}>
        <option value="">Unidad base del insumo (sin conversión)</option>
        {conversions.data?.map((item)=>(
          <option key={item.id} value={item.presentationCode} disabled={!item.isVerified}>
            {item.presentationCode} — {Number(item.unitsPerPackage)} unidades ({item.isVerified?'verificado':'pendiente'})
          </option>
        ))}
      </Select>
    </Field>
    {selected?.isVerified && <p className="mt-2 text-xs font-medium text-brand-900">
      Se comprarán {quantity} paquetes y aumentarán {(quantity*Number(selected.unitsPerPackage)).toLocaleString('es-CO')} unidades de inventario.
    </p>}
    {conversions.isError && <p role="alert" className="mt-2 text-xs text-danger">No se pudieron cargar las presentaciones; compra por unidad base.</p>}
  </div>;
}
