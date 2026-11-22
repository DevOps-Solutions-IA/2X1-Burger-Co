import { CrmFrame, PageHeader } from '@/components/sofia';
import { TasksView } from '@/features/sofia/crm/tasks/TasksView';

export default function SofiaCrmTasksPage() {
  return (
    <CrmFrame>
      <div className="space-y-4" data-testid="sofia-crm-tasks-page">
        <PageHeader
          eyebrow="CRM"
          title="Tareas"
          description="Organiza pendientes, responsables y vencimientos del equipo."
          data-testid="sofia-crm-tasks-header"
        />
        <TasksView />
      </div>
    </CrmFrame>
  );
}
