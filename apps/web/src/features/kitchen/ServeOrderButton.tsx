'use client';

import { useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';
import { kitchenTvQueueKey } from './kitchen-query-keys';

export interface ServeOrderButtonProps {
  orderId: string;
  expectedRevision: number;
  disabled?: boolean;
  onServed?: () => void | Promise<void>;
  className?: string;
}

const servedResultSchema = z.object({
  id: z.string(), revision: z.number().int().nonnegative(),
  status: z.enum(['SERVED', 'PAID', 'PAYMENT_PENDING']), servedAt: z.string().min(1), alreadyServed: z.boolean(),
  notification: z.object({
    status: z.enum(['DISABLED', 'APPROVAL_PENDING', 'ALREADY_REQUESTED', 'BLOCKED', 'UNKNOWN_RESULT', 'NOT_REGISTERED']),
    sent: z.literal(false),
  }).optional(),
});

const servedOutcomeSchema = z.object({
  id: z.string(), revision: z.number().int().nonnegative(),
  status: z.enum(['SERVED', 'PAID', 'PAYMENT_PENDING']),
  servedAt: z.string().datetime({ offset: true }),
  kitchenPendingSince: z.null(),
});

function canReconcileService(error: unknown) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : 0;
  return status === 0 || (typeof status === 'number' && status >= 500);
}

function serveErrorMessage(error: unknown) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : 0;
  if (status === 409) return 'La comanda cambio. Actualiza la comanda antes de marcar SERVIDA.';
  if (status === 401 || status === 403) return 'No se autorizo la accion. Actualiza la sesion y revisa tus permisos.';
  if (status === 0 || (typeof status === 'number' && status >= 500)) {
    return 'Resultado incierto: no se pudo confirmar SERVIDA. Recarga la comanda para verificar el estado; no repitas el envio a ciegas.';
  }
  return 'No se pudo confirmar SERVIDA. Actualiza la comanda y revisa su estado antes de continuar.';
}

export function ServeOrderButton({
  orderId, expectedRevision, disabled = false, onServed, className,
}: ServeOrderButtonProps) {
  const client = useQueryClient();
  const { user, loading } = useAuth();
  const canServe = !loading && Boolean(user?.permissions.includes('orders.update') &&
    user.roles.some((role) => ['admin', 'cashier', 'supervisor', 'waiter'].includes(role)));
  const errorId = useId();
  const inFlight = useRef(false);
  const lastAttempt = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<{ key: string; error: string | null } | null>(null);
  const key = `${orderId}:${expectedRevision}`;
  const invalid = !orderId.trim() || !Number.isInteger(expectedRevision) || expectedRevision < 0;
  const locked = !canServe || disabled || invalid || pending || outcome?.key === key;
  const error = outcome?.key === key ? outcome.error : null;

  const refresh = () => Promise.all([
    kitchenTvQueueKey, ['orders-active'], ['orders', orderId], ['tables'],
  ].map((queryKey) => client.invalidateQueries({ queryKey })));

  const serve = async () => {
    if (locked || inFlight.current || lastAttempt.current === key) return;
    inFlight.current = true;
    lastAttempt.current = key;
    setPending(true);
    let confirmed = false;
    try {
      const result = servedResultSchema.parse(await apiFetch<unknown>(
        `/orders/${encodeURIComponent(orderId)}/kitchen-transition`,
        { method: 'POST', body: JSON.stringify({ action: 'MARK_SERVED', expectedRevision }) },
      ));
      if (result.id !== orderId) throw new Error('Respuesta de comanda incompatible.');
      confirmed = true;
      setOutcome({ key, error: null });
      // Toast persists after the kitchen card disappears. Never imply "enviado"
      // because the independent WhatsApp approval/dispatch stage has not finished.
      if (result.notification?.status === 'APPROVAL_PENDING') {
        toast.info('Comanda servida. El aviso de WhatsApp está pendiente de aprobación; aún no se ha enviado.');
      } else if (result.notification && !['DISABLED', 'ALREADY_REQUESTED'].includes(result.notification.status)) {
        toast.warning('Comanda servida. WhatsApp no se envió; revisa los avisos desde Configuración.');
      }
      await refresh();
      await onServed?.();
    } catch (caught) {
      if (!confirmed && canReconcileService(caught)) {
        // A lost response is not a failed commit. Read the authoritative
        // state once; never replay MARK_SERVED or infer WhatsApp delivery.
        try {
          const observed = servedOutcomeSchema.parse(await apiFetch<unknown>(
            `/orders/${encodeURIComponent(orderId)}/kitchen-service-outcome`,
            { method: 'GET', cache: 'no-store' },
          ));
          if (observed.id === orderId && observed.revision === expectedRevision + 1) {
            confirmed = true;
            setOutcome({ key, error: null });
            toast.info('Comanda servida. Estado confirmado en el servidor; verifica WhatsApp por separado.');
            await refresh();
            await onServed?.();
            return;
          }
        } catch {
          // A failed read cannot authorize another mutation.
        }
      }
      setOutcome({ key, error: confirmed
        ? 'La comanda fue servida, pero la vista no se pudo actualizar. Recarga la comanda.'
        : serveErrorMessage(caught) });
      if (!confirmed) await refresh().catch(() => undefined);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <div className="min-w-0">
      <Button type="button" className={className} disabled={locked} onClick={serve}
        aria-busy={pending} aria-describedby={error ? errorId : undefined}>
        {pending ? 'Marcando SERVIDA...' : 'SERVIDA'}
      </Button>
      {error ? <p id={errorId} role="alert" className="mt-2 max-w-sm text-sm font-semibold text-danger">{error}</p> : null}
    </div>
  );
}
