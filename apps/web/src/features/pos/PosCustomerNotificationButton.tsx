'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, Send, X } from 'lucide-react';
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
  BLOCKED: 'Aviso no disponible', READY: 'Listo para solicitar', ALREADY_REQUESTED: 'Aviso ya solicitado',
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
    refetchInterval: active ? 15_000 : false,
    queryFn: async ({ signal }) => {
      if (!session || !active) throw new Error('Preview is closed');
      const raw = await apiFetch<unknown>(`/orders/${encodeURIComponent(orderId)}/customer-notification-readiness`, { signal });
      return { key, token: session.token, fetchedAt: Date.now(), data: parseCustomerNotificationReadiness(raw, scope) };
    },
  });
  const preview = active && !query.isError && query.data?.key === key && query.data.token === session?.token
    ? query.data : null;
  const attempt = requestGate.get(key);
  const fresh = Boolean(preview && Date.now() >= preview.fetchedAt && Date.now() - preview.fetchedAt <= PREVIEW_FRESH_MS);
  const canSubmit = Boolean(active && canRequestCustomerNotification(user, scope) && fresh && preview &&
    preview.data.status === 'READY' && canSubmitCustomerNotificationPreview(preview.data) && !query.isFetching && !attempt);
  const latestRef = useRef({ key, active, canSubmit, preview, scope });
  latestRef.current = { key, active, canSubmit, preview, scope };

  const request = useMutation({
    retry: false,
    mutationFn: async (command: { key: string; token: number; scope: CustomerNotificationScope; eventType: 'READY_FOR_PICKUP' | 'IN_TRANSIT' }) => {
      const latest = latestRef.current;
      if (latest.key !== command.key || !latest.active || !dialogRef.current?.open ||
        latest.scope.orderId !== command.scope.orderId || latest.scope.revision !== command.scope.revision || latest.scope.type !== command.scope.type ||
        latest.preview?.token !== command.token || latest.preview.data.eventType !== command.eventType ||
        latest.preview.data.status !== 'READY' || !canSubmitCustomerNotificationPreview(latest.preview.data) || Date.now() - latest.preview.fetchedAt > PREVIEW_FRESH_MS) {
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
          <p id={dialogId + '-description'} className="mt-1 text-sm leading-6 text-stone-500">Revisa el mensaje antes de solicitar el aviso.</p>
        </div>
        <Button type="button" variant="ghost" className="h-11 min-w-11 px-2" autoFocus aria-label="Cerrar aviso al cliente" onClick={closePreview}>
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>
      <form className="mt-5 space-y-4" onSubmit={async event => {
        event.preventDefault();
        const latest = latestRef.current;
        if (latest.key !== key || !latest.canSubmit || !latest.preview || !dialogRef.current?.open || request.isPending || !requestGate.reserve(latest.key)) return;
        setAttemptVersion(value => value + 1);
        try {
          await request.mutateAsync({ key: latest.key, token: latest.preview.token, scope: latest.scope,
            eventType: latest.preview.data.eventType });
        } catch { /* The attempt remains uncertain; no automatic or blind retry. */ }
      }}>
        {active && !preview && (query.isLoading || query.isFetching) ? <p role="status" className="text-sm text-stone-600">Preparando aviso…</p> : null}
        {active && query.isError ? <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">No se pudo consultar el aviso. Se actualizará automáticamente.</p> : null}
        {preview ? <>
          <dl className="text-sm"><dt className="text-xs font-semibold text-stone-500">WhatsApp</dt>
            <dd className="mt-1 font-semibold text-ink">{preview.data.recipientMasked ?? 'Sin destinatario disponible'}</dd></dl>
          {preview.data.body.trim() ? <section aria-label="Vista previa del mensaje" className="rounded-2xl border border-stone-200 bg-stone-50 p-4">
            <div className="whitespace-pre-wrap break-words text-sm leading-6 text-ink [overflow-wrap:anywhere]">
              {customerNotificationBodyParts(preview.data.body).map((part, index) => part.bold
                ? <strong key={index}>{part.text}</strong> : <span key={index}>{part.text}</span>)}
            </div>
          </section> : null}
        </> : null}
        {active && status && status !== 'READY' ? <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">{request.isPending ? 'Registrando aviso…' : statusLabels[status]}</p>
          {!request.isPending ? <p className="mt-1 text-xs leading-5">{status === 'UNKNOWN_RESULT' ? 'Resultado sin confirmar. No vuelvas a solicitar.' : status === 'APPROVAL_PENDING' || status === 'ALREADY_REQUESTED' ? 'Solicitud registrada. Mensaje aún no confirmado como enviado.' : blockers.length ? customerNotificationBlockerLabel(blockers[0]!) : 'No se ha enviado el mensaje.'}</p> : null}
          {status === 'BLOCKED' && blockers.length > 1 ? <details className="mt-2 text-xs"><summary className="cursor-pointer">Ver detalle</summary><ul className="mt-1 list-inside list-disc space-y-1">{blockers.slice(1).map((blocker, index) => <li key={index}>{customerNotificationBlockerLabel(blocker)}</li>)}</ul></details> : null}
        </div> : null}
        {preview && !fresh ? <p role="status" className="text-sm text-stone-600">La vista previa venció. Se actualizará automáticamente.</p> : null}
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className="min-h-11 min-w-0" onClick={closePreview}>{attempt || status === 'ALREADY_REQUESTED' ? 'Cerrar' : 'Cancelar'}</Button>
          <Button type="submit" className="min-h-11 min-w-0" disabled={!canSubmit || request.isPending}>
            <Send aria-hidden="true" className="h-4 w-4 shrink-0" />{request.isPending ? 'Registrando…' : 'Solicitar aviso'}
          </Button>
        </div>
      </form>
    </dialog>
  </>;
}
