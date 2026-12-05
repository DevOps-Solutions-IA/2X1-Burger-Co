'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, RefreshCw, Send, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';
import type { OrderType } from './pos.types';
import {
  canReadCustomerNotification, canRequestCustomerNotification, canSubmitCustomerNotificationPreview,
  createCustomerNotificationRequestGate, customerNotificationBlockerLabel, customerNotificationBodyParts, customerNotificationKey,
  parseCustomerNotificationReadiness, parseCustomerNotificationResult,
  type CustomerNotificationScope,
} from './customer-notification.contracts';

const requestGate = createCustomerNotificationRequestGate();
let previewSequence = 0;
const PREVIEW_FRESH_MS = 60_000;
const statusLabels = {
  BLOCKED: 'Envío bloqueado', READY: 'Disponible para solicitar', ALREADY_REQUESTED: 'Solicitud ya registrada',
  UNKNOWN_RESULT: 'Resultado sin confirmar', APPROVAL_PENDING: 'Solicitud pendiente de aprobación',
};

export function PosCustomerNotificationButton({ orderId, revision, type, disabled = false }: {
  orderId: string; revision: number; type: OrderType; disabled?: boolean;
}) {
  const { user, loading } = useAuth();
  const queryClient = useQueryClient();
  const scope: CustomerNotificationScope = { orderId, revision, type };
  const queryKey = customerNotificationKey(user, scope);
  const key = JSON.stringify(queryKey);
  const allowed = !loading && canReadCustomerNotification(user, scope);
  const dialogId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [session, setSession] = useState<{ key: string; token: number; queryKey: typeof queryKey } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [, setAttemptVersion] = useState(0);
  const active = allowed && !disabled && session?.key === key;
  const query = useQuery({
    queryKey,
    enabled: Boolean(active),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      if (!session || !active) throw new Error('Preview is closed');
      const raw = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/customer-notification-readiness`, { signal });
      return { key, token: session.token, fetchedAt: Date.now(), data: parseCustomerNotificationReadiness(raw, scope) };
    },
  });
  const preview = active && !query.isError && !query.isFetching && query.data?.key === key && query.data.token === session?.token
    ? query.data : null;
  const attempt = requestGate.get(key);
  const fresh = Boolean(preview && Date.now() >= preview.fetchedAt && Date.now() - preview.fetchedAt <= PREVIEW_FRESH_MS);
  const canSubmit = Boolean(active && canRequestCustomerNotification(user, scope) && fresh && preview &&
    canSubmitCustomerNotificationPreview(preview.data) && !attempt);
  const latestRef = useRef({ key, active, canSubmit, confirmed, preview, scope });
  latestRef.current = { key, active, canSubmit, confirmed, preview, scope };

  const request = useMutation({
    retry: false,
    mutationFn: async (command: { key: string; token: number; scope: CustomerNotificationScope; eventType: 'READY_FOR_PICKUP' | 'IN_TRANSIT' }) => {
      const latest = latestRef.current;
      if (latest.key !== command.key || !latest.active || !latest.confirmed || !dialogRef.current?.open ||
        latest.scope.orderId !== command.scope.orderId || latest.scope.revision !== command.scope.revision || latest.scope.type !== command.scope.type ||
        latest.preview?.token !== command.token || latest.preview.data.eventType !== command.eventType ||
        !canSubmitCustomerNotificationPreview(latest.preview.data) || Date.now() - latest.preview.fetchedAt > PREVIEW_FRESH_MS) {
        throw new Error('Preview changed before request');
      }
      const raw = await apiFetch<unknown>(`/orders/${encodeURIComponent(command.scope.orderId)}/customer-notifications`, {
        method: 'POST',
        body: JSON.stringify({ eventType: command.eventType, expectedRevision: command.scope.revision, confirmed: true }),
      }, { skipAuthRefresh: true });
      return parseCustomerNotificationResult(raw, command.scope);
    },
    onSuccess: (result, command) => {
      requestGate.settle(command.key, result);
      if (latestRef.current.key === command.key) setAttemptVersion(value => value + 1);
    },
    onError: (_error, command) => {
      // An unacknowledged POST may have reached the server; keep its reservation locked.
      if (latestRef.current.key === command.key) setAttemptVersion(value => value + 1);
    },
  });

  function closePreview() {
    setSession(null);
    setConfirmed(false);
    if (dialogRef.current?.open) dialogRef.current.close();
    if (session) {
      void queryClient.cancelQueries({ queryKey: session.queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: session.queryKey, exact: true, refetchType: 'none' });
    }
    triggerRef.current?.focus();
  }

  useEffect(() => {
    if (!session) return;
    if (!allowed || disabled || session.key !== key) {
      setSession(null);
      setConfirmed(false);
      if (dialogRef.current?.open) dialogRef.current.close();
      void queryClient.cancelQueries({ queryKey: session.queryKey, exact: true });
      void queryClient.invalidateQueries({ queryKey: session.queryKey, exact: true, refetchType: 'none' });
      triggerRef.current?.focus();
      return;
    }
    if (dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
    return () => { void queryClient.cancelQueries({ queryKey: session.queryKey, exact: true }); };
  }, [allowed, disabled, key, queryClient, session]);

  if (!allowed) return null;
  const status = attempt?.status ?? preview?.data.status;
  const blockers = attempt?.blockers.length ? attempt.blockers : preview?.data.blockers ?? [];

  return <>
    <Button type="button" variant="secondary" size="sm" className="min-h-11 min-w-0 px-3"
      disabled={disabled} data-testid="pos-customer-notification-open" aria-haspopup="dialog" aria-controls={dialogId}
      onClick={event => {
        triggerRef.current = event.currentTarget;
        setConfirmed(false);
        setSession({ key, token: ++previewSequence, queryKey });
      }}>
      <MessageSquare aria-hidden="true" className="h-4 w-4" />{type === 'TAKEAWAY' ? 'Avisar: listo' : 'Avisar: en camino'}
    </Button>
    <dialog ref={dialogRef} id={dialogId} aria-labelledby={dialogId + '-title'} aria-describedby={dialogId + '-description'}
      className="m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-[1.45rem] border border-stone-200 bg-white p-5 text-ink shadow-soft backdrop:bg-black/50"
      onCancel={event => { event.preventDefault(); closePreview(); }} onClose={() => { if (session) closePreview(); }}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={dialogId + '-title'} className="text-lg font-semibold">Aviso al cliente</h2>
          <p id={dialogId + '-description'} className="mt-1 text-sm leading-6 text-stone-500">Vista previa del aviso · No enviado. Solicitar deja el aviso pendiente de aprobación; no activa funciones automáticas.</p>
        </div>
        <Button type="button" variant="ghost" className="h-11 min-w-11 px-2" autoFocus aria-label="Cerrar aviso al cliente" onClick={closePreview}>
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
      <form className="mt-5 space-y-4" onSubmit={async event => {
        event.preventDefault();
        const latest = latestRef.current;
        if (latest.key !== key || !latest.canSubmit || !latest.confirmed || !latest.preview || !dialogRef.current?.open || request.isPending || !requestGate.reserve(latest.key)) return;
        setAttemptVersion(value => value + 1);
        try {
          await request.mutateAsync({ key: latest.key, token: latest.preview.token, scope: latest.scope,
            eventType: latest.preview.data.eventType });
        } catch { /* The attempt remains uncertain; no automatic or blind retry. */ }
      }}>
        {active && (query.isLoading || query.isFetching) ? <p role="status" className="text-sm text-stone-600">Consultando vista previa vigente…</p> : null}
        {active && query.isError ? <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          No pudimos validar el aviso de este pedido. Actualiza la vista previa antes de continuar.
        </div> : null}
        {active && status ? <div role="status" className="rounded-2xl border border-brand-200 bg-brand-50 p-4">
          <p className="text-sm font-bold text-ink">{statusLabels[status]}</p>
          <p className="mt-1 text-xs leading-5 text-stone-600">{status === 'UNKNOWN_RESULT'
            ? 'No vuelvas a solicitar. El resultado está sin confirmar y requiere revisión del responsable.'
            : status === 'APPROVAL_PENDING' ? 'La solicitud requiere aprobación. No se ha enviado ningún mensaje.'
              : status === 'BLOCKED' ? 'No se ha enviado ningún mensaje. Solo puedes registrar una solicitud suprimida.'
                : 'No se ha enviado ningún mensaje desde esta acción.'}</p>
        </div> : null}
        {preview ? <>
          <dl className="text-sm"><dt className="text-xs font-semibold text-stone-500">Destinatario protegido</dt>
            <dd className="mt-1 font-semibold text-ink">{preview.data.recipientMasked ?? 'Sin destinatario disponible'}</dd></dl>
          {preview.data.body.trim() ? <section aria-label="Vista previa del mensaje" className="rounded-2xl border border-stone-200 bg-stone-50 p-4">
            <div className="whitespace-pre-wrap break-words text-sm leading-6 text-ink [overflow-wrap:anywhere]">
              {customerNotificationBodyParts(preview.data.body).map((part, index) => part.bold
                ? <strong key={index}>{part.text}</strong> : <span key={index}>{part.text}</span>)}
            </div>
          </section> : null}
        </> : null}
        {active && blockers.length ? <section aria-label="Bloqueos del aviso">
          <h3 className="text-xs font-semibold text-stone-500">Bloqueos informados por el servidor</h3>
          <ul className="mt-2 list-inside list-disc space-y-1 break-words text-xs leading-5 text-stone-600">
            {blockers.map((blocker, index) => <li key={index}>{customerNotificationBlockerLabel(blocker)}</li>)}
          </ul>
        </section> : null}
        {preview && !fresh ? <p role="alert" className="text-sm text-amber-800">La vista previa venció. Actualízala antes de solicitar.</p> : null}
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-stone-200 p-3 text-sm leading-6 text-stone-600">
          <input type="checkbox" className="mt-1 h-4 w-4 accent-brand-500" checked={confirmed} disabled={!canSubmit || request.isPending}
            onChange={event => setConfirmed(event.target.checked)} />
          {preview?.data.status === 'BLOCKED'
            ? 'Confirmo registrar una solicitud suprimida, sin envío.'
            : 'Confirmo solicitar este aviso para aprobación. No enviado.'}
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-w-0 flex-1" disabled={!canSubmit || !confirmed || request.isPending}>
            <Send aria-hidden="true" className="h-4 w-4" />{request.isPending ? 'Registrando…' : 'Solicitar aviso'}
          </Button>
          <Button type="button" variant="secondary" className="min-w-0 px-3" disabled={!active || query.isFetching || request.isPending}
            onClick={() => { setConfirmed(false); void query.refetch(); }}>
            <RefreshCw aria-hidden="true" className="h-4 w-4" />Actualizar estado
          </Button>
          <Button type="button" variant="ghost" className="min-w-0 px-3" onClick={closePreview}>Cerrar</Button>
        </div>
      </form>
    </dialog>
  </>;
}
