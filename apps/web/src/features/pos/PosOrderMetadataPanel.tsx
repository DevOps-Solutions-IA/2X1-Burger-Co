'use client';

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { quickOrderNotes, toggleNoteSnippet } from './pos.helpers';
import type { DiningTable, OrderStatus, OrderType } from './pos.types';

type PosOrderMetadataPanelProps = {
  orderType: OrderType;
  orderStatus: OrderStatus;
  isServed?: boolean;
  selectedTableId: string;
  assignedWaiterId: string;
  eligibleWaiters: Array<{ id: string; fullName: string }>;
  eligibleWaitersLoading: boolean;
  availableTables: DiningTable[];
  orderNotes: string;
  deliverySlot: ReactNode;
  onOrderTypeChange: (value: OrderType) => void;
  onOrderStatusChange: (value: OrderStatus) => void;
  onSelectedTableChange: (value: string) => void;
  onAssignedWaiterChange: (value: string) => void;
  onOrderNotesChange: Dispatch<SetStateAction<string>>;
};

export function PosOrderMetadataPanel({
  orderType,
  orderStatus,
  isServed = orderStatus === 'SERVED',
  selectedTableId,
  assignedWaiterId,
  eligibleWaiters,
  eligibleWaitersLoading,
  availableTables,
  orderNotes,
  deliverySlot,
  onOrderTypeChange,
  onSelectedTableChange,
  onAssignedWaiterChange,
  onOrderNotesChange,
}: PosOrderMetadataPanelProps) {
  return (
    <div className="mt-4 min-w-0 space-y-4 rounded-[1.6rem] border border-stone-200 bg-stone-50/80 p-3 sm:mt-6 sm:space-y-5 sm:p-5" data-testid="pos-order-metadata-panel">
      <div className="border-b border-stone-200 pb-4">
        <p className="font-semibold text-ink">Datos de la comanda</p>
        <p className="mt-1 hidden text-[13px] leading-6 text-stone-500 sm:block">
          Define la atención, el cliente y los detalles del pedido antes de abrir o actualizar la comanda.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0 rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Tipo de atención" required>
            <Select
              className="h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={orderType}
              onChange={(event) => onOrderTypeChange(event.target.value as OrderType)}
              data-testid="pos-delivery-mode"
            >
              <option value="TAKEAWAY">Mostrador</option>
              <option value="DINE_IN">Mesa</option>
              <option value="DELIVERY">Domicilio</option>
              <option value="COUNTER">Venta directa</option>
            </Select>
          </Field>
        </div>
        <div className="min-w-0 rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Estado operativo">
            <div
              role="status"
              aria-live="polite"
              data-testid="pos-operational-status"
              className={`flex h-11 items-center justify-center gap-2 rounded-2xl border px-4 text-sm font-bold ${
                isServed
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-red-300 bg-red-50 text-red-800'
              }`}
            >
              <span aria-hidden="true" className={`h-2 w-2 rounded-full ${isServed ? 'bg-emerald-600' : 'bg-red-600'}`} />
              {isServed ? 'Servida' : 'Abierta'}
            </div>
          </Field>
        </div>
      </div>
      {orderType === 'DINE_IN' ? (
        <div className="rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Mesa asignada" required>
            <Select
              className="h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={selectedTableId}
              onChange={(event) => onSelectedTableChange(event.target.value)}
              data-testid="order-table-select"
            >
              <option value="">Selecciona una mesa</option>
              {availableTables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.area ? `${table.label} · ${table.area}` : table.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Mesero responsable" hint="Solo personal activo habilitado para esta mesa.">
            <Select
              className="mt-3 h-11 rounded-2xl border-stone-300 bg-stone-50 px-4"
              value={assignedWaiterId}
              onChange={(event) => onAssignedWaiterChange(event.target.value)}
              disabled={!selectedTableId || eligibleWaitersLoading}
              data-testid="pos-table-waiter-select"
            >
              <option value="">{eligibleWaitersLoading ? 'Consultando meseros...' : 'Sin asignación específica'}</option>
              {eligibleWaiters.map((waiter) => (
                <option key={waiter.id} value={waiter.id}>{waiter.fullName}</option>
              ))}
            </Select>
          </Field>
        </div>
      ) : null}
      {deliverySlot}
      <div className="grid grid-cols-1 gap-4">
        <div className="min-w-0 rounded-[1.25rem] border border-stone-200 bg-white p-4">
          <Field label="Notas internas" hint="Opcional. Útil para detalles de cocina o servicio.">
            <Textarea
              className="min-h-[108px]"
              value={orderNotes}
              onChange={(event) => onOrderNotesChange(event.target.value)}
            />
          </Field>
        </div>
        <div className="min-w-0 rounded-[1.25rem] border border-stone-200 bg-white px-4 py-3.5" data-testid="pos-quick-notes-panel">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-stone-400">
            Accesos directos
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {quickOrderNotes.map((snippet) => {
              const isActive = orderNotes
                .split(/[\n,]+/)
                .map((line) => line.trim())
                .includes(snippet);
              return (
                <button
                  key={snippet}
                  type="button"
                  className={`rounded-full border px-3 py-3 text-[12px] font-medium transition ${isActive ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-stone-200 bg-white text-stone-600 hover:border-brand-200 hover:text-brand-700'}`}
                  onClick={() => onOrderNotesChange((current) => toggleNoteSnippet(current, snippet))}
                >
                  {snippet}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
