'use client';

import { Search } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { PosProductGrid } from './PosProductGrid';
import type { Product } from './pos.types';

type ProductCategoryOption = {
  id: string;
  name: string;
};

type PosProductBrowserProps = {
  search: string;
  categoryFilter: string;
  categories: ProductCategoryOption[];
  filteredProducts: Product[];
  isLoading: boolean;
  onSearchChange: (value: string) => void;
  onCategoryFilterChange: (value: string) => void;
  onAddToCart: (product: Product) => void;
  availabilityByProductId?: Record<string, boolean>;
};

export function PosProductBrowser({
  search,
  categoryFilter,
  categories,
  filteredProducts,
  isLoading,
  onSearchChange,
  onCategoryFilterChange,
  onAddToCart,
  availabilityByProductId,
}: PosProductBrowserProps) {
  return (
    <Card className="overflow-hidden p-0 md:max-xl:p-0">
      <div className="space-y-3 border-b border-stone-100 px-3 py-3 max-sm:space-y-2 max-sm:py-2 sm:space-y-4 sm:px-5 sm:py-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 lg:flex lg:items-start lg:justify-between lg:gap-3">
          <div className="max-lg:contents">
            <h2 className="text-[15px] font-extrabold leading-tight tracking-tight text-ink sm:text-lg sm:font-semibold">Carta</h2>
            <p className="text-sm text-stone-500 max-sm:sr-only max-lg:col-span-2 max-lg:row-start-2 lg:mt-1">
              <span className="xl:hidden">Busca por nombre o código, o filtra por categoría.</span>
              <span className="hidden xl:inline">Busca por nombre o código, filtra por categoría y arma la venta o la comanda sin cortar el ritmo de atención.</span>
            </p>
          </div>
          <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-brand-50 px-3.5 py-1.5 text-[11px] font-bold text-brand-900 max-lg:col-start-2 max-lg:row-start-1">
            {filteredProducts.length} listos
          </div>
        </div>

        <div className="grid gap-3 max-sm:gap-2 min-[440px]:max-xl:grid-cols-[minmax(0,1fr)_minmax(14.5rem,40%)] xl:grid-cols-[minmax(0,1fr)_240px]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <Input
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              aria-label="Buscar productos"
              placeholder="Busca por nombre, código o categoría"
              className="h-11 pl-9"
              data-testid="pos-search"
            />
          </div>
          <Select
            aria-label="Filtrar productos por categoría"
            value={categoryFilter}
            onChange={(event) => onCategoryFilterChange(event.target.value)}
          >
            <option value="ALL">Todas las categorías</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <PosProductGrid
        products={filteredProducts}
        isLoading={isLoading}
        onAddToCart={onAddToCart}
        availabilityByProductId={availabilityByProductId}
      />
    </Card>
  );
}
