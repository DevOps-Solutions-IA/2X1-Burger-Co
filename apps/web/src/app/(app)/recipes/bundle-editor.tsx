'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { apiFetch } from '@/lib/api';
import { apiFetchNullableRecipe } from '@/lib/api-response';
import { uniqueActiveBundleProducts } from '@/lib/recipe-bundle-options';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { isRecipeDecimal } from './recipe-form';

type BundleRow = { productId: string; quantity: string };
type CatalogProduct = {
  id: string; code: string; name: string; kind: 'PREPARED' | 'DIRECT_STOCK'; isActive: boolean; trackStock: boolean;
  unit?: { name: string; abbreviation: string };
};
type BundleVersion = {
  id: string; version: number; isActive: boolean;
  components: Array<{ productId: string; quantity: string | number; product: CatalogProduct }>;
};

export function BundleEditor({
  productId, canEdit, requiresBundle,
}: { productId: string; canEdit: boolean; requiresBundle: boolean }) {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<BundleRow[]>([{ productId: '', quantity: '1' }]);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const catalog = useQuery({
    queryKey: ['products'],
    queryFn: () => apiFetch<CatalogProduct[]>('/products'),
  });
  const activeBundle = useQuery({
    queryKey: ['recipe-bundle', productId],
    queryFn: () => apiFetchNullableRecipe<BundleVersion>(`/recipes/${productId}/bundle`),
    enabled: Boolean(productId),
  });
  useEffect(() => {
    if (!activeBundle.isSuccess || dirty || loaded) return;
    setRows(activeBundle.data?.components.length
      ? activeBundle.data.components.map((item) => ({
        productId: item.productId, quantity: String(Number(item.quantity)),
      }))
      : [{ productId: '', quantity: '1' }]);
    setLoaded(true);
  }, [activeBundle.isSuccess, activeBundle.data, dirty, loaded]);

  const directProducts = useMemo(
    () => uniqueActiveBundleProducts(catalog.data ?? []), [catalog.data],
  );
  const valid = rows.length > 0 && rows.every((row) =>
    row.productId && directProducts.some((p) => p.id === row.productId)
      && isRecipeDecimal(row.quantity, 3, 0.001)
  ) && new Set(rows.map((row) => row.productId)).size === rows.length;

  const save = useMutation({
    mutationFn: async () => apiFetch<BundleVersion>(`/recipes/${productId}/bundle`, {
      method: 'PUT',
      body: JSON.stringify({ components: rows.map((row) => ({
        productId: row.productId, quantity: Number(row.quantity),
      })) }),
    }),
    onSuccess: async (result) => {
      toast.success(`Componentes guardados en versión ${result.version}`);
      setDirty(false);
      setLoaded(false);
      await queryClient.invalidateQueries({ queryKey: ['recipe-bundle', productId] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo guardar el combo'),
  });
  const archive = useMutation({
    mutationFn: async () => apiFetch(`/recipes/${productId}/bundle`, { method: 'DELETE' }),
    onSuccess: async () => {
      setDirty(false);
      setLoaded(false);
      setRows([{ productId: '', quantity: '1' }]);
      toast.success('Composición adicional archivada. Sus versiones históricas se conservan.');
      await queryClient.invalidateQueries({ queryKey: ['recipe-bundle', productId] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'No se pudo archivar la composición'),
  });
  const busy = save.isPending || archive.isPending;
  // Never mutate saved components when either source failed or is still refreshing.
  const readReady = loaded && activeBundle.isSuccess && !activeBundle.isFetching
    && catalog.isSuccess && !catalog.isFetching;
  const editLocked = !canEdit || busy || !readReady;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">03 / Acompañamientos y productos directos</h2>
        <Badge>{activeBundle.data ? `Versión ${activeBundle.data.version}` : 'Sin versión activa'}</Badge>
      </div>
      <p className="mt-2 text-sm text-stone-600">
        Solo productos comerciales de stock directo activos, como una botella de gaseosa.
        Las papas a la francesa son un producto preparado individual de 120 g por porción:
        cada venta descuenta 1 unidad del inventario de porciones, no gramos ni otro producto.
      </p>
      {requiresBundle && !activeBundle.data ? (
        <p role="alert" className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
          Este producto exige una composición adicional activa; su venta debe permanecer bloqueada hasta configurarla.
        </p>
      ) : null}
      {activeBundle.isError || catalog.isError ? (
        <div role="alert" className="mt-3 space-y-2">
          <p className="text-sm text-danger">No se pudieron cargar los componentes. No se sobrescribirá ninguna versión guardada.</p>
          <Button type="button" variant="secondary" onClick={() => {
            void activeBundle.refetch();
            void catalog.refetch();
          }}>Reintentar componentes</Button>
        </div>
      ) : null}
      <div className="mt-4 space-y-3">
        {rows.map((row,index) => (
          <div key={index} className="grid gap-3 rounded-xl border border-stone-200 bg-stone-50 p-3 md:grid-cols-[1fr_145px_auto]">
            <Field label="Producto físico">
              <Select value={row.productId} disabled={editLocked} onChange={(event) => {
                setDirty(true);
                setRows((prev) => prev.map((item,i) => i===index ? {...item,productId:event.target.value} : item));
              }}>
                <option value="">Seleccionar producto de stock directo</option>
                {row.productId && !directProducts.some((item) => item.id === row.productId) ? (
                  <option value={row.productId} disabled>Componente antiguo o inactivo — requiere reemplazo</option>
                ) : null}
                {directProducts.map((item) => (
                  <option key={item.id} value={item.id}>{item.name} ({item.unit?.abbreviation ?? item.unit?.name ?? 'unidad'})</option>
                ))}
              </Select>
            </Field>
            <Field label="Cantidad por combo">
              <Input type="number" min="0.001" step="0.001" value={row.quantity}
                disabled={editLocked}
                onChange={(event) => {
                  setDirty(true);
                  setRows((prev) => prev.map((item,i) => i===index ? {...item,quantity:event.target.value} : item));
                }} />
            </Field>
            <Button type="button" size="sm" variant="ghost" disabled={editLocked || rows.length === 1}
              onClick={() => {setDirty(true);setRows((prev)=>prev.filter((_,i)=>i!==index));}}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />Quitar
            </Button>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={editLocked}
          onClick={() => {setDirty(true);setRows((prev)=>[...prev,{productId:'',quantity:'1'}]);}}>
          <Plus className="h-4 w-4" aria-hidden="true" />Agregar acompañamiento
        </Button>
        {canEdit && activeBundle.data ? (
          <Button type="button" variant="ghost" disabled={editLocked} onClick={()=>setArchiveOpen(true)}>
            Archivar composición
          </Button>
        ) : null}
        {canEdit ? <Button type="button" disabled={!valid || !dirty || editLocked}
          onClick={()=>save.mutate()}>
            {save.isPending?'Guardando...':'Guardar versión del combo'}
          </Button> : null}
      </div>
      {dirty && <p className="mt-2 text-xs text-stone-500">Cambios de acompañamientos pendientes de guardar</p>}
      <ConfirmDialog open={archiveOpen} title="¿Archivar estos acompañamientos?"
        message="Se desactivarán para nuevas ventas, sin eliminar las versiones usadas anteriormente. Si el producto exige acompañamientos, quedará bloqueado hasta configurar otra versión."
        confirmLabel="Archivar composición" destructive onCancel={()=>setArchiveOpen(false)}
        onConfirm={()=>{if(activeBundle.data && !editLocked){archive.mutate();setArchiveOpen(false);}}} />
    </Card>
  );
}
