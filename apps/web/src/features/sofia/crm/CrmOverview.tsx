'use client';

import Link from 'next/link';
import { ArrowRight, ContactRound, ListChecks, Users, Workflow } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { useSofiaCrmCustomers, useSofiaCrmLeads, useSofiaCrmPipelines, useSofiaCrmTasks } from '@/features/sofia/queries';
import { formatNumber } from '@/lib/format';

const CRM_SHORT_PAGE = 1;

function CrmMetric({
  label,
  hint,
  href,
  icon: Icon,
  data,
  isLoading,
  isError,
  onRetry,
  testId,
}: {
  label: string;
  hint: string;
  href: string;
  icon: typeof Users;
  data: { pagination: { total: number } } | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  testId: string;
}) {
  const value = isError ? 'No disponible' : isLoading ? '—' : data ? formatNumber(data.pagination.total) : 'No disponible';
  const accessibleLabel = isError ? `${label}: no disponible, error al consultar el servidor` : `${label}: ${value}`;

  return (
    <Card className="group h-full min-h-36 border-stone-200 bg-white p-5 transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-md" data-testid={testId} aria-label={accessibleLabel}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-stone-600">{label}</p>
            <p className="numeric-tabular mt-3 min-h-9 break-words text-2xl font-extrabold leading-tight text-ink" aria-live="polite">
              {value}
            </p>
          </div>
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-brand-200 bg-brand-50 text-brand-800" aria-hidden="true">
            <Icon className="h-5 w-5" />
          </span>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="text-xs leading-5 text-stone-600">{isError ? 'No se pudo consultar el servidor.' : hint}</span>
          {isError ? (
            <button type="button" onClick={onRetry} className="min-h-11 shrink-0 rounded-lg px-2 text-xs font-bold text-brand-800 underline decoration-brand-400 underline-offset-2 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200" aria-label={`Reintentar consulta: ${label}`}>
              Reintentar
            </button>
          ) : (
            <Link href={href} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-bold text-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200">
              Abrir <ArrowRight className="h-4 w-4 text-stone-500 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </Link>
          )}
        </div>
    </Card>
  );
}

const workAreas = [
  { href: '/sofia/crm/customers', label: 'Directorio de clientes', detail: 'Busca identidades protegidas y abre el perfil del cliente.', icon: ContactRound },
  { href: '/sofia/crm/pipeline', label: 'Pipeline comercial', detail: 'Consulta leads y sus etapas registradas.', icon: Workflow },
  { href: '/sofia/crm/tasks', label: 'Tareas y seguimientos', detail: 'Revisa vencimientos, responsables y estado.', icon: ListChecks },
] as const;

export function CrmOverview() {
  const customers = useSofiaCrmCustomers({ page: CRM_SHORT_PAGE, limit: CRM_SHORT_PAGE });
  const leads = useSofiaCrmLeads({ page: CRM_SHORT_PAGE, limit: CRM_SHORT_PAGE });
  const pipelines = useSofiaCrmPipelines(CRM_SHORT_PAGE, CRM_SHORT_PAGE);
  const openTasks = useSofiaCrmTasks({ page: CRM_SHORT_PAGE, limit: CRM_SHORT_PAGE, status: 'OPEN' });

  return (
    <div className="space-y-6" data-testid="sofia-crm-overview-page">
      <header className="overflow-hidden rounded-[1.75rem] border border-stone-200 bg-white shadow-soft">
        <div className="h-1.5 bg-brand-500" aria-hidden="true" />
        <div className="flex flex-col gap-5 px-5 py-6 sm:px-7 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs font-extrabold uppercase tracking-[0.18em] text-brand-800">2X1 Burger Co. · Relaciones</p>
            <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">CRM</h1>
            <p className="mt-2 max-w-[62ch] text-sm leading-6 text-stone-600">
              Clientes, oportunidades y seguimientos del equipo, conectados a los registros reales del sistema.
            </p>
          </div>
          <Link
            href="/sofia/crm/pipeline"
            className="inline-flex min-h-11 items-center justify-center gap-2 self-start rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-ink shadow-soft transition-colors hover:bg-brand-600 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200 lg:self-auto"
            data-testid="sofia-crm-overview-pipeline-link"
          >
            Abrir pipeline <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </header>

      <section aria-labelledby="crm-summary-heading" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-[0.15em] text-stone-500">Estado del trabajo</p>
            <h2 id="crm-summary-heading" className="mt-1 text-lg font-bold text-ink">Resumen conectado</h2>
          </div>
          <p className="text-xs text-stone-500">Los conteos provienen del API y mantienen su estado de carga o error.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <CrmMetric label="Clientes" hint="Directorio completo" href="/sofia/crm/customers" icon={Users} data={customers.data} isLoading={customers.isLoading} isError={customers.isError} onRetry={() => { void customers.refetch(); }} testId="sofia-crm-overview-customers" />
          <CrmMetric label="Leads" hint="Todos los estados del pipeline" href="/sofia/crm/pipeline" icon={Workflow} data={leads.data} isLoading={leads.isLoading} isError={leads.isError} onRetry={() => { void leads.refetch(); }} testId="sofia-crm-overview-leads" />
          <CrmMetric label="Pipelines" hint="Configurados en el CRM" href="/sofia/crm/pipeline" icon={ContactRound} data={pipelines.data} isLoading={pipelines.isLoading} isError={pipelines.isError} onRetry={() => { void pipelines.refetch(); }} testId="sofia-crm-overview-pipelines" />
          <CrmMetric label="Tareas abiertas" hint="Pendientes de iniciar" href="/sofia/crm/tasks" icon={ListChecks} data={openTasks.data} isLoading={openTasks.isLoading} isError={openTasks.isError} onRetry={() => { void openTasks.refetch(); }} testId="sofia-crm-overview-open-tasks" />
        </div>
      </section>

      <section aria-labelledby="crm-workareas-heading" className="space-y-3">
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-[0.15em] text-stone-500">Áreas de trabajo</p>
          <h2 id="crm-workareas-heading" className="mt-1 text-lg font-bold text-ink">Continúa donde lo necesitas</h2>
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          {workAreas.map(({ href, label, detail, icon: Icon }) => (
            <Link key={href} href={href} className="group min-w-0 rounded-2xl focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-200">
              <Card className="flex h-full min-h-28 items-start gap-4 border-stone-200 p-5 transition-[border-color,box-shadow] group-hover:border-brand-300 group-hover:shadow-md">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink text-brand-400" aria-hidden="true">
                  <Icon className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-bold text-ink">{label}</span>
                  <span className="mt-1 block text-sm leading-5 text-stone-600">{detail}</span>
                </span>
                <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-stone-400 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
              </Card>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
