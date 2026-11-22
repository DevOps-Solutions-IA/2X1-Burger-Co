'use client';

import { RefreshCw } from 'lucide-react';
import { ControlTowerFrame } from '@/components/sofia';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SectionTitle } from '@/components/ui/section-title';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBanner } from '@/components/ui/status-banner';
import { useSofiaConversationsInbox } from '@/features/sofia/queries';
import { ConversationsInboxView } from '@/features/sofia/conversations/ConversationsInboxView';
import { formatDateTime } from '@/lib/format';

export default function SofiaConversationsPage() {
  const inbox = useSofiaConversationsInbox();

  return <ControlTowerFrame>
    <div className="min-w-0 space-y-5" data-testid="sofia-conversations-page">
      <SectionTitle eyebrow="Atención supervisada" title="Conversaciones"
        description="Consulta mensajes y prioridades de atención. Esta bandeja es de solo lectura: no envía respuestas ni cambia pedidos o pagos."
        status={<Badge tone="neutral">Solo lectura</Badge>}
        actions={<Button type="button" variant="secondary" disabled={inbox.isFetching}
          data-testid="sofia-conversations-refresh" onClick={() => { void inbox.refetch(); }}>
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${inbox.isFetching ? 'motion-safe:animate-spin' : ''}`} />
          {inbox.isFetching ? 'Actualizando…' : 'Actualizar'}
        </Button>} />
      {inbox.isLoading ? <div role="status" aria-live="polite" className="grid gap-4 lg:grid-cols-2" data-testid="sofia-conversations-boundary-loading">
        <span className="sr-only">Cargando conversaciones</span>
        <Skeleton className="h-80 rounded-2xl" /><Skeleton className="h-80 rounded-2xl" />
      </div> : inbox.isError || !inbox.data ? <div role="alert" data-testid="sofia-conversations-boundary-error">
        <StatusBanner tone="danger" title="No pudimos consultar las conversaciones"
          description="No se muestra información anterior sin confirmar. Reintenta la consulta para continuar."
          action={<Button type="button" variant="secondary" disabled={inbox.isFetching}
            data-testid="sofia-conversations-retry" onClick={() => { void inbox.refetch(); }}>Reintentar consulta</Button>} />
      </div> : <>
        <p role="status" className="text-xs text-stone-500">
          {inbox.isFetching ? 'Actualizando la consulta…' : `Consulta del servidor: ${formatDateTime(inbox.data.generatedAt)}`}
        </p>
        <ConversationsInboxView inbox={inbox.data} />
      </>}
    </div>
  </ControlTowerFrame>;
}
