'use client';

import { useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch } from '@/lib/api';
import { canRequestReceipt, receiptRequestSchema, receiptSessionSchema, type ReceiptRequestResult } from '../whatsapp-receipt.contracts';

// Retain uncertain requests across modal remounts, without retaining customer PII.
const attempts = new Map<string, ReceiptRequestResult>();
const unknownResult: ReceiptRequestResult = {
  success: false, queued: false, status: 'UNKNOWN_RESULT', reason: 'UNKNOWN_RESULT', sent: false,
};

export function usePosWhatsappReceipt(saleId: string, phone: string, canonicalCustomerPhone?: string | null) {
  const { user, loading } = useAuth();
  const actor = JSON.stringify([user?.sub, [...(user?.roles ?? [])].sort(), [...(user?.permissions ?? [])].sort()]);
  const key = JSON.stringify([actor, saleId]);
  const [, update] = useState(0);
  const session = useQuery({
    queryKey: ['pos-whatsapp-session', actor], enabled: !loading && Boolean(user), retry: false, staleTime: 0, gcTime: 0,
    queryFn: async ({ signal }) => receiptSessionSchema.parse(await apiFetch<unknown>('/whatsapp/session', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })),
  });
  const connected = !session.isError && !session.isFetching ? session.data : undefined;
  const canRequest = !loading && Boolean(user) && Boolean(saleId) && canRequestReceipt(connected, phone, canonicalCustomerPhone) && !attempts.has(key);
  const latest = useRef({ key, canRequest, phone, saleId });
  latest.current = { key, canRequest, phone, saleId };
  const request = useMutation({
    retry: false,
    mutationFn: async (command: { key: string; phone: string; saleId: string }) => {
      if (latest.current.key !== command.key || latest.current.phone !== command.phone || !latest.current.canRequest || attempts.has(command.key)) {
        throw new Error('La solicitud cambió antes de confirmarse.');
      }
      attempts.set(command.key, unknownResult);
      update(value => value + 1);
      // POST acknowledgement is not delivery evidence. Never retry an uncertain request.
      return receiptRequestSchema.parse(await apiFetch<unknown>(`/whatsapp/sales/${encodeURIComponent(command.saleId)}/send-receipt`, {
        method: 'POST', body: JSON.stringify({ phone: command.phone }), signal: AbortSignal.timeout(10_000),
      }, { skipAuthRefresh: true }));
    },
    onSuccess: (result, command) => { attempts.set(command.key, result); if (latest.current.key === command.key) update(value => value + 1); },
    onError: () => { update(value => value + 1); },
  });
  return {
    session, canRequest: canRequest && !request.isPending, pending: request.isPending, result: attempts.get(key),
    request: () => { if (latest.current.canRequest && !request.isPending) request.mutate({ key, phone, saleId }); },
  };
}
