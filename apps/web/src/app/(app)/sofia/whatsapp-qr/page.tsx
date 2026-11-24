'use client';

import { ControlTowerFrame, PageHeader, QueryStateBoundary, StatusBadge } from '@/components/sofia';
import { useSofiaQrStatus } from '@/features/sofia/queries';
import { QrStatusCard } from '@/features/sofia/whatsapp-qr/QrStatusCard';

export default function SofiaWhatsappQrPage() {
  const status = useSofiaQrStatus();

  return (
    <ControlTowerFrame>
      <div className="space-y-4" data-testid="sofia-whatsapp-qr-page">
        <PageHeader
          eyebrow="Canal WhatsApp"
          title="Conexión de WhatsApp"
          description="Vincula el canal para recibir mensajes. Conectar WhatsApp no habilita el envío de respuestas."
          statusBadges={
            status.data && !status.isError ? (
              <>
                <StatusBadge tone={status.data.connected ? 'success' : 'blocked'} label={status.data.connected ? 'Canal conectado' : 'Canal no conectado'} />
                <StatusBadge tone="read_only" label={status.data.mode === 'disabled' ? 'Canal deshabilitado' : 'Solo recepción'} />
                <StatusBadge tone="blocked" label="Envío bloqueado" />
              </>
            ) : undefined
          }
          data-testid="sofia-whatsapp-qr-header"
        />

        <QueryStateBoundary
          isLoading={status.isLoading}
          isError={status.isError}
          error={status.error}
          data={status.data}
          loadingLabel="Cargando estado de vinculación de WhatsApp…"
          errorTitle="No se pudo cargar el estado del canal"
          data-testid="sofia-whatsapp-qr"
        >
          {(data) => <QrStatusCard status={data} />}
        </QueryStateBoundary>
      </div>
    </ControlTowerFrame>
  );
}
