import { CrmFrame, PageHeader } from '@/components/sofia';
import { CustomersListView } from '@/features/sofia/crm/CustomersListView';

export default function SofiaCrmCustomersPage() {
  return (
    <CrmFrame>
      <div className="space-y-4" data-testid="sofia-crm-customers-page">
        <PageHeader
          eyebrow="CRM"
          title="Clientes"
          description="Directorio del CRM con identidad enmascarada, etiquetas y acceso al perfil de cada cliente."
          data-testid="sofia-crm-customers-header"
        />
        <CustomersListView />
      </div>
    </CrmFrame>
  );
}
