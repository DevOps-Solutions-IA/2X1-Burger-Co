'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetchSchema } from '@/lib/api';
import { isSilentMissingPhoneNotice, noticeReasonLabel, noticeRowSchema, noticeServices, noticeStatusLabels } from '@/features/settings/automatic-whatsapp-notices';

export function PosAutomaticNotice({ orderId, disabled }: { orderId: string; disabled: boolean }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const key = ['automatic-whatsapp-order', orderId, user?.sub, user?.roles, user?.permissions];
  const endpoint = `/orders/${encodeURIComponent(orderId)}/automatic-notice`;
  const allowed = user?.roles.some(role => ['admin', 'cashier', 'supervisor'].includes(role));
  const query = useQuery({ queryKey: key,
    enabled: Boolean(allowed && user?.permissions.includes('orders.read')),
    queryFn: ({ signal }) => apiFetchSchema(endpoint, z.array(noticeRowSchema), { signal }), refetchInterval: 5000, gcTime: 0 });
  const reminder = useMutation({
    mutationFn: () => apiFetchSchema(`${endpoint}/reminder`, noticeRowSchema, {
      method: 'POST', body: JSON.stringify({}),
    }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const records = query.isError || !allowed ? [] : (query.data ?? []).filter(row => !isSilentMissingPhoneNotice(row));
  const original = records.find(row => row.event === 'TAKEAWAY_SERVED' || row.event === 'DELIVERY_KITCHEN_EXIT');
  const hasReminder = records.some(row => row.event.endsWith('_REMINDER'));
  if (!allowed || !original) return null;
  const canRequest = user?.permissions.includes('orders.update') && !hasReminder && !reminder.data
    && ['ACCEPTED', 'DELIVERED'].includes(original.status) && original.acceptedAt
    && Date.now() - Date.parse(original.acceptedAt) >= 5 * 60_000
    && Date.now() - Date.parse(original.occurredAt) < 15 * 60_000;
  return <section aria-label="Avisos de WhatsApp" className="space-y-2 text-sm">
    {records.map(row => <p key={row.key}>
      {row.event.endsWith('_REMINDER') ? 'Recordatorio' : 'Aviso de WhatsApp'} · {noticeStatusLabels[row.status]}
      {row.reason ? ` · ${noticeReasonLabel(row.reason)}` : ''}
    </p>)}
    {canRequest ? <Button type="button" variant="secondary" disabled={disabled || reminder.isPending}
      onClick={() => reminder.mutate()}>{reminder.isPending ? 'Registrando…' : 'Enviar recordatorio'}</Button> : null}
    {reminder.isError ? <p role="alert">No se pudo registrar el recordatorio. Consulta el estado del aviso.</p> : null}
  </section>;
}

export function PosSaleNoticeStatus({ saleId }: { saleId: string }) {
  const { user } = useAuth();
  const allowed = !!user?.permissions.includes('sales.read') && user.roles.some(role => ['admin', 'cashier', 'supervisor'].includes(role));
  const query = useQuery({
    queryKey: ['automatic-whatsapp-sale', saleId, user?.sub, user?.roles, user?.permissions],
    enabled: allowed, refetchInterval: 5000, gcTime: 0,
    queryFn: ({ signal }) => apiFetchSchema(`/sales/${encodeURIComponent(saleId)}/automatic-notice`, z.array(noticeRowSchema), { signal }),
  });
  const records = (query.data ?? []).filter(row => !isSilentMissingPhoneNotice(row));
  if (!allowed || !records.length || query.isError) return null;
  return <ul aria-label="Avisos de WhatsApp de la venta" className="mt-2 space-y-1 text-sm">
    {records.map(row => <li key={row.key}>
      {row.event === 'PURCHASE' ? noticeServices.PURCHASE : noticeServices.PAYMENT} · {noticeStatusLabels[row.status]}
      {row.reason ? ` · ${noticeReasonLabel(row.reason)}` : ''}
    </li>)}
  </ul>;
}
