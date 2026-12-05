'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, RefreshCw, X } from 'lucide-react';
import { z } from 'zod';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/features/auth/auth-provider';
import { hasPermission } from '@/features/auth/access-control';
import { jornadaProductCounters, jornadaSoldProductCounters } from '@/lib/jornada-product-counters';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';

const saleCountersSchema = z.object({
  sales: z.object({
    byProduct: z.array(z.object({
      productId: z.string().min(1),
      productName: z.string().min(1),
      productCode: z.string().nullable().optional(),
      quantity: z.union([z.number(), z.string()]),
    }).passthrough()),
    itemsSold: z.union([z.number(), z.string()]),
  }).passthrough(),
}).passthrough();

function relativeAge(timestamp: number) {
  if (!timestamp) return null;
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 10) return 'hace instantes';
  if (seconds < 60) return `hace ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `hace ${minutes} min`;
  return `hace ${Math.round(minutes / 60)} h`;
}

/**
 * Jornada sales summary.
 *
 * Desktop restores the approved 3301 five-family presentation, including zeroes.
 * Complete paid-product detail remains available in compact view only.
 */
export function SaleCounters() {
  const { user, loggingOut } = useAuth();
  const canReadCounters = hasPermission(user?.permissions, 'reports.read');
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  const { data, isError, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ['sale-counters'],
    enabled: canReadCounters && !loggingOut,
    // React Query cancels this GET on explicit logout; mutations are unaffected.
    queryFn: async ({ signal }) => {
      const report = saleCountersSchema.parse(await apiFetch<unknown>('/reports/operational', { signal }));
      const paid = jornadaSoldProductCounters(report.sales.byProduct, report.sales.itemsSold);
      return { ...paid, families: jornadaProductCounters(report.sales.byProduct) };
    },
    refetchInterval: 3000,
  });

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1280px)');
    const onChange = () => { if (desktop.matches) setOpen(false); };
    onChange();
    desktop.addEventListener('change', onChange);
    return () => desktop.removeEventListener('change', onChange);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
      );
      const first = controls?.[0];
      const last = controls?.[controls.length - 1];
      const boundary = event.shiftKey ? first : last;
      if (boundary && document.activeElement === boundary) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.removeEventListener('keydown', handler);
      document.body.style.overflow = overflow;
    };
  }, [close, open]);

  if (!canReadCounters) return null;

  const counters = data?.counters ?? [];
  const itemsSold = data?.itemsSold ?? null;
  const maxQty = Math.max(1, ...counters.map((counter) => counter.qty));
  const today = new Date().toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const age = relativeAge(dataUpdatedAt);
  const stale = Boolean(data) && isError;

  const chips = (data?.families ?? []).map((counter) => (
    <span
      key={counter.label}
      data-testid={`sale-counter-family-${counter.label}`}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-brand-500/40 bg-brand-500/15 px-2.5 py-2 2xl:px-4 text-[12px] font-bold shadow-sm backdrop-blur-sm transition hover:border-brand-400 hover:bg-brand-500/25"
    >
      <span className="text-brand-300">{counter.label}</span>
      <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-500 px-1.5 text-[11px] font-extrabold text-black">
        {formatNumber(counter.qty)}
      </span>
    </span>
  ));

  const summaryLabel = itemsSold === null
    ? (isError ? 'Ventas no disponibles' : 'Cargando ventas…')
    : `${formatNumber(itemsSold)} unidades`;

  return (
    <>
      {/* Approved 3301 desktop presentation: five persistent family counters. */}
      <div
        className="hidden min-w-0 flex-1 items-center gap-1.5 xl:flex"
        role="region"
        aria-label="Resumen de ventas de la jornada"
      >
        {itemsSold === null ? (
          <span role="status" className="text-xs text-stone-300">
            {isError ? 'Ventas no disponibles' : 'Cargando ventas…'}
          </span>
        ) : (
          <>
            <span
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-3 py-2 text-[12px] font-bold text-white shadow-sm 2xl:px-4"
              data-testid="topbar-items-sold"
            >
              <span className="text-brand-400">{formatNumber(itemsSold)}</span> unidades vendidas en la jornada
            </span>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto hide-scrollbar" role="region" aria-label="Productos vendidos" tabIndex={0}>{chips}</div>
            {stale ? <span role="status" className="shrink-0 text-[10px] text-amber-300">Sin actualizar</span> : null}
          </>
        )}
      </div>

      {/* Compact view: the approved bottom sheet is opened manually. */}
      <button
        type="button"
        onClick={(event) => { triggerRef.current = event.currentTarget; setOpen(true); }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Ver detalle de ventas de la jornada"
        data-testid="sale-counters-trigger"
        className="group flex h-11 shrink-0 items-center gap-2 rounded-xl border border-white/15 bg-white/[0.08] pl-3 pr-2 text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 xl:hidden"
      >
        <span className="flex min-w-0 flex-col items-start leading-none">
          <span className="text-[9px] font-bold uppercase tracking-[0.16em] text-stone-400">Ventas</span>
          <span
            className={cn(
              'numeric-tabular mt-1 text-[13px] font-extrabold leading-none',
              itemsSold === null ? 'text-stone-400' : 'text-white',
            )}
          >
            {summaryLabel}
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-stone-400 transition group-hover:text-white" aria-hidden="true" />
      </button>

      {mounted && open
        ? createPortal(
            <div className="fixed inset-0 z-[70] xl:hidden">
              <div
                className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
                onClick={close}
                aria-hidden="true"
              />
              <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                data-testid="sale-counters-panel"
                className={cn(
                  'absolute flex flex-col overflow-hidden border border-stone-200 bg-surface shadow-2xl',
                  // Phone: bottom sheet.
                  'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-[1.75rem]',
                  // Compact tablet: keep the bottom-sheet pattern, centered.
                  'sm:inset-x-auto sm:left-1/2 sm:w-full sm:max-w-[32rem] sm:-translate-x-1/2',
                )}
                style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
              >
                <div className="flex items-start justify-between gap-3 border-b border-stone-200 bg-white px-5 pb-4 pt-4">
                  <div className="min-w-0">
                    <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-brand-700">Jornada</p>
                    <h2 id={titleId} className="mt-1 text-[1.05rem] font-extrabold leading-tight text-ink">
                      Ventas de la jornada
                    </h2>
                    <p className="mt-0.5 truncate text-[12px] capitalize text-stone-500">{today}</p>
                  </div>
                  <button
                    ref={closeRef}
                    type="button"
                    onClick={close}
                    aria-label="Cerrar detalle de ventas"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-stone-200 text-stone-600 transition hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {itemsSold === null && !isError ? (
                    <div className="space-y-2 p-5" role="status" aria-live="polite">
                      <div className="h-20 animate-pulse rounded-2xl bg-stone-200/70" />
                      {[0, 1, 2, 3, 4].map((row) => (
                        <div key={row} className="h-11 animate-pulse rounded-xl bg-stone-200/60" />
                      ))}
                      <span className="sr-only">Cargando ventas de la jornada</span>
                    </div>
                  ) : null}

                  {itemsSold === null && isError ? (
                    <div className="p-5" role="alert">
                      <div className="rounded-2xl border border-red-200 bg-red-50 p-4">
                        <p className="text-[13px] font-bold text-red-900">No pudimos cargar las ventas</p>
                        <p className="mt-1 text-[12px] leading-5 text-red-800">
                          La consulta falló. Esto no significa que no haya ventas: los datos no están disponibles.
                        </p>
                        <button
                          type="button"
                          onClick={() => { void refetch(); }}
                          className="mt-3 inline-flex h-11 items-center gap-2 rounded-xl bg-red-900 px-4 text-[12px] font-bold text-white transition hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <RefreshCw className="h-4 w-4" aria-hidden="true" />
                          Reintentar
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {itemsSold !== null ? (
                    <>
                      <div className="px-5 pt-4">
                        <div className="rounded-2xl bg-black px-4 py-3.5 text-white">
                          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-stone-400">
                            Unidades vendidas
                          </p>
                          <p className="numeric-tabular mt-1 text-[2rem] font-extrabold leading-none text-white">
                            {formatNumber(itemsSold)}
                          </p>
                          <p className="mt-1.5 text-[11px] text-stone-400">Total acumulado de la jornada</p>
                        </div>
                      </div>

                      <ul className="mt-3 space-y-1.5 px-5 pb-4" aria-label="Ventas por producto">
                        {counters.length === 0 ? <li className="py-3 text-sm text-stone-500">Aún no hay productos cobrados en esta jornada.</li> : null}
                        {counters.map((counter) => (
                          <li
                            key={counter.id}
                            data-testid={`sale-counter-row-${counter.id}`}
                            className="rounded-xl border border-stone-200 bg-white px-3 py-2.5"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <span className="min-w-0 break-words text-[13px] font-semibold text-ink">
                                {counter.label}
                              </span>
                              <span className="numeric-tabular shrink-0 text-[15px] font-extrabold text-ink">
                                {formatNumber(counter.qty)}
                              </span>
                            </div>
                            <div className="mt-2 h-1 overflow-hidden rounded-full bg-stone-100" aria-hidden="true">
                              <div
                                className="h-full rounded-full bg-brand-500"
                                style={{ width: `${Math.round((counter.qty / maxQty) * 100)}%` }}
                              />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-stone-200 bg-white px-5 py-3">
                  <p className="min-w-0 truncate text-[11px] text-stone-500" role="status">
                    {isError
                      ? 'Consulta no disponible · mostrando la última lectura'
                      : isFetching && !data
                        ? 'Actualizando…'
                        : age
                          ? `Actualizado ${age}`
                          : 'Datos de la jornada'}
                  </p>
                  <button
                    type="button"
                    onClick={() => { void refetch(); }}
                    aria-label="Actualizar ventas"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-stone-200 text-stone-600 transition hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} aria-hidden="true" />
                  </button>
                </div>

                {stale ? (
                  <p className="sr-only" role="status">Los datos mostrados pueden estar desactualizados.</p>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
