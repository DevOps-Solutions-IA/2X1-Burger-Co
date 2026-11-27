'use client';

import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { commercialProductName, sortCatalogProducts } from '@/lib/catalog-product-order';
import { formatNumber } from '@/lib/format';
import { formatMoney as formatCurrency } from '@/lib/money-format';
import type { Product } from './pos.types';

export function PosProductGrid({
  products,
  isLoading,
  onAddToCart,
  availabilityByProductId,
}: {
  products: Product[];
  isLoading: boolean;
  onAddToCart: (product: Product) => void;
  availabilityByProductId?: Record<string, boolean>;
}) {
  return (
    <div className="grid max-h-[min(46dvh,24rem)] min-w-0 grid-cols-1 gap-2 overflow-y-auto p-3 max-xl:auto-rows-max min-[360px]:grid-cols-2 sm:max-h-[29.25rem] sm:max-xl:gap-3 sm:max-xl:p-4 xl:gap-3.5 xl:p-6 xl:pr-4 xl:[scrollbar-width:none] xl:[&::-webkit-scrollbar]:hidden">
      {isLoading
        ? Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-48 rounded-[1.75rem] max-xl:h-28" />
          ))
        : null}

      {sortCatalogProducts(products).map((product) => {
        const isLowStock =
          product.kind === 'DIRECT_STOCK' &&
          Number(product.stockMin) > 0 &&
          Number(product.currentStock) <= Number(product.stockMin);
        const outOfStock =
          (product.kind === 'DIRECT_STOCK' && Number(product.currentStock) <= 0) ||
          (product.kind === 'PREPARED' && availabilityByProductId?.[product.id] === false);

        return (
          <button
            key={product.id}
            type="button"
            data-testid={`pos-product-${product.code.toLowerCase()}`}
            className={`flex min-w-0 flex-col rounded-[1.4rem] border p-3 text-left transition max-xl:min-h-28 max-sm:rounded-2xl max-sm:p-2.5 xl:min-h-[12.6rem] xl:p-3.5 ${outOfStock ? 'cursor-not-allowed border-stone-200 bg-stone-50 opacity-60' : 'border-stone-200 bg-white hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-soft'}`}
            onClick={() => onAddToCart(product)}
            disabled={outOfStock}
          >
            <div className="flex flex-col items-start gap-2 max-xl:gap-1">
              <div className="flex flex-wrap gap-2 max-xl:gap-1">
                <Badge tone={product.kind === 'DIRECT_STOCK' ? 'success' : 'default'}>
                  {product.kind === 'DIRECT_STOCK' ? 'Stock directo' : 'Preparado'}
                </Badge>
                {isLowStock ? <Badge tone="danger">Stock bajo</Badge> : null}
                {outOfStock ? <Badge tone="danger">{product.kind === 'PREPARED' ? 'Sin ingredientes' : 'Sin stock'}</Badge> : null}
              </div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-stone-400 max-xl:[overflow-wrap:anywhere] max-sm:sr-only">
                {product.category.name}
              </p>
            </div>

            <div className="mt-3 flex-1 max-xl:mt-1.5 max-xl:w-full">
              <p className="text-[1rem] font-semibold leading-tight text-ink max-xl:[overflow-wrap:anywhere] max-sm:text-sm lg:text-[1.05rem] xl:line-clamp-2">{commercialProductName(product)}</p>
              <p className="mt-1 text-[12px] font-medium text-stone-500 max-xl:[overflow-wrap:anywhere] max-sm:mt-0.5">{product.code}</p>
            </div>

            <div className="mt-3 flex items-end justify-between gap-3 max-xl:mt-2 max-xl:flex-wrap max-xl:gap-x-2 max-xl:gap-y-1">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-400">Precio</p>
                <p className="numeric-tabular mt-1 text-[1.15rem] font-bold leading-none text-ink max-sm:text-base">
                  {formatCurrency(product.salePrice)}
                </p>
              </div>
              {product.kind === 'DIRECT_STOCK' ? (
                <div className="text-right min-[360px]:max-sm:flex min-[360px]:max-sm:w-full min-[360px]:max-sm:items-baseline min-[360px]:max-sm:justify-between min-[360px]:max-sm:gap-2">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-400">Stock</p>
                  <p className={`numeric-tabular mt-1 text-[13px] font-bold leading-none ${outOfStock ? 'text-danger' : isLowStock ? 'text-amber-600' : 'text-ink'}`}>
                    {formatNumber(product.currentStock)}
                  </p>
                </div>
              ) : null}
            </div>
          </button>
        );
      })}
    </div>
  );
}
