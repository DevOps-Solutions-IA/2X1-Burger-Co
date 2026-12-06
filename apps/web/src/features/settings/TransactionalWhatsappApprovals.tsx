'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-provider';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { apiFetch } from '@/lib/api';
import { canReadWhatsAppChannel, whatsappChannelScope } from './whatsapp-channel-contracts';
import { approvalsSchema, approvalScopeLabel, approvalStatusLabel, canApproveTransactional, type TransactionalApproval } from './transactional-whatsapp-approvals.contracts';

export function TransactionalWhatsappApprovals() {
  const { user, loading } = useAuth();
  if (loading || !user || !canReadWhatsAppChannel(user)) return null;
  return <Approvals key={whatsappChannelScope(user)} />;
}

function Approvals() {
  const { user } = useAuth();
  const client = useQueryClient();
  const queryKey = ['settings', 'whatsapp-approvals', user ? whatsappChannelScope(user) : null];
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const attempted = useRef(new Set<string>());
  const query = useQuery({
    queryKey, enabled: canReadWhatsAppChannel(user), retry: false, gcTime: 0, refetchOnWindowFocus: true, refetchInterval: 10_000, refetchIntervalInBackground: false,
    queryFn: async ({ signal }) => approvalsSchema.parse(await apiFetch<unknown>('/settings/whatsapp/approvals', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })),
  });
  const latest = useRef({ user, data: query.data, fetching: query.isFetching, error: query.isError, confirmed });
  latest.current = { user, data: query.data, fetching: query.isFetching, error: query.isError, confirmed };
  const approve = useMutation({
    retry: false,
    mutationFn: async (row: TransactionalApproval) => {
      const key = JSON.stringify([row.id, row.version]);
      const current = latest.current;
      const fresh = current.data?.find(item => item.id === row.id && item.version === row.version);
      if (!fresh || current.fetching || current.error || current.confirmed !== key || attempted.current.has(key) ||
        !canApproveTransactional(current.user, fresh, Date.now())) throw new Error('Approval unavailable');
      attempted.current.add(key);
      // This updates an existing approval only. Execution and owner grant are separate gates.
      await apiFetch<unknown>(`/settings/whatsapp/approvals/${encodeURIComponent(row.id)}/approve`, {
        method: 'PATCH', body: JSON.stringify({ expectedVersion: row.version, confirmed: true }), signal: AbortSignal.timeout(10_000),
      }, { skipAuthRefresh: true });
    },
    onSuccess: async () => {
      setConfirmed(null);
      setNotice('Aprobación registrada. El envío se confirmará por separado.');
      await client.invalidateQueries({ queryKey });
    },
    onError: () => {
      setConfirmed(null);
      setNotice('No se pudo confirmar la aprobación: posible conflicto de versión o resultado incierto. Actualiza y revisa; no repitas la solicitud. No hay evidencia de envío.');
    },
  });
  return <Card className="space-y-4" data-testid="transactional-whatsapp-approvals">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 pb-4">
      <h2 className="text-lg font-extrabold text-ink">Mensajes pendientes</h2>
      <Badge tone={query.isError ? "warning" : "neutral"}>{query.isError ? "No disponible" : query.data ? `${query.data.length} solicitudes` : "Consultando…"}</Badge>
    </header>
    <p className="text-sm leading-6 text-stone-600">{query.data?.some(row => row.status === 'APPROVAL_REQUIRED' || row.status === 'APPROVAL_PENDING') ? 'Revisa y aprueba los mensajes pendientes. La aprobación no confirma la entrega.' : query.data?.some(row => row.status === 'APPROVED') ? 'Las solicitudes aprobadas esperan confirmación de envío.' : 'Las nuevas solicitudes aparecerán aquí.'}</p>
    <Button type="button" variant="secondary" disabled={query.isFetching || approve.isPending}
      onClick={() => { setConfirmed(null); void query.refetch(); }}>Actualizar aprobaciones</Button>
    {query.isPending || query.isFetching ? <p role="status" className="text-sm text-stone-600">Consultando aprobaciones…</p> : null}
    {query.isError ? <p role="alert" className="text-sm text-red-800">No se pudieron verificar las aprobaciones. No se habilitó ninguna acción.</p> : null}
    {notice ? <p role="status" className="text-sm text-stone-600">{notice}</p> : null}
    {!query.isError && !query.isFetching && query.data?.length === 0 ? <p className="text-sm text-stone-600">No hay mensajes pendientes.</p> : null}
    {!query.isError && query.data?.map(row => {
      const key = JSON.stringify([row.id, row.version]);
      const eligible = !query.isFetching && !approve.isPending && !attempted.current.has(key) && canApproveTransactional(user, row, Date.now());
      return <section key={row.id} className="space-y-3 rounded-xl border border-stone-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-ink">{approvalScopeLabel(row.scope)}</h3>
          <Badge tone="neutral">{approvalStatusLabel(row.status)}</Badge>
        </div>
        <p className="text-xs text-stone-600">Versión {row.version} · Creada: {new Date(row.createdAt).toLocaleString('es-CO')} · Vence: {row.expiresAt ? new Date(row.expiresAt).toLocaleString('es-CO') : 'Sin vigencia verificable'}</p>
        <label className="flex min-h-11 items-center gap-3 text-sm text-stone-600">
          <input type="checkbox" className="h-5 w-5 accent-brand-500" disabled={!eligible} checked={confirmed === key}
            onChange={event => setConfirmed(event.target.checked ? key : null)} />
          Confirmo aprobar esta versión, sin ejecutar el envío.
        </label>
        <Button type="button" variant="secondary" disabled={!eligible || confirmed !== key}
          onClick={() => { if (eligible && confirmed === key) { setNotice(null); approve.mutate(row); } }}>
          {approve.isPending && approve.variables?.id === row.id ? 'Registrando aprobación…' : 'Aprobar solicitud'}
        </Button>
      </section>;
    })}
  </Card>;
}
