'use client';

import { useState, type FormEvent } from 'react';
import { AlertCircle, UserPlus } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError } from '@/lib/api';
import { useSofiaCrmCreateLead } from '@/features/sofia/queries';
import type { SofiaCrmPipeline } from '@/features/sofia/contracts';
import { CustomerPicker } from './CustomerPicker';
import { CRM_LEAD_SOURCE_LABEL, CRM_LEAD_SOURCE_OPTIONS } from './lead-display';

/** Formulario mínimo para crear un lead real — nunca fabrica un `customerId`. */
export function CreateLeadForm({ pipeline, onClose }: { pipeline: SofiaCrmPipeline; onClose: () => void }) {
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [customerLabel, setCustomerLabel] = useState<string | null>(null);
  const [currentStageId, setCurrentStageId] = useState(() => [...pipeline.stages].sort((a, b) => a.position - b.position)[0]?.id ?? '');
  const [source, setSource] = useState<(typeof CRM_LEAD_SOURCE_OPTIONS)[number]>('AUTHORIZED_OPERATOR');
  const [sourceReference, setSourceReference] = useState<string>(() => crypto.randomUUID());
  const [title, setTitle] = useState('');
  const [ownerId, setOwnerId] = useState('');

  const createLead = useSofiaCrmCreateLead();

  const canSubmit = Boolean(customerId) && Boolean(currentStageId) && sourceReference.trim().length > 0 && title.trim().length > 0;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!customerId || !canSubmit || createLead.isPending) return;
    createLead.mutate(
      {
        customerId,
        pipelineId: pipeline.id,
        currentStageId,
        source,
        sourceReference: sourceReference.trim(),
        title: title.trim(),
        ownerId: ownerId.trim().length > 0 ? ownerId.trim() : undefined,
      },
      {
        onSuccess: () => onClose(),
      },
    );
  }

  return (
    <Card data-testid="sofia-crm-pipeline-create-lead-form">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-brand-100 bg-brand-50 text-brand-700" aria-hidden="true">
            <UserPlus className="h-5 w-5" />
          </span>
          <div>
            <h2 className="text-[15px] font-extrabold text-ink">Nueva oportunidad</h2>
            <p className="mt-0.5 max-w-md text-[12px] leading-5 text-stone-600">
              Registra el próximo paso con un cliente en «{pipeline.name}».
            </p>
          </div>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose} data-testid="sofia-crm-pipeline-create-lead-cancel">
          Cancelar
        </Button>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
        <div>
          <label className="mb-1 block text-[11px] font-bold uppercase tracking-[0.08em] text-stone-600">Cliente</label>
          <CustomerPicker
            selectedCustomerId={customerId}
            selectedCustomerLabel={customerLabel}
            onSelect={(id, label) => {
              setCustomerId(id);
              setCustomerLabel(label);
            }}
            onClear={() => {
              setCustomerId(null);
              setCustomerLabel(null);
            }}
          />
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-[0.08em] text-stone-600">Etapa inicial</label>
            <Select value={currentStageId} onChange={(event) => setCurrentStageId(event.target.value)} data-testid="sofia-crm-pipeline-create-lead-stage">
              {pipeline.stages
                .slice()
                .sort((a, b) => a.position - b.position)
                .map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.name}
                  </option>
                ))}
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-[0.08em] text-stone-600">Origen</label>
            <Select
              value={source}
              onChange={(event) => setSource(event.target.value as (typeof CRM_LEAD_SOURCE_OPTIONS)[number])}
              data-testid="sofia-crm-pipeline-create-lead-source"
            >
              {CRM_LEAD_SOURCE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {CRM_LEAD_SOURCE_LABEL[option]}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <details className="rounded-xl border border-stone-200 p-3">
          <summary className="cursor-pointer text-xs font-semibold text-stone-600">Vinculación avanzada</summary>
          <div className="mt-3 space-y-3">
          <label className="block space-y-1 text-xs font-semibold text-stone-600">Referencia de origen
          <Input
            value={sourceReference}
            onChange={(event) => setSourceReference(event.target.value)}
            maxLength={160}
            data-testid="sofia-crm-pipeline-create-lead-source-reference"
          /></label>
          <label className="block space-y-1 text-xs font-semibold text-stone-600">Referencia del responsable (opcional)
            <Input value={ownerId} onChange={(event) => setOwnerId(event.target.value)} maxLength={64} data-testid="sofia-crm-pipeline-create-lead-owner" />
          </label>
          </div>
        </details>

        <div>
          <label className="mb-1 block text-[11px] font-bold uppercase tracking-[0.08em] text-stone-600" htmlFor="crm-lead-title">Título de la oportunidad</label>
          <Input
            id="crm-lead-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Ej: Interesado en catering para evento"
            maxLength={160}
            data-testid="sofia-crm-pipeline-create-lead-title"
          />
        </div>

        {createLead.isError && (
          <p className="flex items-start gap-1.5 text-[12px] font-semibold text-red-700" role="alert">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {createLead.error instanceof ApiError ? createLead.error.message : 'No se pudo crear el lead.'}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="submit" size="sm" disabled={!canSubmit || createLead.isPending} data-testid="sofia-crm-pipeline-create-lead-submit">
            {createLead.isPending ? 'Creando…' : 'Crear oportunidad'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
