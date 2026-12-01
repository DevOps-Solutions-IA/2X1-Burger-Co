'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChefHat, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SectionTitle } from '@/components/ui/section-title';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch, ApiError } from '@/lib/api';
import { apiFetchNullableRecipe } from '@/lib/api-response';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useAuth } from '@/features/auth/auth-provider';
import { isRecipeDecimal, recipePayload, toRecipeRows, type RecipeMetadata, type RecipeRow } from './recipe-form';
import { BundleEditor } from './bundle-editor';

type Product = {
  id: string;
  name: string;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  isActive: boolean;
  requiresBundle?: boolean;
};

type Ingredient = {
  id: string;
  name: string;
  unit: { name: string };
};

type Recipe = {
  id: string;
  isActive: boolean;
  name: string | null;
  yieldQuantity: number | string;
  instructions: string | null;
  items: Array<{
    id: string;
    ingredientId: string;
    quantity: number | string;
    wastePercent: number | string;
    notes: string | null;
    ingredient: Ingredient;
  }>;
};

export default function RecipesPage() {
  const { user } = useAuth();
  const canEdit = ['admin', 'inventory'].some((role) => user?.roles.includes(role) || user?.permissions.includes(role));
  const queryClient = useQueryClient();
  const [productId, setProductId] = useState('');
  const [rows, setRows] = useState<RecipeRow[]>(toRecipeRows(null));
  const [metadata, setMetadata] = useState<RecipeMetadata>({ name: '', yieldQuantity: '1', instructions: '' });
  const [loadedProductId, setLoadedProductId] = useState('');
  const loadedRef = useRef('');
  const [dirty, setDirty] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [pendingProductId, setPendingProductId] = useState<string | null>(null);
  const [pendingNewRecipe, setPendingNewRecipe] = useState(false);
  const [workflow, setWorkflow] = useState<'new' | 'manage'>('manage');
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const formErrors = useMemo(() => {
    const errors: { productId?: string; rows?: Record<number, { ingredientId?: string; quantity?: string; wastePercent?: string }> } = {};
    if (!productId) errors.productId = 'Selecciona un producto preparado.';
    const rowErrors: Record<number, { ingredientId?: string; quantity?: string; wastePercent?: string }> = {};
    const selectedIngredients = new Set<string>();
    rows.forEach((row, i) => {
      const re: { ingredientId?: string; quantity?: string; wastePercent?: string } = {};
      if (!row.ingredientId) {
        re.ingredientId = 'Selecciona un insumo.';
      } else if (selectedIngredients.has(row.ingredientId)) {
        re.ingredientId = 'Este insumo ya está en la receta.';
      } else {
        selectedIngredients.add(row.ingredientId);
      }
      if (!isRecipeDecimal(row.quantity, 3, 0.001)) {
        re.quantity = 'Cantidad mínima 0.001 y máximo 3 decimales. No se redondea.';
      }
      if (!isRecipeDecimal(row.wastePercent, 2, 0)) re.wastePercent = 'Merma mayor o igual a 0 y máximo 2 decimales. No se redondea.';
      if (Object.keys(re).length > 0) rowErrors[i] = re;
    });
    if (Object.keys(rowErrors).length > 0) errors.rows = rowErrors;
    return errors;
  }, [productId, rows]);

  const validYield = isRecipeDecimal(metadata.yieldQuantity, 3, 0.001);
  const isFormValid = rows.length > 0 && validYield && !formErrors.productId && !formErrors.rows;

  const products = useQuery({
    queryKey: ['products'],
    queryFn: () => apiFetch<Product[]>('/products'),
  });
  const ingredients = useQuery({
    queryKey: ['ingredients'],
    queryFn: () => apiFetch<Ingredient[]>('/ingredients'),
  });
  const recipe = useQuery({
    queryKey: ['recipe', productId],
    queryFn: () => apiFetchNullableRecipe<Recipe>(`/recipes/${productId}`),
    enabled: Boolean(productId),
  });

  useEffect(() => {
    // Load the recipe once per product; background refetches must never replace local edits.
    if (!productId || !recipe.isSuccess || loadedRef.current === productId) return;
    setRows(toRecipeRows(recipe.data));
    setMetadata({ name: recipe.data?.name ?? products.data?.find((product) => product.id === productId)?.name ?? '', yieldQuantity: String(recipe.data?.yieldQuantity ?? 1), instructions: recipe.data?.instructions ?? '' });
    setLoadedProductId(productId);
    loadedRef.current = productId;
  }, [recipe.data, recipe.isSuccess, productId, products.data]);

  const invalidate = async (targetProductId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['recipe', targetProductId] }),
      queryClient.invalidateQueries({ queryKey: ['products'] }),
    ]);
  };

  const saveRecipe = useMutation({
    mutationFn: ({ targetProductId, body, method }: { targetProductId: string; body: ReturnType<typeof recipePayload>; method: 'POST' | 'PUT' }) =>
      apiFetch<Recipe>(`/recipes/${targetProductId}`, {
        method,
        body: JSON.stringify(body),
      }),
    onSuccess: async (_, variables) => {
      setDirty(false);
      toast.success(variables.method === 'POST' ? 'Nueva receta creada y activa' : 'Receta guardada y activa');
      await invalidate(variables.targetProductId);
      setWorkflow('manage');
    },
    onError: async (error, variables) => {
      toast.error(error instanceof Error ? error.message : 'No fue posible guardar la receta');
      if (variables.method === 'POST' && error instanceof ApiError && error.status === 409) {
        // Another operator created this recipe. Never expose an implicit edit path
        // after a failed first-time creation; reload and display the conflict.
        setWorkflow('new');
        setDirty(false);
        await invalidate(variables.targetProductId);
      }
    },
  });

  const archiveRecipe = useMutation({
    mutationFn: (targetProductId: string) => apiFetch(`/recipes/${targetProductId}`, { method: 'DELETE' }),
    onSuccess: async (_, targetProductId) => {
      setDirty(false);
      toast.success('Receta archivada; sus insumos y relaciones se conservan');
      await invalidate(targetProductId);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'No fue posible archivar la receta'),
  });

  const deleteRecipe = useMutation({
    mutationFn: (targetProductId: string) =>
      apiFetch<{ success: boolean }>(`/recipes/${targetProductId}/permanent`, { method: 'DELETE' }),
    onSuccess: async (_, targetProductId) => {
      setDirty(false);
      toast.success('Receta eliminada definitivamente; el producto y los insumos se conservan');
      await invalidate(targetProductId);
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No fue posible eliminar definitivamente la receta'),
  });

  const preparedProducts = (products.data ?? []).filter((product) => product.kind === 'PREPARED' && product.isActive);
  const catalogLoading = products.isLoading || ingredients.isLoading;
  const busy = saveRecipe.isPending || archiveRecipe.isPending || deleteRecipe.isPending;
  const ready = Boolean(productId) && loadedProductId === productId && recipe.isSuccess && !recipe.isFetching;
  const locked = !canEdit || busy || !ready || catalogLoading || products.isError || ingredients.isError;
  const createConflict = workflow === 'new' && Boolean(recipe.data);
  const selectProduct = (id: string) => {
    setProductId(id);
    setLoadedProductId('');
    loadedRef.current = '';
    setDirty(false);
    setSubmitAttempted(false);
    setRows(toRecipeRows(null));
    setMetadata({ name: '', yieldQuantity: '1', instructions: '' });
    setPendingProductId(null);
  };

  const beginNewRecipe = () => {
    if (!canEdit || busy) return;
    if (dirty) {
      setPendingNewRecipe(true);
      return;
    }
    selectProduct('');
    setWorkflow('new');
  };

  return (
    <div className="space-y-6 p-3 sm:p-6 lg:p-8">
      <SectionTitle
        eyebrow="Producción"
        title="Recetas"
        description="Fichas de preparación: cada ingrediente, en su medida."
        status={<Badge>{preparedProducts.length} productos preparados</Badge>}
        actions={canEdit ? <Button type="button" onClick={beginNewRecipe} disabled={busy}>
          <Plus className="h-4 w-4" aria-hidden="true" />Nueva receta
        </Button> : null}
      />

      <div className="flex items-center gap-3 rounded-xl border border-brand-100 bg-brand-50 px-4 py-3 text-sm font-semibold text-ink">
        <ChefHat aria-hidden="true" className="h-5 w-5 shrink-0 text-brand-700" />
        <p>Composición por producto · Rendimiento · Merma</p>
      </div>
      {products.isError || ingredients.isError ? <Card><p role="alert" className="text-sm text-danger">No se pudo cargar el catálogo. La edición está bloqueada para proteger las relaciones existentes.</p><Button className="mt-3" variant="secondary" onClick={() => { void products.refetch(); void ingredients.refetch(); }}>Reintentar catálogo</Button></Card> : null}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)]">
        <Card>
          <div className="rounded-[1.5rem] border border-brand-100 bg-brand-50/45 px-4 py-4">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-brand-900">01 / Producto base</p>
            <p className="mt-2 text-[13px] leading-6 text-stone-600">Selecciona un producto preparado y define exactamente qué insumos consume por venta.</p>
          </div>

          {workflow === 'new' ? <div className="mt-5 space-y-3 rounded-xl border border-brand-200 bg-white p-4" role="status" data-testid="recipe-create-guidance">
            <p className="font-semibold text-ink">Nueva receta</p>
            <p className="text-sm leading-6 text-stone-700">Selecciona un producto preparado que aún no tenga receta. Los productos existentes nunca se sobrescriben desde este flujo.</p>
            <p className="text-sm text-stone-700">¿El producto aún no está en el catálogo?</p>
            <Button variant="secondary" asChild><Link href="/products">Crear producto preparado</Link></Button>
          </div> : null}

          <div className="mt-5">
            <Field label="Producto preparado" error={submitAttempted ? formErrors.productId : null} required>
              <Select value={productId} disabled={products.isLoading || busy} onChange={(event) => { if (dirty) setPendingProductId(event.target.value); else selectProduct(event.target.value); }}>
                <option value="">Selecciona producto</option>
                {preparedProducts.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {!canEdit ? <p className="mt-4 text-sm text-stone-500">Modo de consulta. La edición requiere administración o inventario.</p> : null}
          {ready && createConflict ? <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4" role="alert" data-testid="recipe-already-exists">
            <p className="font-semibold text-ink">Este producto ya tiene una receta registrada.</p>
            <p className="text-sm text-stone-700">No se creó ni modificó ninguna receta. Selecciona otro producto o abre la ficha existente para editarla.</p>
            {canEdit ? <Button type="button" variant="secondary" onClick={() => setWorkflow('manage')}>Editar receta existente</Button> : null}
          </div> : null}
          {productId && recipe.isError ? <div className="mt-4" role="alert"><p className="text-sm text-danger">No fue posible cargar la receta. No se permite sobrescribirla.</p><Button className="mt-3" variant="secondary" onClick={() => void recipe.refetch()}>Reintentar receta</Button></div> : null}
          {productId && !ready && !recipe.isError ? <Skeleton className="mt-6 h-40 rounded-2xl" /> : null}
          {ready && !createConflict ? (
            <form
              className="mt-6 space-y-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                setSubmitAttempted(true);
                if (!isFormValid || locked) return;
                saveRecipe.mutate({ targetProductId: productId, body: recipePayload(rows, metadata), method: recipe.data ? 'PUT' : 'POST' });
              }}
            >
              {recipe.data && !recipe.data.isActive ? <p className="rounded-xl bg-brand-50 p-4 text-sm text-brand-900">Receta archivada e inactiva. El producto preparado no podrá cobrarse hasta reactivar su receta. Sus ingredientes y relaciones se conservan para el historial. Usa Guardar y reactivar para habilitarla.</p> : null}
              <fieldset disabled={locked} className="min-w-0 space-y-4" onInput={() => setDirty(true)} onChange={() => setDirty(true)}>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_150px]">
                <Field label="Nombre de la receta"><Input value={metadata.name} onChange={(event) => setMetadata({ ...metadata, name: event.target.value })} /></Field>
                <Field label="Rendimiento" hint="Unidades por preparación" required error={submitAttempted && !validYield ? 'Rendimiento mínimo 0.001 y máximo 3 decimales. No se redondea.' : null}><Input type="number" min="0.001" step="0.001" value={metadata.yieldQuantity} onChange={(event) => setMetadata({ ...metadata, yieldQuantity: event.target.value })} /></Field>
              </div>
              <h2 className="pt-2 font-semibold">02 / Composición de la receta</h2>
              {rows.map((row, index) => (
                <div key={index} className="rounded-2xl border border-stone-200 bg-stone-50 p-3.5">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <Badge tone="default">Insumo {index + 1}</Badge>
                    {rows.length > 1 ? (
                      <button
                        type="button"
                        className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-[13px] font-medium text-danger focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
                        aria-label={`Eliminar línea ${index + 1}`}
                        onClick={() => { setDirty(true); setRows((current) => current.filter((_, currentIndex) => currentIndex !== index)); }}
                      >
                        <Trash2 className="h-4 w-4" />
                        Eliminar línea
                      </button>
                    ) : null}
                  </div>

                  <div className="grid gap-4 md:grid-cols-[1fr_160px]">
                    <Field label="Insumo" error={submitAttempted && formErrors.rows?.[index]?.ingredientId ? formErrors.rows[index].ingredientId : null} required>
                      <Select
                        value={row.ingredientId}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((entry, entryIndex) =>
                              entryIndex === index ? { ...entry, ingredientId: event.target.value } : entry,
                            ),
                          )
                        }
                      >
                        <option value="">Selecciona insumo</option>
                        {row.ingredientId && !ingredients.data?.some((ingredient) => ingredient.id === row.ingredientId) ? <option value={row.ingredientId}>{recipe.data?.items.find((item) => item.ingredientId === row.ingredientId)?.ingredient.name ?? 'Insumo fuera del catálogo'}</option> : null}
                        {ingredients.data?.map((ingredient) => (
                          <option key={ingredient.id} value={ingredient.id}>
                            {ingredient.name} ({ingredient.unit.name})
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Cantidad" error={submitAttempted && formErrors.rows?.[index]?.quantity ? formErrors.rows[index].quantity : null} required>
                      <Input
                        type="number"
                        min="0.001"
                        step="0.001"
                        value={row.quantity}
                        onChange={(event) => {
                          setDirty(true);
                          setRows((current) =>
                            current.map((entry, entryIndex) =>
                              entryIndex === index ? { ...entry, quantity: event.target.value } : entry,
                            ),
                          );
                        }}
                      />
                    </Field>
                  </div>
                  <div className="mt-4 grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
                    <Field label="Merma (%)" error={submitAttempted ? formErrors.rows?.[index]?.wastePercent : null}><Input type="number" min="0" step="0.01" value={row.wastePercent} onChange={(event) => setRows((current) => current.map((entry, i) => i === index ? { ...entry, wastePercent: event.target.value } : entry))} /></Field>
                    <Field label="Notas del insumo"><Input value={row.notes} onChange={(event) => setRows((current) => current.map((entry, i) => i === index ? { ...entry, notes: event.target.value } : entry))} /></Field>
                  </div>
                </div>
              ))}
                <Button type="button" variant="secondary" onClick={() => { setDirty(true); setRows((current) => [...current, ...toRecipeRows(null)]); }}>
                  <Plus className="mr-2 h-4 w-4" />
                  Agregar insumo
                </Button>
                <Field label="Instrucciones de preparación"><textarea className="min-h-24 w-full rounded-xl border border-stone-200 bg-white p-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500" value={metadata.instructions} onChange={(event) => setMetadata({ ...metadata, instructions: event.target.value })} /></Field>
              </fieldset>
              <div className="flex flex-col gap-3 border-t border-stone-100 pt-4 sm:flex-row">
                {canEdit && recipe.data?.isActive ? <Button type="button" variant="ghost" disabled={locked} onClick={() => setArchiveTarget(productId)}><Archive className="h-4 w-4" aria-hidden="true" />Archivar receta</Button> : null}
                {canEdit && recipe.data ? <Button type="button" variant="ghost" disabled={locked} onClick={() => setDeleteTarget(productId)}><Trash2 className="h-4 w-4" aria-hidden="true" />Eliminar definitivamente</Button> : null}
                {canEdit ? <Button type="submit" className="flex-1" disabled={locked || (submitAttempted && !isFormValid)}>
                  {saveRecipe.isPending ? 'Guardando receta...' : !recipe.data ? 'Crear receta' : !recipe.data.isActive ? 'Guardar y reactivar' : 'Guardar receta'}
                </Button> : null}
              </div>
              {dirty ? <p className="text-xs text-stone-500" role="status">Cambios sin guardar</p> : null}
            </form>
          ) : null}
        </Card>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-[15px] font-extrabold leading-tight tracking-tight text-ink sm:text-lg sm:font-semibold">Ficha guardada</h2>{ready ? <Badge>{recipe.data ? recipe.data.isActive ? 'Activa' : 'Archivada' : 'Sin receta'}</Badge> : null}</div>
          <p className="mt-1 text-sm text-stone-500">{ready && recipe.data ? `Cantidades para ${Number(recipe.data.yieldQuantity).toLocaleString('es-CO')} unidades de producto.` : 'Consulta la composición registrada del producto.'}</p>

          <div className="mt-6 space-y-3">
            {recipe.isLoading || (productId && recipe.isFetching) ? Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-20 rounded-2xl" />
            )) : null}
            {ready && recipe.data?.items?.map((item) => (
                <div key={item.id} className="flex items-center justify-between rounded-2xl bg-stone-50 px-4 py-3">
                  <div>
                    <p className="font-semibold">{item.ingredient.name}</p>
                    <p className="text-[13px] text-stone-500">{item.ingredient.unit.name}</p>
                    <p className="text-xs text-stone-500">Merma: {Number(item.wastePercent).toLocaleString('es-CO')}%</p>
                  </div>
                  <p className="text-[13px] font-medium">{Number(item.quantity).toLocaleString('es-CO')}</p>
                </div>
            ))}
            {!recipe.isError && (!productId || ready) && !recipe.data?.items?.length ? (
              <EmptyState
                title={productId ? 'Sin receta registrada' : 'Selecciona un producto preparado'}
                description={productId ? 'Agrega insumos y cantidades para activar el consumo automático.' : 'Aquí podrás crear o ajustar su receta.'}
              />
            ) : null}
          </div>
          <div className="mt-6 rounded-2xl border border-brand-100 bg-brand-50 p-4 text-sm leading-6 text-stone-700"><p className="font-semibold text-ink">Archivo sin pérdida de relaciones</p><p className="mt-1">Archivar desactiva la receta y conserva sus ingredientes para el historial. Eliminar definitivamente solo se permite sin ventas ni comandas del producto; conserva el producto y los insumos. Sin receta activa no se podrá cobrar el producto preparado.</p></div>
        </Card>
      </div>
      {productId && !createConflict ? <BundleEditor key={productId} productId={productId} canEdit={canEdit} requiresBundle={Boolean(preparedProducts.find((item)=>item.id===productId)?.requiresBundle)} /> : null}
      <ConfirmDialog open={archiveTarget !== null} title="¿Archivar esta receta?" message={`La receta de ${preparedProducts.find((product) => product.id === archiveTarget)?.name ?? 'este producto'} se archivará y quedará inactiva. El producto preparado no podrá cobrarse hasta reactivar su receta. Se conservan los ingredientes y relaciones para el historial; no se elimina el producto. Los cambios sin guardar se descartarán.`} confirmLabel="Sí, archivar receta" destructive onCancel={() => setArchiveTarget(null)} onConfirm={() => { if (archiveTarget && canEdit && !busy) { archiveRecipe.mutate(archiveTarget); setArchiveTarget(null); } }} />
      <ConfirmDialog open={deleteTarget !== null} title="¿Eliminar definitivamente la receta?" message="Se borrará la ficha y sus líneas de receta, pero no el producto ni los insumos. Solo se permite si el producto no tiene ventas ni comandas registradas. Si tiene historial, utiliza Archivar. Esta acción no se puede deshacer." confirmLabel="Eliminar definitivamente" destructive onCancel={() => setDeleteTarget(null)} onConfirm={() => { if (deleteTarget && canEdit && !busy) { deleteRecipe.mutate(deleteTarget); setDeleteTarget(null); } }} />
      <ConfirmDialog open={pendingNewRecipe} title="¿Descartar los cambios de la receta?" message="Tienes cambios sin guardar. Si comienzas una nueva receta, perderás esos cambios." confirmLabel="Descartar y crear nueva" onCancel={() => setPendingNewRecipe(false)} onConfirm={() => { if (!busy) { setPendingNewRecipe(false); selectProduct(''); setWorkflow('new'); } }} />
      <ConfirmDialog open={pendingProductId !== null} title="¿Descartar los cambios?" message="Tienes cambios sin guardar. Si cambias de producto, perderás esos cambios." confirmLabel="Descartar y cambiar" onCancel={() => setPendingProductId(null)} onConfirm={() => { if (pendingProductId !== null && !busy) selectProduct(pendingProductId); }} />
    </div>
  );
}
