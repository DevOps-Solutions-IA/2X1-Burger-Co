import { CrmFrame } from '@/components/sofia';
import { CustomersListView } from '@/features/sofia/crm/CustomersListView';

export default function SofiaCrmCustomersPage() {
  return (
    <CrmFrame>
      <CustomersListView />
    </CrmFrame>
  );
}
