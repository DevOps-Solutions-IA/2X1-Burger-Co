'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { ArrowRight, ListFilter, X } from 'lucide-react';
import { StatusBadge, QueryStateBoundary, Pager, EmptyStrip } from '@/components/sofia';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  useSofiaCustomerServiceCases,
  useSofiaCustomerServiceCase,
  useSofiaCustomerServiceTransition,
} from '@/features/sofia/queries';
import type { SofiaCustomerServiceCaseDetail, SofiaCustomerServiceCaseSummary } from '@/features/sofia/contracts';
import {
  CASE_ICON,
  CASE_CATEGORY_LABEL,
  caseStatusLabel,
  formatCaseCategory,
  nextCaseStatus,
  toneFromCaseStatus,
  truncateReferenceId,
  TONE_AVATAR_CLASS,
} from './labels';
import { caseEventLabel, isCaseAuditCode, operationCodeLabel, operationErrorMessage, operationSourceLabel } from './operations';

const PAGE_SIZE = 10;
const CASE_STATUS_OPTIONS = ['OPEN', 'HUMAN_REQUIRED', 'HUMAN_TAKEN', 'RESOLVED', 'CLOSED'] as const;

function ReferenceChips({
  item,
  'data-testid': testId,
}: {
  item: Pick<SofiaCustomerServiceCaseSummary, 'orderCheckoutId' | 'orderTicketId' | 'paymentIntentId' | 'deliveryIssueId'>;
  'data-testid'?: string;
}) {
  const refs: Array<{ label: string; id: string }> = [];
  if (item.orderCheckoutId) refs.push({ label: 'Cobro', id: item.orderCheckoutId });
  if (item.orderTicketId) refs.push({ label: 'Pedido', id: item.orderTicketId });
  if (item.paymentIntentId) refs.push({ label: 'Pago', id: item.paymentIntentId });
  if (item.deliveryIssueId) refs.push({ label: 'Domicilio', id: item.deliveryIssueId });

  if (refs.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testId}>
      {refs.map((ref) => (
        <Badge key={`${ref.label}-${ref.id}`} tone="neutral">
          {ref.label}: {truncateReferenceId(ref.id)}
        </Badge>
      ))}
    </div>
  );
}

export function CasesPanel() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const query = useSofiaCustomerServiceCases({
    page,
    limit: PAGE_SIZE,
    status: status || undefined,
    category: category.trim() || undefined,
  });

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)]" data-testid="sofia-validation-cases-panel">
      <Card className="min-w-0 border-t-2 border-t-brand-500" data-testid="sofia-validation-cases-list-card">
        <h2 className="text-sm font-bold text-ink">Atención al cliente</h2>
        <p className="mb-4 mt-1 text-xs leading-5 text-stone-600">Gestiona la atención del caso. Sus cambios de estado no modifican pedidos, pagos ni inventario.</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-1.5 pb-2.5 text-stone-500">
            <ListFilter className="h-4 w-4" aria-hidden="true" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.1em]">Filtros</span>
          </div>
          <div className="min-w-[11rem]">
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-600" htmlFor="sofia-validation-cases-filter-status">
              Estado
            </label>
            <Select
              id="sofia-validation-cases-filter-status"
              className="mt-1"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
                setSelectedId(null);
              }}
              data-testid="sofia-validation-cases-filter-status"
            >
              <option value="">Todos</option>
              {CASE_STATUS_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {caseStatusLabel(option)}
                </option>
              ))}
            </Select>
          </div>
          <div className="min-w-[11rem]">
            <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-600" htmlFor="sofia-validation-cases-filter-category">
              Categoría
            </label>
            <Select
              id="sofia-validation-cases-filter-category"
              className="mt-1"
              value={category}
              onChange={(event) => {
                setCategory(event.target.value);
                setPage(1);
                setSelectedId(null);
              }}
              data-testid="sofia-validation-cases-filter-category"
            >
              <option value="">Todas</option>
              {Object.entries(CASE_CATEGORY_LABEL).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </Select>
          </div>
        </div>

        <div className="mt-4">
          <QueryStateBoundary
            isLoading={query.isLoading}
            isError={query.isError}
            error={query.error}
            data={query.data}
            loadingLabel="Cargando casos de servicio al cliente…"
            errorTitle="No se pudieron cargar los casos"
            data-testid="sofia-validation-cases-list"
          >
            {(data) =>
              data.items.length === 0 ? (
                <div data-testid="sofia-validation-cases-empty">
                  <EmptyStrip
                    title="No hay casos con estos filtros"
                    description="Cuando SOFIA escale una conversación a un humano, el caso aparecerá aquí para su gestión y trazabilidad."
                  />
                </div>
              ) : (
                <>
                  <p className="mb-2.5 text-[11.5px] font-medium text-stone-500" data-testid="sofia-validation-cases-count">
                    {data.total} {data.total === 1 ? 'caso' : 'casos'} con los filtros actuales
                  </p>
                  <ul className="space-y-2" data-testid="sofia-validation-cases-rows">
                    {data.items.map((item) => {
                      const isActive = item.id === selectedId;
                      const tone = toneFromCaseStatus(item.status);
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedId(item.id)}
                            aria-current={isActive ? 'true' : undefined}
                            className={cn(
                              'flex w-full items-start gap-3 rounded-2xl border px-4 py-3.5 text-left transition-[border-color,background-color,box-shadow]',
                              isActive
                                ? 'border-brand-400 bg-brand-50 shadow-soft'
                                : 'border-stone-200 bg-white hover:border-brand-300 hover:bg-stone-50',
                            )}
                            data-testid={`sofia-validation-case-row-${item.id}`}
                          >
                            <span
                              className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border', TONE_AVATAR_CLASS[tone])}
                              aria-hidden="true"
                            >
                              <CASE_ICON className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <p className="truncate text-[13px] font-semibold text-ink">{formatCaseCategory(item.category)}</p>
                                <StatusBadge tone={tone} label={caseStatusLabel(item.status)} className="shrink-0" />
                              </div>
                              <p className="truncate text-[12px] text-stone-600">
                                {item.customer?.displayName ?? 'Sin cliente identificado'} · {operationSourceLabel(item.source)}
                              </p>
                              {item.sanitizedSummary && <p className="truncate text-[12px] text-stone-600" title={item.sanitizedSummary}>{item.sanitizedSummary}</p>}
                              <ReferenceChips item={item} />
                              <p className="text-[11px] text-stone-500">{formatDateTime(item.updatedAt)}</p>
                            </div>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="mt-3">
                    <Pager
                      page={data.page}
                      limit={data.limit}
                      total={data.total}
                      itemsLabel={data.total === 1 ? 'caso' : 'casos'}
                      onPrev={() => setPage((current) => Math.max(1, current - 1))}
                      onNext={() => setPage((current) => current + 1)}
                      data-testid="sofia-validation-cases-pager"
                    />
                  </div>
                </>
              )
            }
          </QueryStateBoundary>
        </div>
      </Card>

      {selectedId ? (
        <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <CaseDetail key={selectedId} caseId={selectedId} onClosed={() => setSelectedId(null)} />
        </div>
      ) : (
        <Card className="min-w-0 xl:sticky xl:top-4 xl:self-start" data-testid="sofia-validation-case-detail-placeholder">
          <EmptyStrip
            title="Ningún caso seleccionado"
            description="Consulta su historial y registra el siguiente paso de atención."
          />
        </Card>
      )}
    </div>
  );
}

function CaseDetail({ caseId, onClosed }: { caseId: string; onClosed: () => void }) {
  const detailQuery = useSofiaCustomerServiceCase(caseId);
  const transition = useSofiaCustomerServiceTransition();

  const [reasonCode, setReasonCode] = useState('');
  const [resolutionCode, setResolutionCode] = useState('');

  function handleTransition(caseData: SofiaCustomerServiceCaseDetail, target: string) {
    if (transition.isPending || !isCaseAuditCode(reasonCode.trim())) return;
    if (target !== nextCaseStatus(caseData.status)) return;
    if (target === 'RESOLVED' && !isCaseAuditCode(resolutionCode.trim())) return;

    transition.mutate(
      {
        caseId: caseData.id,
        expectedVersion: caseData.version,
        fromStatus: caseData.status,
        toStatus: target,
        idempotencyKey: crypto.randomUUID(),
        reasonCode: reasonCode.trim(),
        resolutionCode: target === 'RESOLVED' ? resolutionCode.trim() : undefined,
      },
      {
        onSuccess: (result) => {
          if (result.state === 'DETERMINISTIC_REPLAY') toast.info(`Cambio ya registrado: ${caseStatusLabel(result.serviceCase.status)}.`);
          else toast.success(`Estado registrado: ${caseStatusLabel(result.serviceCase.status)}.`);
          setReasonCode('');
          setResolutionCode('');
        },
        onError: (error) => toast.error(operationErrorMessage(error)),
      },
    );
  }

  return (
    <Card data-testid="sofia-validation-case-detail">
      <QueryStateBoundary
        isLoading={detailQuery.isLoading}
        isError={detailQuery.isError}
        error={detailQuery.error}
        data={detailQuery.data}
        loadingLabel="Cargando detalle del caso…"
        errorTitle="No se pudo cargar el caso"
      >
        {(caseData) => {
          const next = nextCaseStatus(caseData.status);
          const tone = toneFromCaseStatus(caseData.status);
          return (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-3">
                  <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border', TONE_AVATAR_CLASS[tone])} aria-hidden="true">
                    <CASE_ICON className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-500">Caso de servicio al cliente</p>
                    <h2 className="mt-0.5 truncate text-[15px] font-bold text-ink">{formatCaseCategory(caseData.category)}</h2>
                    <div className="mt-1.5">
                      <StatusBadge tone={tone} label={caseStatusLabel(caseData.status)} />
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClosed}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-stone-500 transition-[background-color] hover:bg-stone-100"
                  aria-label="Cerrar detalle del caso"
                  data-testid="sofia-validation-case-detail-close"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {caseData.sanitizedSummary && (
                <p className="rounded-2xl border border-stone-200 bg-stone-50 px-3.5 py-3 text-[12.5px] leading-5.5 text-ink">
                  {caseData.sanitizedSummary}
                </p>
              )}

              <dl className="grid grid-cols-2 gap-x-3 gap-y-3 rounded-2xl border border-stone-200 bg-stone-50 p-3.5 text-[12px]">
                <DetailField label="Cliente" value={caseData.customer?.displayName ?? 'Sin identificar'} />
                <DetailField label="Origen" value={operationSourceLabel(caseData.source)} />
                <DetailField label="Asignado a" value={caseData.assignedActor?.fullName ?? 'Sin asignar'} />
                {caseData.resolutionCode && <DetailField label="Resolución registrada" value={operationCodeLabel(caseData.resolutionCode)} />}
                <DetailField label="Actualizado" value={formatDateTime(caseData.updatedAt)} />
              </dl>

              <ReferenceChips item={caseData} data-testid="sofia-validation-case-detail-references" />

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-500">Línea de tiempo</p>
                {caseData.events.length === 0 ? (
                  <p className="mt-1.5 text-[12px] text-stone-600">Sin eventos registrados todavía.</p>
                ) : (
                  <ol className="mt-2.5 space-y-3 border-l border-stone-200 pl-4" data-testid="sofia-validation-case-timeline">
                    {caseData.events.map((event) => (
                      <li key={event.id} className="relative text-[12px]">
                        <span className="absolute -left-[1.32rem] top-0.5 h-4 w-4 rounded-full border-2 border-white bg-brand-500" aria-hidden="true" />
                        <p className="font-semibold text-ink">
                          {caseEventLabel(event.action)}
                          {event.fromStatus ? ` · ${caseStatusLabel(event.fromStatus)} → ${caseStatusLabel(event.toStatus)}` : ` · ${caseStatusLabel(event.toStatus)}`}
                        </p>
                        {event.reasonCode && <p className="mt-0.5 text-stone-600">Motivo: {operationCodeLabel(event.reasonCode)}</p>}
                        <p className="mt-0.5 text-stone-500">{formatDateTime(event.createdAt)}</p>
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              <details className="rounded-xl border border-stone-200 p-3 text-xs text-stone-600" data-testid="sofia-validation-case-technical">
                <summary className="cursor-pointer font-semibold">Registro técnico</summary>
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  <DetailField label="Categoría" value={caseData.category} />
                  <DetailField label="Origen" value={caseData.source} />
                  <DetailField label="Estado" value={caseData.status} />
                  <DetailField label="Versión" value={String(caseData.version)} />
                  {caseData.resolutionCode && <DetailField label="Resolución" value={caseData.resolutionCode} />}
                  {caseData.events.map((event) => <DetailField key={event.id} label={caseEventLabel(event.action)} value={`${event.action} / ${event.reasonCode ?? '—'}`} />)}
                </dl>
              </details>

              {next ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleTransition(caseData, next);
                  }}
                  className="space-y-2 rounded-2xl border border-brand-200 bg-brand-50 p-3.5"
                  data-testid="sofia-validation-case-transition-form"
                >
                  <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    Mover a «{caseStatusLabel(next)}»
                  </p>
                  <Input
                    value={reasonCode}
                    aria-label="Código del motivo de atención"
                    maxLength={200}
                    onChange={(event) => setReasonCode(event.target.value)}
                    placeholder="Motivo: ej. REVISION_OPERADOR"
                    data-testid="sofia-validation-case-transition-reason"
                  />
                  <p className="text-xs leading-5 text-stone-600">Usa el código de atención acordado, sin espacios ni datos personales. Resolver el caso no registra devoluciones ni pagos.</p>
                  {next === 'RESOLVED' && (
                    <Input
                      value={resolutionCode}
                      aria-label="Código de la resolución registrada"
                      maxLength={200}
                      onChange={(event) => setResolutionCode(event.target.value)}
                      placeholder="Código de resolución verificada"
                      data-testid="sofia-validation-case-transition-resolution"
                    />
                  )}
                  <Button
                    type="submit"
                    size="sm"
                    className="w-full"
                    disabled={transition.isPending || !isCaseAuditCode(reasonCode.trim()) || (next === 'RESOLVED' && !isCaseAuditCode(resolutionCode.trim()))}
                    data-testid="sofia-validation-case-transition-submit"
                  >
                    {transition.isPending ? 'Moviendo…' : `Mover a ${caseStatusLabel(next)}`}
                  </Button>
                </form>
              ) : (
                <p className="rounded-2xl border border-stone-200 bg-stone-50 px-3.5 py-3 text-[12px] text-stone-600" data-testid="sofia-validation-case-not-actionable">
                  {caseData.status === 'CLOSED' ? 'Este caso está cerrado y no admite más cambios.' : 'No se reconoce un siguiente paso permitido para este caso.'}
                </p>
              )}
            </div>
          );
        }}
      </QueryStateBoundary>
    </Card>
  );
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-stone-500">{label}</dt>
      <dd className="mt-0.5 break-words font-semibold text-ink">{value}</dd>
    </div>
  );
}
