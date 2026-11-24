import { CrmFrame, PageHeader } from '@/components/sofia';
import { CampaignsView } from '@/features/sofia/crm/campaigns/CampaignsView';

export default function SofiaCrmCampaignsPage() {
  return (
    <CrmFrame>
      <div className="space-y-4" data-testid="sofia-crm-campaigns-page">
        <PageHeader
          eyebrow="CRM"
          title="Campañas"
          description="Prepara borradores por segmento. El envío de mensajes permanece bloqueado."
          data-testid="sofia-crm-campaigns-header"
        />
        <CampaignsView />
      </div>
    </CrmFrame>
  );
}
