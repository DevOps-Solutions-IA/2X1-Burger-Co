'use client';

import { catalogStockEditFields } from '@/lib/catalog-stock-edit';
import { canSelectCatalogBrand, dynamicBrandLabel, catalogBrandPayload, productBrandIdentity, type CatalogProductBrand } from '@/lib/catalog-product-brands';
import { CatalogBrandsManager, useCatalogBrands } from '@/features/products/CatalogBrandsManager';
import { useAuth } from '@/features/auth/auth-provider';

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Boxes, Package2, Search, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { MetricCard } from '@/components/ui/metric-card';
import { StatStrip } from '@/components/ui/stat-strip';
import { SectionTitle } from '@/components/ui/section-title';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { apiFetch } from '@/lib/api';
import { commercialProductName, filterVisibleCatalogProducts } from '@/lib/catalog-product-order';
import { formatCurrency, formatNumber, matchesSearch } from '@/lib/format';
import { ConfirmDialog } from '@/components/confirm-dialog';

type Product = {
  id: string;
  code: string;
  name: string;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  brand: CatalogProductBrand;
  catalogBrandId?: string | null;
  currentStock: number | string;
  stockMin: number | string;
  salePrice: number | string;
  costPrice: number | string;
  isActive: boolean;
  requiresBundle: boolean;
  description?: string | null;
  categoryId: string;
  unitId: string;
  category: { name: string };
};

type ProductForm = {
  code: string;
  name: string;
  categoryId: string;
  unitId: string;
  kind: 'PREPARED' | 'DIRECT_STOCK';
  brand: string;
  description: string;
  salePrice: string;
  costPrice: string;
  currentStock: string;
  stockMin: string;
  isActive: boolean;
  requiresBundle: boolean;
};

type ProductBrand = string;

const initialForm: ProductForm = {
  code: '',
  name: '',
  categoryId: '',
  unitId: '',
  kind: 'PREPARED',
  brand: 'HOUSE',
  description: '',
  salePrice: '',
  costPrice: '0',
  currentStock: '0',
  stockMin: '0',
  isActive: true,
  requiresBundle: false,
};

function approvedCatalogStock(product: Product): string | null {
  // Prepared food has recipe-based availability, not directly tracked units.
  // The approved catalog snapshot is separately preserved for visual reference.
  if (!product.description?.startsWith('Catálogo comercial definitivo aprobado 2026-11-22;')) return null;
  const match = product.description.match(/Estado inventario del catálogo: (recorded|shared|unassigned|not_recorded)(?: \((\d+)\))?/);
  if (!match) return null;
  if (match[1] === 'recorded' && match[2]) return `${formatNumber(Number(match[2]))} (PDF)`;
  return { shared: 'Compartido', unassigned: 'Por asignar', not_recorded: 'Sin dato' }[match[1] as 'shared' | 'unassigned' | 'not_recorded'] ?? null;
}

function approvedStockDisplay(product: Product): string {
  const reference = approvedCatalogStock(product);
  if (product.kind === 'PREPARED') return reference ?? 'Por receta';
  // An unknown/unassigned starting balance is not a verified zero; display its
  // source state until an audited stock movement provides a real numeric count.
  if (Number(product.currentStock) === 0 && reference && !reference.endsWith('(PDF)')) return reference;
  return formatNumber(product.currentStock);
}

function sanitizeCurrencyInput(value: string) {
  const digits = value.replace(/\D/g, '');
  if (!digits) {
    return '';
  }

  return new Intl.NumberFormat('es-CO').format(Number(digits));
}

function parseCurrencyInput(value: string) {
  const digits = value.replace(/\D/g, '');
  return digits ? Number(digits) : 0;
}

function mapProductToForm(product: Product): ProductForm {
  return {
    code: product.code,
    name: product.name,
    categoryId: product.categoryId,
    unitId: product.unitId,
    kind: product.kind,
    brand: productBrandIdentity(product),
    description: product.description ?? '',
    salePrice: sanitizeCurrencyInput(String(Number(product.salePrice))),
    costPrice: sanitizeCurrencyInput(String(Number(product.costPrice ?? 0))),
    currentStock: String(Number(product.currentStock)),
    stockMin: String(Number(product.stockMin)),
    isActive: product.isActive,
    requiresBundle: product.requiresBundle ?? false,
  };
}

export default function ProductsPage() {
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | 'PREPARED' | 'DIRECT_STOCK'>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const [brandFilter, setBrandFilter] = useState<ProductBrand>('ALL');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string } | null>(null);
  const [form, setForm] = useState<ProductForm>(initialForm);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const editProductId = searchParams?.get('edit') ?? null;
  const brands = useCatalogBrands();
  const brandRows = useMemo(() => brands.data ?? [], [brands.data]);
  const { user } = useAuth();
  const canManageBrands = Boolean(user?.roles.some(role => ['admin','inventory'].includes(role)));
  const [showBrands, setShowBrands] = useState(false);
  const previousBrand = selectedProduct ? productBrandIdentity(selectedProduct) : undefined;

  const formErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    const salePrice = parseCurrencyInput(form.salePrice);
    const costPrice = parseCurrencyInput(form.costPrice);
    const stockMin = Number(form.stockMin);
    const currentStock = Number(form.currentStock);
    const validKinds: ProductForm['kind'][] = ['PREPARED', 'DIRECT_STOCK'];

    if (!form.code?.trim()) errors.code = 'El código es obligatorio.';
    if (!form.name?.trim()) errors.name = 'El nombre es obligatorio.';
    if (!form.categoryId) errors.categoryId = 'La categoría es obligatoria.';
    if (!form.unitId) errors.unitId = 'La unidad es obligatoria.';
    if (!validKinds.includes(form.kind)) errors.kind = 'Selecciona un tipo de producto válido.';
    if (!canSelectCatalogBrand(form.brand, brandRows, previousBrand)) errors.brand = 'Selecciona una marca válida.';
    if (!Number.isFinite(salePrice) || salePrice <= 0) errors.salePrice = 'El precio debe ser mayor a $0.';
    if (!Number.isFinite(costPrice) || costPrice < 0) errors.costPrice = 'El costo no puede ser negativo.';
    if (!Number.isFinite(stockMin) || stockMin < 0) errors.stockMin = 'El stock mínimo no puede ser negativo.';
    if (form.kind === 'DIRECT_STOCK' && (!Number.isFinite(currentStock) || currentStock < 0)) {
      errors.currentStock = 'El stock actual no puede ser negativo.';
    }
    return errors;
  }, [form, brandRows, previousBrand]);

  const products = useQuery({
    queryKey: ['products'],
    queryFn: () => apiFetch<Product[]>('/products'),
  });
  const categories = useQuery({
    queryKey: ['categories'],
    queryFn: () => apiFetch<Array<{ id: string; name: string }>>('/categories'),
  });
  const units = useQuery({
    queryKey: ['units'],
    queryFn: () => apiFetch<Array<{ id: string; name: string; abbreviation: string }>>('/units'),
  });

  const filteredProducts = useMemo(
    () => filterVisibleCatalogProducts(products.data ?? [], {
      search, kind: kindFilter, brand: brandFilter, status: statusFilter,
    }, matchesSearch),
    [products.data, search, kindFilter, brandFilter, statusFilter],
  );

  const metrics = useMemo(() => {
    const list = products.data ?? [];
    return {
      active: list.filter((item) => item.isActive).length,
      prepared: list.filter((item) => item.kind === 'PREPARED').length,
      direct: list.filter((item) => item.kind === 'DIRECT_STOCK').length,
      lowStock: list.filter(
        (item) =>
          item.kind === 'DIRECT_STOCK' &&
          Number(item.stockMin) > 0 &&
          Number(item.currentStock) <= Number(item.stockMin),
      ).length,
    };
  }, [products.data]);

  const saveProduct = useMutation({
    mutationFn: async () => {
      if (Object.keys(formErrors).length > 0) {
        throw new Error('Corrige los campos marcados antes de guardar.');
      }

      const payload = {
        ...form,
        ...catalogBrandPayload(form.brand, brandRows),
        salePrice: parseCurrencyInput(form.salePrice),
        costPrice: parseCurrencyInput(form.costPrice),
        currentStock: Number(form.currentStock),
        stockMin: Number(form.stockMin),
        trackStock: form.kind === 'DIRECT_STOCK',
      };

      if (selectedProduct) {
        return apiFetch<Product>(`/products/${selectedProduct.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ...payload,
            ...catalogStockEditFields(payload.currentStock, selectedProduct.currentStock),
          }),
        });
      }

      return apiFetch<Product>('/products', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: async (response: Product) => {
      toast.success(selectedProduct ? 'Producto actualizado' : 'Producto creado');
      // Reveal the saved item immediately even if previous catalog filters hid it.
      setSearch(response.name);
      setStatusFilter('ALL');
      setBrandFilter('ALL');
      setKindFilter('ALL');
      queryClient.setQueryData<Product[]>(['products'], (current) => current ? [response, ...current.filter(item => item.id !== response.id)] : [response]);
      setSelectedProduct(response);
      setForm(mapProductToForm(response));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['products', 'sellable'] }),
      ]);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'No fue posible guardar el producto'),
  });

  const toggleProductStatus = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiFetch(`/products/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      }),
    onSuccess: async (_, variables) => {
      toast.success(variables.isActive ? 'Producto activado' : 'Producto desactivado');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['products', 'sellable'] }),
      ]);
    },
  });

  const deleteProduct = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/products/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: async () => {
      toast.success('Producto eliminado');
      setSelectedProduct(null);
      setForm(initialForm);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products'] }),
        queryClient.invalidateQueries({ queryKey: ['products', 'sellable'] }),
      ]);
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'No fue posible eliminar el producto'),
  });

  useEffect(() => {
    if (!editProductId || !(products.data?.length)) {
      return;
    }

    const product = products.data.find((item) => item.id === editProductId);
    if (!product) {
      return;
    }

    setSelectedProduct(product);
    setForm(mapProductToForm(product));
    setSearch(product.name);
    setStatusFilter('ALL');
    setBrandFilter('ALL');
    setKindFilter('ALL');
  }, [editProductId, products.data]);

  return (
    <div className="space-y-6 p-3 sm:p-6 lg:p-8">
      <SectionTitle
        eyebrow="Catalogo"
        title="Productos"
        description="Precios, costos, inventario y estados en un solo lugar."
        status={<Badge tone="info">{metrics.active} activos</Badge>}
        actions={
          <Button type="button" variant="secondary" size="sm" onClick={() => { setSelectedProduct(null); setForm(initialForm); }}>
            Nuevo producto
          </Button>
        }
      />

      {canManageBrands ? <div className="space-y-2">
        <Button type="button" variant="secondary" onClick={() => setShowBrands(value => !value)}>{showBrands ? 'Cerrar gestión de marcas' : 'Administrar marcas'}</Button>
        {showBrands ? <CatalogBrandsManager /> : null}
      </div> : null}
      {brands.isError ? <p role="alert" className="text-sm text-danger">No se pudieron cargar las marcas. <Button type="button" variant="secondary" onClick={() => void brands.refetch()}>Reintentar</Button></p> : null}
      <StatStrip
        className="md:hidden"
        label="Resumen de productos"
        items={[
          { label: 'Activos', value: formatNumber(metrics.active), tone: 'brand' },
          { label: 'Preparados', value: formatNumber(metrics.prepared), tone: 'neutral' },
          { label: 'Stock directo', value: formatNumber(metrics.direct), tone: 'success' },
          { label: 'Stock bajo', value: formatNumber(metrics.lowStock), tone: 'danger' },
        ]}
      />
      <div className="hidden gap-3 md:grid md:grid-cols-2 xl:grid-cols-4">
        <MetricCard compact label="Activos" value={formatNumber(metrics.active)} hint="En catalogo" icon={<Package2 className="h-5 w-5" />} />
        <MetricCard compact label="Preparados" value={formatNumber(metrics.prepared)} hint="Por receta" icon={<Sparkles className="h-5 w-5" />} accent="ink" />
        <MetricCard compact label="Stock directo" value={formatNumber(metrics.direct)} hint="Stock propio" icon={<Boxes className="h-5 w-5" />} accent="success" />
        <MetricCard compact label="Stock bajo" value={formatNumber(metrics.lowStock)} hint="Bajo el minimo" icon={<Boxes className="h-5 w-5" />} accent="danger" />
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <Card className="flex min-h-0 min-w-0 flex-col overflow-hidden p-0">
          <div className="space-y-4 border-b border-stone-100 px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-extrabold">Carta</h2>
                <p className="mt-0.5 text-[12px] text-stone-500">Busca, filtra y edita en una sola vista.</p>
              </div>
              <Badge tone="neutral">{filteredProducts.length} visibles</Badge>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_repeat(3,minmax(0,0.85fr))]">
              <Field label="Buscar">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
                  <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nombre, código o categoría" className="pl-9" />
                </div>
              </Field>
              <Field label="Tipo">
                <Select value={kindFilter} onChange={(event) => setKindFilter(event.target.value as typeof kindFilter)}>
                  <option value="ALL">Todos los tipos</option>
                  <option value="PREPARED">Preparados</option>
                  <option value="DIRECT_STOCK">Stock directo</option>
                </Select>
              </Field>
              <Field label="Marca">
                <Select value={brandFilter} onChange={(event) => setBrandFilter(event.target.value as ProductBrand)}>
                  <option value="ALL">Todas las marcas</option>
                  {brandRows.map(row => <option key={row.id} value={row.id}>{row.name}{row.isActive ? '' : ' (inactiva)'}</option>)}
                </Select>
              </Field>
              <Field label="Estado">
                <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}>
                  <option value="ALL">Todos los estados</option>
                  <option value="ACTIVE">Activos</option>
                  <option value="INACTIVE">Inactivos únicos del catálogo</option>
                </Select>
              </Field>
            </div>
          </div>

          <div className="list-scroll-5-cards min-h-0 min-w-0 divide-y divide-stone-100">
            {filteredProducts.map((product) => {
              const lowStock =
                product.kind === 'DIRECT_STOCK' &&
                Number(product.stockMin) > 0 &&
                Number(product.currentStock) <= Number(product.stockMin);
              const isSelected = selectedProduct?.id === product.id;
              const productBrand = productBrandIdentity(product);

              return (
                <div
                  key={product.id}
                  className={`grid min-w-0 grid-cols-1 gap-2 px-3 py-3.5 sm:px-5 lg:grid-cols-[minmax(0,1fr)_auto] ${isSelected ? 'bg-brand-50/60' : 'hover:bg-stone-50/70'}`}
                >
                  <button
                    type="button"
                    className={`w-full min-w-0 rounded-xl border px-2 py-2.5 text-left transition sm:px-3 ${isSelected ? 'border-brand-300 bg-brand-50 ring-1 ring-brand-200 shadow-sm border-l-[3px] border-l-brand-400' : 'border-transparent hover:bg-stone-50/50'}`}
                    onClick={() => { setSelectedProduct(product); setForm(mapProductToForm(product)); }}
                    data-testid="product-card"
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 break-words text-[14px] font-extrabold text-ink">{commercialProductName(product)}</p>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="hidden text-[10px] font-semibold text-stone-400 sm:inline">{dynamicBrandLabel(productBrand, brandRows)}</span>
                        <span className={`hidden text-[10px] font-bold uppercase tracking-[0.05em] sm:inline ${product.kind === 'DIRECT_STOCK' ? 'text-sky-600' : 'text-stone-500'}`}>
                          {product.kind === 'DIRECT_STOCK' ? 'Directo' : 'Preparado'}
                        </span>
                        <span className={`text-[10px] font-bold ${product.isActive ? 'text-emerald-600' : 'text-stone-400'}`}>
                          {product.isActive ? 'Activo' : 'Inactivo'}
                        </span>
                        {lowStock ? <span className="text-[10px] font-bold text-red-600">Stock bajo</span> : null}
                      </div>
                    </div>
                    <p className="mt-0.5 text-[11px] text-stone-500">{product.code} &middot; {product.category.name}</p>
                    <div className="mt-2 grid min-w-0 grid-cols-3 gap-1">
                      <div className="min-w-0 rounded-lg bg-stone-50 px-1 py-1.5 text-center">
                        <p className="line-clamp-2 text-[9px] font-bold uppercase leading-tight tracking-[0.1em] text-stone-400">Venta</p>
                        <p className="mt-0.5 break-words text-[10.5px] font-extrabold text-ink tabular-nums sm:text-[12px]">{formatCurrency(product.salePrice)}</p>
                      </div>
                      <div className="min-w-0 rounded-lg bg-stone-50 px-1 py-1.5 text-center">
                        <p className="line-clamp-2 text-[9px] font-bold uppercase leading-tight tracking-[0.1em] text-stone-400">Costo</p>
                        <p className="mt-0.5 break-words text-[10.5px] font-extrabold text-ink tabular-nums sm:text-[12px]">{formatCurrency(product.costPrice)}</p>
                      </div>
                      <div className="min-w-0 rounded-lg bg-stone-50 px-1 py-1.5 text-center">
                        <p className="line-clamp-2 text-[9px] font-bold uppercase leading-tight tracking-[0.1em] text-stone-400">{product.kind === 'PREPARED' ? 'Catálogo / receta' : 'Stock'}</p>
                        <p className={`mt-0.5 break-words text-[10.5px] font-extrabold tabular-nums sm:text-[12px] ${lowStock ? 'text-red-600' : 'text-ink'}`}>{approvedStockDisplay(product)}</p>
                      </div>
                    </div>
                  </button>

                  <div className="flex min-w-0 items-start justify-end">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <Button type="button" variant="secondary" size="sm" className="text-[11px]"
                        onClick={() => toggleProductStatus.mutate({ id: product.id, isActive: !product.isActive })}
                      >
                        {product.isActive ? 'Desactivar' : 'Activar'}
                      </Button>
                      <button type="button" className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-stone-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                        onClick={() => setConfirmDelete({ id: product.id, name: product.name })}
                        disabled={deleteProduct.isPending}
                        aria-label={`Eliminar ${product.name}`}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {!filteredProducts.length ? (
              <div className="p-6">
                <EmptyState
                  title="Nada con ese filtro. Probá otra búsqueda."
                  description="Ajusta la búsqueda o crea un producto nuevo."
                />
              </div>
            ) : null}
          </div>
        </Card>

        <Card className="min-w-0">
          <div className="flex items-center gap-3">
            <div className="rounded-2xl bg-brand-50 p-3 text-brand-700">
              <Package2 className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-extrabold">
                {selectedProduct ? 'Editar producto' : 'Nuevo producto'}
              </h2>
              <p className="mt-1 hidden text-sm text-stone-500 sm:block">Configura precio, tipo, stock y categoria.</p>
            </div>
          </div>

          <form
            className="mt-6 grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 [&>label]:min-w-0"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              setSubmitAttempted(true);
              if (Object.keys(formErrors).length > 0) return;
              saveProduct.mutate();
            }}
          >
            <div className="md:col-span-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-stone-600">Datos base</p>
            </div>
            <Field label="Código" error={submitAttempted ? formErrors.code : null}>
              <Input value={form.code} onChange={(event) => setForm((current) => ({ ...current, code: event.target.value }))} />
            </Field>
            <Field label="Nombre" error={submitAttempted ? formErrors.name : null}>
              <Input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
            </Field>
            <Field label="Categoría" error={submitAttempted ? formErrors.categoryId : null}>
              <Select value={form.categoryId} onChange={(event) => setForm((current) => ({ ...current, categoryId: event.target.value }))}>
                <option value="">Selecciona categoria</option>
                {categories.data?.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Unidad" error={submitAttempted ? formErrors.unitId : null}>
              <Select value={form.unitId} onChange={(event) => setForm((current) => ({ ...current, unitId: event.target.value }))}>
                <option value="">Selecciona unidad</option>
                {units.data?.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.name} ({unit.abbreviation})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Tipo de producto" error={submitAttempted ? formErrors.kind : null}>
              <Select value={form.kind} onChange={(event) => setForm((current) => ({ ...current, kind: event.target.value as ProductForm['kind'] }))}>
                <option value="PREPARED">Preparado por receta</option>
                <option value="DIRECT_STOCK">Stock directo</option>
              </Select>
            </Field>
            <Field label="Marca" error={submitAttempted ? formErrors.brand : null}>
              <Select value={form.brand} onChange={(event) => setForm((current) => ({ ...current, brand: event.target.value as ProductForm['brand'] }))}>
                {brandRows.filter(row => row.isActive || row.id === previousBrand).map(row => <option key={row.id} value={row.id}>{row.name}{row.isActive ? '' : ' (inactiva)'}</option>)}
              </Select>
            </Field>
            <div className="md:col-span-2 pt-1">
              <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-stone-600">Precio e inventario</p>
            </div>
            <Field label="Precio de venta (COP)" error={submitAttempted ? formErrors.salePrice : null}>
              <Input
                type="text"
                inputMode="numeric"
                value={form.salePrice}
                onChange={(event) =>
                  setForm((current) => ({ ...current, salePrice: sanitizeCurrencyInput(event.target.value) }))
                }
              />
            </Field>
            <Field label="Costo base (COP)" error={submitAttempted ? formErrors.costPrice : null}>
              <Input
                type="text"
                inputMode="numeric"
                value={form.costPrice}
                onChange={(event) =>
                  setForm((current) => ({ ...current, costPrice: sanitizeCurrencyInput(event.target.value) }))
                }
              />
            </Field>
            <Field label="Stock mínimo" error={submitAttempted ? formErrors.stockMin : null}>
              <Input type="number" value={form.stockMin} onChange={(event) => setForm((current) => ({ ...current, stockMin: event.target.value }))} />
            </Field>
            <Field
              label="Stock actual"
              error={submitAttempted ? formErrors.currentStock : null}
              hint={form.kind === 'PREPARED' ? 'Los preparados descuentan por receta, no por stock propio.' : 'Los cambios en el stock se registran como ajustes auditados en el Kardex.'}
            >
              <Input
                type="number"
                value={form.currentStock}
                disabled={form.kind === 'PREPARED'}
                onChange={(event) => setForm((current) => ({ ...current, currentStock: event.target.value }))}
              />
            </Field>
            {form.kind === 'PREPARED' ? <label className="flex min-w-0 items-center justify-between gap-3 rounded-[1.5rem] border border-amber-200 bg-amber-50 px-3.5 py-3.5 md:col-span-2">
              <div>
                <p className="text-[15px] font-medium text-ink">Requiere acompañamientos de combo</p>
                <p className="text-[13px] leading-6 text-stone-600">Impide vender el producto sin papas, bebida u otros productos directos configurados en Recetas.</p>
              </div>
              <input
                type="checkbox"
                checked={form.requiresBundle}
                onChange={(event) => setForm((current) => ({ ...current, requiresBundle: event.target.checked }))}
                className="h-5 w-5 shrink-0 rounded border-stone-300 text-brand-600 focus:ring-brand-500"
              />
            </label> : null}
            <label className="flex min-w-0 items-center justify-between gap-3 rounded-[1.5rem] border border-stone-200 bg-stone-50 px-3.5 py-3.5 md:col-span-2">
              <div>
                <p className="text-[15px] font-medium text-ink">Producto activo</p>
                <p className="text-[13px] leading-6 text-stone-500">Los inactivos desaparecen de la operación sin perder trazabilidad histórica.</p>
              </div>
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(event) => setForm((current) => ({ ...current, isActive: event.target.checked }))}
                className="h-5 w-5 shrink-0 rounded border-stone-300 text-brand-600 focus:ring-brand-500"
              />
            </label>
            <div className="md:col-span-2">
              <Field label="Descripción">
                <Textarea value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} />
              </Field>
            </div>
            <div className="grid min-w-0 grid-cols-2 gap-2 md:col-span-2 lg:flex lg:flex-wrap lg:gap-3">
              <Button type="submit" className="col-span-2 h-auto min-h-11 whitespace-normal py-2 leading-tight lg:flex-[1_1_12rem]" disabled={saveProduct.isPending || (submitAttempted && Object.keys(formErrors).length > 0)}>
                {saveProduct.isPending ? 'Guardando...' : selectedProduct ? 'Guardar cambios' : 'Crear producto'}
              </Button>
              {selectedProduct ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="h-auto min-h-11 whitespace-normal px-2 py-2 leading-tight"
                  disabled={deleteProduct.isPending}
                  onClick={() => setConfirmDelete({ id: selectedProduct.id, name: selectedProduct.name })}
                >
                  <Trash2 aria-hidden="true" className="h-4 w-4 shrink-0" />
                  Eliminar
                </Button>
              ) : null}
              {selectedProduct ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="h-auto min-h-11 whitespace-normal px-2 py-2 leading-tight"
                  onClick={() => {
                    setSelectedProduct(null);
                    setForm(initialForm);
                  }}
                >
                  Cancelar
                </Button>
              ) : null}
            </div>
          </form>
        </Card>
      </div>
      {confirmDelete ? (
        <ConfirmDialog
          open
          title="Eliminar producto"
          message={`¿Eliminar ${confirmDelete.name}? Esta accion no se puede deshacer.`}
          confirmLabel="Eliminar"
          cancelLabel="Cancelar"
          destructive
          onConfirm={() => {
            deleteProduct.mutate(confirmDelete.id);
            setConfirmDelete(null);
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      ) : null}
    </div>
  );
}
