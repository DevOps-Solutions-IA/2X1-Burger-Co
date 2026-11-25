'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowUpRight, Search, Tags, Users, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Pager, StatusBadge } from '@/components/sofia';
import { customerDisplayName, customerInitials } from '@/features/sofia/crm-display';
import { useSofiaCrmCustomers } from '@/features/sofia/queries';
import { formatDate, formatNumber } from '@/lib/format';

const PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 300;

export function CustomersListView() {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const customers = useSofiaCrmCustomers({ q: debouncedSearch, page, limit: PAGE_SIZE });

  return (
    <div className="space-y-5" data-testid="sofia-crm-customers-page">
      <header className="flex flex-col gap-4 border-b border-stone-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-extrabold uppercase tracking-[0.16em] text-brand-900">2X1 Burger Co. · CRM</p>
          <h1 className="mt-1.5 text-3xl font-extrabold tracking-tight text-ink">Clientes</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-stone-600">Directorio protegido con identidad enmascarada y acceso al perfil del cliente.</p>
        </div>
        {customers.data && !customers.isError ? (
          <div className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-stone-700" aria-live="polite">
            <Users className="h-4 w-4 text-brand-900" aria-hidden="true" />
            <span data-testid="sofia-crm-customers-stat-total">{formatNumber(customers.data.pagination.total)} clientes</span>
          </div>
        ) : null}
      </header>

      <Card className="border-stone-200 p-3 sm:p-4" data-testid="sofia-crm-customers-search">
        <label htmlFor="crm-customer-search" className="sr-only">Buscar clientes por nombre o identidad protegida</label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-500" aria-hidden="true" />
          <Input
            id="crm-customer-search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Buscar cliente por nombre o identidad…"
            className="pl-10 pr-12"
            data-testid="sofia-crm-customers-search-input"
          />
          {searchInput.length > 0 && (
            <button
              type="button"
              onClick={() => setSearchInput('')}
              className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200"
              aria-label="Limpiar búsqueda"
              data-testid="sofia-crm-customers-search-clear"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </Card>

      {customers.isError ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5" role="alert" data-testid="sofia-crm-customers-error">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-800" aria-hidden="true" />
            <div className="flex-1">
              <h2 className="font-bold text-red-950">No se pudo cargar el directorio</h2>
              <p className="mt-1 text-sm text-red-900">La información sigue sin estar disponible. Intenta consultar de nuevo.</p>
              <button type="button" onClick={() => { void customers.refetch(); }} className="mt-3 min-h-11 rounded-lg bg-white px-3 text-sm font-bold text-red-950 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-red-200">
                Reintentar
              </button>
            </div>
          </div>
        </div>
      ) : customers.isLoading || !customers.data ? (
        <div className="space-y-3" role="status" aria-live="polite" data-testid="sofia-crm-customers-loading">
          <span className="sr-only">Cargando clientes…</span>
          <div className="h-16 animate-pulse rounded-2xl bg-stone-200" />
          <div className="h-16 animate-pulse rounded-2xl bg-stone-200" />
        </div>
      ) : (
        <div className="space-y-3" data-testid="sofia-crm-customers">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-stone-600">{debouncedSearch ? 'Coincidencias' : 'Directorio'}</p>
              <p className="mt-1 text-sm text-stone-700" aria-live="polite">
                {formatNumber(customers.data.pagination.total)} resultados · página {customers.data.pagination.page} de {Math.max(1, customers.data.pagination.pages)}
              </p>
            </div>
            <p className="text-xs text-stone-600"><Tags className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />Etiquetas de relación</p>
          </div>

          <Card className="overflow-hidden border-stone-200 p-0" data-testid="sofia-crm-customers-list">
            {customers.data.data.length === 0 ? (
              <div className="p-5 sm:p-8">
                <EmptyState
                  icon={<Users className="h-5 w-5" aria-hidden="true" />}
                  title={debouncedSearch ? 'Sin coincidencias' : 'Aún no hay clientes'}
                  description={debouncedSearch ? 'Prueba con otro nombre o término de búsqueda.' : 'Los clientes aparecerán aquí cuando existan registros en el sistema.'}
                />
              </div>
            ) : (
              <>
                <div className="hidden grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_8rem] gap-4 border-b border-stone-200 bg-stone-50 px-5 py-3 text-[10px] font-extrabold uppercase tracking-[0.12em] text-stone-600 md:grid">
                  <span>Cliente</span><span>Identidad</span><span>Desde</span><span className="text-right">Estado</span>
                </div>
                <ul className="divide-y divide-stone-100" aria-label="Clientes registrados">
                  {customers.data.data.map((customer) => {
                    const primaryIdentity = customer.identities.find((identity) => identity.isPrimary) ?? customer.identities[0];
                    const name = customerDisplayName(customer.displayName);
                    return (
                      <li key={customer.id}>
                        <Link
                          href={`/sofia/crm/customers/${customer.id}`}
                          className="group grid min-h-[76px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors hover:bg-amber-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-600 sm:px-5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_8rem] md:gap-4"
                          data-testid="sofia-crm-customer-row"
                        >
                          <span className="contents md:flex md:min-w-0 md:items-center md:gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink text-xs font-extrabold text-brand-300" aria-hidden="true">
                              {customerInitials(customer.displayName)}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-bold text-ink">{name}</span>
                              <span className="mt-1 block truncate text-xs text-stone-600 md:hidden">{primaryIdentity?.valueMasked ?? 'Sin identidad registrada'}</span>
                              {customer.tags.length ? (
                                <span className="mt-1.5 flex flex-wrap gap-1">
                                  {customer.tags.slice(0, 3).map((tag) => <Badge key={tag.id} tone="neutral">{tag.name}</Badge>)}
                                  {customer.tags.length > 3 ? <span className="self-center text-[10px] font-semibold text-stone-600">+{customer.tags.length - 3}</span> : null}
                                </span>
                              ) : null}
                            </span>
                            {/* Keep the responsive date and accessible identity inside the
                                first logical cell. The row must have exactly four direct
                                cells even before responsive styles finish loading. */}
                            <span className="col-start-2 row-start-2 text-[11px] text-stone-600 md:hidden">Cliente desde {formatDate(customer.createdAt)}</span>
                            <span className="sr-only">Abrir perfil de {name}</span>
                          </span>
                          <span className="hidden min-w-0 truncate text-sm font-medium text-stone-700 md:block">{primaryIdentity?.valueMasked ?? 'Sin identidad'}</span>
                          <span className="hidden text-sm text-stone-700 md:block">{formatDate(customer.createdAt)}</span>
                          <span className="col-start-3 row-start-1 flex items-center gap-2 md:col-auto md:row-auto md:justify-end">
                            <StatusBadge tone={customer.status === 'ACTIVE' ? 'success' : 'read_only'} label={customer.status === 'ACTIVE' ? 'Activo' : 'Archivado'} />
                            <ArrowUpRight className="hidden h-4 w-4 text-stone-500 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 md:block" aria-hidden="true" />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </Card>

          <Pager
            page={customers.data.pagination.page}
            limit={customers.data.pagination.limit}
            total={customers.data.pagination.total}
            pages={customers.data.pagination.pages}
            itemsLabel="clientes"
            onPrev={() => setPage((current) => Math.max(1, current - 1))}
            onNext={() => setPage((current) => Math.min(Math.max(1, customers.data?.pagination.pages ?? 1), current + 1))}
            data-testid="sofia-crm-customers-pagination"
          />
        </div>
      )}
    </div>
  );
}
