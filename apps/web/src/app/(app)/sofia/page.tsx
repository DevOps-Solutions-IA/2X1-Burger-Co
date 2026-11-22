'use client';

import Link from 'next/link';
import { ArrowRight, MessageSquare, Users, ListChecks, Smartphone } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { ControlTowerFrame, PageHeader, QueryStateBoundary, StatusBadge } from '@/components/sofia';
import { useSofiaDashboardSummary } from '@/features/sofia/queries';
import { operationalControlState } from '@/features/sofia/operational-summary';

const workspaces = [
  { href: '/sofia/conversations', title: 'Conversaciones', action: 'Abrir bandeja', icon: MessageSquare },
  { href: '/sofia/crm/customers', title: 'Clientes', action: 'Consultar directorio', icon: Users },
  { href: '/sofia/crm/tasks', title: 'Seguimientos', action: 'Ver tareas', icon: ListChecks },
] as const;

export default function SofiaOverviewPage() {
  const dashboardQuery = useSofiaDashboardSummary();

  return (
    <div className="space-y-4" data-testid="sofia-overview-page">
      <ControlTowerFrame>
        <QueryStateBoundary
          isLoading={dashboardQuery.isLoading}
          isError={dashboardQuery.isError}
          error={dashboardQuery.error}
          data={dashboardQuery.data}
          loadingLabel="Cargando Sofía..."
          errorTitle="No se pudo cargar el resumen"
          data-testid="sofia-overview"
        >
          {(dashboard) => {
            const control = operationalControlState(dashboard.general);
            return (
              <>
                <PageHeader eyebrow="Operación" title="Sofía" data-testid="sofia-overview-header"
                  statusBadges={<StatusBadge tone={control.tone} label={control.label} />}
                />
                <Card className="p-5 sm:p-6" data-testid="sofia-overview-operational-status">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ink text-brand-400" aria-hidden="true"><Smartphone className="h-5 w-5" /></span>
                      <div>
                        <h2 className="text-base font-bold text-ink">WhatsApp</h2>
                        <p className="mt-1 text-sm text-stone-600">{dashboard.whatsappQr.connected ? 'Cuenta vinculada' : 'Sin cuenta conectada'}</p>
                      </div>
                    </div>
                    <Link href="/sofia/whatsapp-qr" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-brand-500 px-4 text-sm font-semibold text-ink hover:bg-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2">
                      Gestionar cuenta <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  </div>
                  <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-4" role="status">
                    <StatusBadge tone={dashboard.whatsappQr.connected ? 'success' : 'warning'} label={dashboard.whatsappQr.connected ? 'Conectado' : 'Desconectado'} />
                    <StatusBadge tone="read_only" label={dashboard.general.receiveOnly ? 'Solo recepción' : 'Canal sin recepción habilitada'} />
                    <StatusBadge tone="blocked" label="Envío deshabilitado" />
                    <Link href="/sofia/safety" className="inline-flex min-h-11 items-center rounded-lg px-2 text-xs font-semibold text-brand-900 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400" data-testid="sofia-overview-link-safety">Ver controles</Link>
                  </div>
                </Card>
                <div className="grid gap-3 md:grid-cols-3" data-testid="sofia-overview-stats">
                  {workspaces.map(({ href, title, action, icon: Icon }) => (
                    <Link key={href} href={href} className="group block rounded-[1.45rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2">
                      <Card className="flex h-full items-center gap-3 p-5 transition-[border-color,box-shadow] group-hover:border-brand-300 group-hover:shadow-soft">
                        <Icon className="h-5 w-5 shrink-0 text-brand-900" aria-hidden="true" />
                        <div className="min-w-0 flex-1"><h2 className="text-sm font-bold text-ink">{title}</h2><p className="mt-1 text-xs text-stone-600">{action}</p></div>
                        <ArrowRight className="h-4 w-4 shrink-0 text-stone-500" aria-hidden="true" />
                      </Card>
                    </Link>
                  ))}
                </div>
                <nav aria-label="Seguimiento operativo" className="flex flex-wrap gap-x-5 gap-y-1 border-t border-stone-200 pt-2">
                  <Link href="/sofia/validation" className="inline-flex min-h-11 items-center text-xs font-semibold text-stone-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400">Revisiones pendientes</Link>
                  <Link href="/sofia/performance" className="inline-flex min-h-11 items-center text-xs font-semibold text-stone-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400">Historial de actividad</Link>
                </nav>
              </>
            );
          }}
        </QueryStateBoundary>
      </ControlTowerFrame>
    </div>
  );
}
