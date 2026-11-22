'use client';

import { useState, type FormEvent } from 'react';
import { ListPlus } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { StatusBanner } from '@/components/ui/status-banner';
import { useSofiaCrmCreateTask } from '@/features/sofia/queries';
import { ApiError } from '@/lib/api';
import { CustomerPicker } from '../pipeline/CustomerPicker';

const TYPE_OPTIONS: { value: 'TASK' | 'FOLLOW_UP'; label: string }[] = [
  { value: 'TASK', label: 'Tarea' },
  { value: 'FOLLOW_UP', label: 'Seguimiento' },
];

const PRIORITY_OPTIONS: { value: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'; label: string }[] = [
  { value: 'LOW', label: 'Baja' },
  { value: 'MEDIUM', label: 'Media' },
  { value: 'HIGH', label: 'Alta' },
  { value: 'URGENT', label: 'Urgente' },
];

export function CreateTaskForm({ onCreated }: { onCreated?: () => void }) {
  const createTask = useSofiaCrmCreateTask();

  const [customerId, setCustomerId] = useState('');
  const [customerLabel, setCustomerLabel] = useState<string | null>(null);
  const [sourceReference, setSourceReference] = useState(() => crypto.randomUUID());
  const [leadId, setLeadId] = useState('');
  const [type, setType] = useState<'TASK' | 'FOLLOW_UP'>('TASK');
  const [priority, setPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'>('MEDIUM');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignedToId, setAssignedToId] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);

    if (createTask.isPending) return;
    if (!customerId.trim() || !title.trim()) {
      setFormError('Selecciona un cliente e ingresa el título.');
      return;
    }
    const due = dueAt ? new Date(dueAt) : null;
    if (due && !Number.isFinite(due.getTime())) { setFormError('Revisa la fecha de vencimiento.'); return; }

    createTask.mutate(
      {
        customerId: customerId.trim(),
        leadId: leadId.trim() || undefined,
        source: 'SOFIA_CRM_MANUAL',
        sourceReference,
        type,
        priority,
        title: title.trim(),
        description: description.trim() || undefined,
        assignedToId: assignedToId.trim() || undefined,
        dueAt: due?.toISOString(),
      },
      {
        onSuccess: () => {
          setCustomerId('');
          setCustomerLabel(null);
          setSourceReference(crypto.randomUUID());
          setLeadId('');
          setType('TASK');
          setPriority('MEDIUM');
          setTitle('');
          setDescription('');
          setAssignedToId('');
          setDueAt('');
          onCreated?.();
        },
      },
    );
  }

  return (
    <Card data-testid="sofia-crm-tasks-create-form">
      <div className="flex items-center gap-2">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-brand-100 bg-brand-50 text-brand-700" aria-hidden="true">
          <ListPlus className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-stone-500">Nueva tarea</p>
          <h2 className="text-[1.05rem] font-bold leading-tight text-ink">Crear tarea o seguimiento</h2>
        </div>
      </div>
      <p className="mt-2.5 text-[12.5px] leading-5.5 text-stone-600">
        Organiza la próxima gestión con el cliente.
      </p>

      <form className="mt-4 space-y-4" onSubmit={handleSubmit}>
        <div className="space-y-2">
          <p className="text-xs font-semibold text-stone-700">Cliente · obligatorio</p>
          <CustomerPicker selectedCustomerId={customerId || null} selectedCustomerLabel={customerLabel}
            onSelect={(id, label) => { setCustomerId(id); setCustomerLabel(label); setLeadId(''); }}
            onClear={() => { setCustomerId(''); setCustomerLabel(null); setLeadId(''); }} />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Tipo">
            <Select value={type} onChange={(event) => setType(event.target.value as 'TASK' | 'FOLLOW_UP')} data-testid="sofia-crm-tasks-select-type">
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Prioridad">
            <Select
              value={priority}
              onChange={(event) => setPriority(event.target.value as 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT')}
              data-testid="sofia-crm-tasks-select-priority"
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="Título" required>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Ej. Confirmar dirección de entrega"
            maxLength={160}
            data-testid="sofia-crm-tasks-input-title"
          />
        </Field>

        <Field label="Descripción" hint="Opcional.">
          <Textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Detalle interno del seguimiento…"
            rows={3}
            maxLength={1000}
            data-testid="sofia-crm-tasks-textarea-description"
          />
        </Field>

        <Field label="Vencimiento" hint="Opcional.">
          <Input type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} data-testid="sofia-crm-tasks-input-due-at" />
        </Field>
        <details className="rounded-xl border border-stone-200 p-3">
          <summary className="cursor-pointer text-xs font-semibold text-stone-600">Vinculación y asignación avanzada</summary>
          <div className="mt-3 space-y-3">
          <Field label="Referencia de oportunidad" hint="Opcional. Identificador de una oportunidad del mismo cliente.">
            <Input value={leadId} onChange={(event) => setLeadId(event.target.value)} maxLength={64} data-testid="sofia-crm-tasks-input-lead-id" />
          </Field>
          <Field label="Referencia del responsable" hint="Opcional. Identificador del usuario autorizado.">
            <Input
              value={assignedToId}
              onChange={(event) => setAssignedToId(event.target.value)}
              maxLength={64}
              data-testid="sofia-crm-tasks-input-assigned-to"
            />
          </Field>

          </div>
        </details>

        {formError ? (
          <div data-testid="sofia-crm-tasks-form-error">
            <StatusBanner tone="danger" title="Revisa el formulario" description={formError} />
          </div>
        ) : null}

        {createTask.isError ? (
          <div data-testid="sofia-crm-tasks-create-error">
            <StatusBanner
              tone="danger"
              title="No se pudo crear la tarea"
              description={createTask.error instanceof ApiError ? createTask.error.message : 'Ocurrió un error inesperado.'}
            />
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button type="submit" disabled={createTask.isPending} data-testid="sofia-crm-tasks-submit">
            {createTask.isPending ? 'Creando…' : 'Crear tarea'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
