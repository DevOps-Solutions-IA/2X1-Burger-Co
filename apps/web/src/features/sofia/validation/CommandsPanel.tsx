'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, ListFilter, X, XCircle } from 'lucide-react';
import { StatusBadge, QueryStateBoundary, Pager, EmptyStrip, toneFromCommandStatus } from '@/components/sofia';
import { Card } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  useSecureCommands,
  useSecureCommand,
  useSecureCommandApprove,
  useSecureCommandReject,
} from '@/features/sofia/queries';
import { secureCommandStatusSchema, secureCommandTypeSchema, type SecureCommandDetail } from '@/features/sofia/contracts';
import {
  isSecureCommandActionable,
  secureCommandStatusLabel,
  secureCommandTypeIcon,
  secureCommandTypeLabel,
  truncateReferenceId,
  TONE_AVATAR_CLASS,
} from './labels';
import { operationCodeLabel, operationErrorMessage, operationSourceLabel } from './operations';

const PAGE_SIZE = 10;

export function CommandsPanel() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [commandType, setCommandType] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const query = useSecureCommands({
    page,
    limit: PAGE_SIZE,
    status: status || undefined,
    commandType: commandType || undefined,
  });

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)]" data-testid="sofia-validation-commands-panel">
      <Card className="min-w-0 border-t-2 border-t-brand-500" data-testid="sofia-validation-commands-list-card">
        <h2 className="text-sm font-bold text-ink">Solicitudes de acción</h2>
        <p className="mb-4 mt-1 text-xs leading-5 text-stone-600" data-testid="sofia-validation-commands-help">
          Aprobar registra una autorización; no ejecuta la acción ni omite los controles de seguridad.
        </p>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex items-center gap-1.5 pb-2.5 text-stone-500">
              <ListFilter className="h-4 w-4" aria-hidden="true" />
              <span className="text-[11px] font-semibold uppercase tracking-[0.1em]">Filtros</span>
            </div>
            <div className="min-w-[11rem]">
              <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-600" htmlFor="sofia-validation-commands-filter-status">
                Estado
              </label>
              <Select
                id="sofia-validation-commands-filter-status"
                className="mt-1"
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value);
                  setPage(1);
                  setSelectedId(null);
                }}
                data-testid="sofia-validation-commands-filter-status"
              >
                <option value="">Todos</option>
                {secureCommandStatusSchema.options.map((option) => (
                  <option key={option} value={option}>
                    {secureCommandStatusLabel(option)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-[13rem]">
              <label className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-600" htmlFor="sofia-validation-commands-filter-type">
                Acción solicitada
              </label>
              <Select
                id="sofia-validation-commands-filter-type"
                className="mt-1"
                value={commandType}
                onChange={(event) => {
                  setCommandType(event.target.value);
                  setPage(1);
                  setSelectedId(null);
                }}
                data-testid="sofia-validation-commands-filter-type"
              >
                <option value="">Todos</option>
                {secureCommandTypeSchema.options.map((option) => (
                  <option key={option} value={option}>
                    {secureCommandTypeLabel(option)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        </div>

        <div className="mt-4">
          <QueryStateBoundary
            isLoading={query.isLoading}
            isError={query.isError}
            error={query.error}
            data={query.data}
            loadingLabel="Cargando solicitudes…"
            errorTitle="No se pudieron cargar las solicitudes"
            data-testid="sofia-validation-commands-list"
          >
            {(data) =>
              data.items.length === 0 ? (
                <div data-testid="sofia-validation-commands-empty">
                  <EmptyStrip
                    title="Sin solicitudes con estos filtros"
                    description="Las acciones que requieran revisión aparecerán aquí. No se crea ni ejecuta ninguna acción desde esta lista."
                  />
                </div>
              ) : (
                <>
                  <p className="mb-2.5 text-[11.5px] font-medium text-stone-500" data-testid="sofia-validation-commands-count">
                    {data.total} {data.total === 1 ? 'solicitud' : 'solicitudes'} con los filtros actuales
                  </p>
                  <ul className="space-y-2" data-testid="sofia-validation-commands-rows">
                    {data.items.map((command) => {
                      const isActive = command.id === selectedId;
                      const tone = toneFromCommandStatus(command.status);
                      const Icon = secureCommandTypeIcon(command.commandType);
                      return (
                        <li key={command.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedId(command.id)}
                            aria-current={isActive ? 'true' : undefined}
                            className={cn(
                              'flex w-full items-start gap-3 rounded-2xl border px-4 py-3.5 text-left transition-[border-color,background-color,box-shadow]',
                              isActive
                                ? 'border-brand-400 bg-brand-50 shadow-soft'
                                : 'border-stone-200 bg-white hover:border-brand-300 hover:bg-stone-50',
                            )}
                            data-testid={`sofia-validation-command-row-${command.id}`}
                          >
                            <span
                              className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border', TONE_AVATAR_CLASS[tone])}
                              aria-hidden="true"
                            >
                              <Icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-start justify-between gap-2">
                                <p className="truncate text-[13px] font-semibold text-ink">{secureCommandTypeLabel(command.commandType)}</p>
                                <StatusBadge tone={tone} label={secureCommandStatusLabel(command.status)} className="shrink-0" />
                              </div>
                              <p className="mt-0.5 truncate text-[12px] text-stone-600">
                                Origen: {operationSourceLabel(command.source)}
                              </p>
                              <p className="mt-1 text-[11px] text-stone-500">{formatDateTime(command.completedAt ?? command.claimedAt ?? command.createdAt ?? null)}</p>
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
                      itemsLabel={data.total === 1 ? 'solicitud' : 'solicitudes'}
                      onPrev={() => setPage((current) => Math.max(1, current - 1))}
                      onNext={() => setPage((current) => current + 1)}
                      data-testid="sofia-validation-commands-pager"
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
          <CommandDetail key={selectedId} id={selectedId} onClosed={() => setSelectedId(null)} />
        </div>
      ) : (
        <Card className="min-w-0 xl:sticky xl:top-4 xl:self-start" data-testid="sofia-validation-command-detail-placeholder">
          <EmptyStrip
            title="Selecciona una solicitud"
            description="Revisa su estado, autorizaciones y resultado antes de decidir."
          />
        </Card>
      )}
    </div>
  );
}

function CommandDetail({ id, onClosed }: { id: string; onClosed: () => void }) {
  const detailQuery = useSecureCommand(id);
  const approve = useSecureCommandApprove();
  const reject = useSecureCommandReject();

  const [approveReason, setApproveReason] = useState('');
  const [policyReference, setPolicyReference] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const busy = approve.isPending || reject.isPending;

  function handleApprove(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !approveReason.trim() || !policyReference.trim()) return;
    approve.mutate(
      { id, reasonCode: approveReason.trim(), policyReference: policyReference.trim() },
      {
        onSuccess: (result) => {
          if (result.status === 'APPROVED') toast.success('Autorización registrada; la acción no se ejecuta desde aquí.');
          else toast.info(`Estado registrado: ${secureCommandStatusLabel(result.status)}. Revisa el detalle.`);
          setApproveReason('');
          setPolicyReference('');
        },
        onError: (error) => toast.error(operationErrorMessage(error)),
      },
    );
  }

  function handleReject(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !rejectReason.trim()) return;
    reject.mutate(
      { id, reasonCode: rejectReason.trim() },
      {
        onSuccess: (result) => {
          if (result.status === 'REJECTED') toast.success('Solicitud rechazada');
          else toast.info(`Estado registrado: ${secureCommandStatusLabel(result.status)}. Revisa el detalle.`);
          setRejectReason('');
        },
        onError: (error) => toast.error(operationErrorMessage(error)),
      },
    );
  }

  return (
    <Card data-testid="sofia-validation-command-detail">
      <QueryStateBoundary
        isLoading={detailQuery.isLoading}
        isError={detailQuery.isError}
        error={detailQuery.error}
        data={detailQuery.data}
        loadingLabel="Cargando detalle del comando…"
        errorTitle="No se pudo cargar el comando"
      >
        {(detail: SecureCommandDetail) => {
          const { command, approvals } = detail;
          const expired = !Number.isFinite(Date.parse(command.expiresAt)) || Date.parse(command.expiresAt) <= Date.now();
          const actionable = isSecureCommandActionable(command.status) && !expired;
          const tone = toneFromCommandStatus(command.status);
          const Icon = secureCommandTypeIcon(command.commandType);
          return (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-3">
                  <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border', TONE_AVATAR_CLASS[tone])} aria-hidden="true">
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-stone-500">Solicitud de acción</p>
                    <h2 className="mt-0.5 truncate text-[15px] font-bold text-ink">{secureCommandTypeLabel(command.commandType)}</h2>
                    <div className="mt-1.5">
                      <StatusBadge tone={tone} label={secureCommandStatusLabel(command.status)} />
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClosed}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-stone-500 transition-[background-color] hover:bg-stone-100"
                  aria-label="Cerrar detalle del comando"
                  data-testid="sofia-validation-command-detail-close"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <dl className="grid grid-cols-2 gap-x-3 gap-y-3 rounded-2xl border border-stone-200 bg-stone-50 p-3.5 text-[12px]">
                <DetailField label="Origen" value={operationSourceLabel(command.source)} />
                <DetailField label="Inicio de atención" value={formatDateTime(command.claimedAt)} />
                <DetailField label="Completado" value={formatDateTime(command.completedAt)} />
                <DetailField label="Expira" value={formatDateTime(command.expiresAt)} />
              </dl>
              {command.failureCode && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{operationCodeLabel(command.failureCode)}</p>}

              {command.result && (
                <div className="rounded-2xl border border-stone-200 bg-stone-50 px-3.5 py-3" data-testid="sofia-validation-command-result">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-500">Resultado</p>
                  <p className="mt-1 text-[12.5px] font-semibold text-ink">{operationCodeLabel(command.result.resultCode)}</p>
                  {command.result.domainReferenceIds.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {command.result.domainReferenceIds.map((refId) => (
                        <Badge key={refId} tone="neutral">
                          {truncateReferenceId(refId)}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-500">Aprobaciones</p>
                {approvals.length === 0 ? (
                  <p className="mt-1.5 text-[12px] text-stone-600">Sin aprobaciones registradas todavía.</p>
                ) : (
                  <ol className="mt-2.5 space-y-3 border-l border-stone-200 pl-4">
                    {approvals.map((approval) => {
                      const approved = approval.status === 'APPROVED';
                      return (
                        <li key={approval.id} className="relative text-[12px]">
                          <span
                            className={cn(
                              'absolute -left-[1.32rem] top-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white',
                              approved ? 'bg-emerald-500' : 'bg-stone-400',
                            )}
                            aria-hidden="true"
                          />
                          <p className="font-semibold text-ink">
                            Responsable {truncateReferenceId(approval.approverActorId)} · {approval.status === 'APPROVED' ? 'Aprobada' : approval.status === 'REVOKED' ? 'Revocada' : 'Vencida'}
                          </p>
                          <p className="mt-0.5 text-stone-600">
                            Motivo: {operationCodeLabel(approval.reasonCode)}
                          </p>
                          <p className="mt-0.5 text-stone-500">Otorgada: {formatDateTime(approval.grantedAt)}</p>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>

              <details className="rounded-xl border border-stone-200 p-3 text-xs text-stone-600" data-testid="sofia-validation-command-technical">
                <summary className="cursor-pointer font-semibold">Registro técnico</summary>
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  <DetailField label="Tipo" value={command.commandType} />
                  <DetailField label="Estado" value={command.status} />
                  <DetailField label="Alcance" value={command.scope} />
                  <DetailField label="Origen" value={command.source} />
                  <DetailField label="Actor" value={`${truncateReferenceId(command.actorId)} (${command.actorType})`} />
                  <DetailField label="Objetivo" value={command.targetType} />
                  <DetailField label="Referencia" value={command.targetId ? truncateReferenceId(command.targetId) : '—'} />
                  <DetailField label="Correlación" value={command.correlationId ? truncateReferenceId(command.correlationId) : '—'} />
                  <DetailField label="Versión" value={String(command.version)} />
                  {command.failureClass && <DetailField label="Clase de falla" value={command.failureClass} />}
                  {command.failureCode && <DetailField label="Código de falla" value={command.failureCode} />}
                  {command.result && <DetailField label="Resultado" value={command.result.resultCode} />}
                  {approvals.map((approval) => <DetailField key={approval.id} label="Motivo / política de aprobación" value={`${approval.reasonCode} / ${approval.policyReference}`} />)}
                </dl>
              </details>

              {actionable ? (
                <div className="grid grid-cols-1 gap-3 border-t border-stone-200 pt-4 sm:grid-cols-2">
                  <form
                    onSubmit={handleApprove}
                    className="space-y-2 rounded-2xl border border-brand-200 bg-brand-50 p-3.5"
                    data-testid="sofia-validation-command-approve-form"
                  >
                    <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Autorizar solicitud
                    </p>
                    <Input
                      value={approveReason}
                      aria-label="Motivo de la autorización"
                      maxLength={128}
                      onChange={(event) => setApproveReason(event.target.value)}
                      placeholder="Motivo de la autorización"
                      data-testid="sofia-validation-command-approve-reason"
                    />
                    <Input
                      value={policyReference}
                      aria-label="Referencia de la política aprobada"
                      maxLength={128}
                      onChange={(event) => setPolicyReference(event.target.value)}
                      placeholder="Referencia de política vigente"
                      data-testid="sofia-validation-command-approve-policy"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      className="w-full"
                      disabled={busy || !approveReason.trim() || !policyReference.trim()}
                      data-testid="sofia-validation-command-approve-submit"
                    >
                      {approve.isPending ? 'Aprobando…' : 'Aprobar'}
                    </Button>
                  </form>

                  <form
                    onSubmit={handleReject}
                    className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-3.5"
                    data-testid="sofia-validation-command-reject-form"
                  >
                    <p className="flex items-center gap-1.5 text-[12px] font-semibold text-red-800">
                      <XCircle className="h-4 w-4" aria-hidden="true" />
                      Rechazar solicitud
                    </p>
                    <Input
                      value={rejectReason}
                      aria-label="Motivo del rechazo"
                      maxLength={200}
                      onChange={(event) => setRejectReason(event.target.value)}
                      placeholder="Motivo del rechazo"
                      data-testid="sofia-validation-command-reject-reason"
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      size="sm"
                      disabled={busy || !rejectReason.trim()}
                      className="w-full border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                      data-testid="sofia-validation-command-reject-submit"
                    >
                      {reject.isPending ? 'Rechazando…' : 'Rechazar'}
                    </Button>
                  </form>
                </div>
              ) : (
                <p className="rounded-2xl border border-stone-200 bg-stone-50 px-3.5 py-3 text-[12px] text-stone-600" data-testid="sofia-validation-command-not-actionable">
                  {expired ? 'La solicitud venció o su vigencia no pudo verificarse.' : `Estado: ${secureCommandStatusLabel(command.status)}.`} No admite aprobación ni rechazo desde aquí.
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
