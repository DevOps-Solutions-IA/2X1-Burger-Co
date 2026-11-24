'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch, subscribeOperationalStream } from '@/lib/api';
import { deliveryErrorStatus, deliveryWorkspaceKey } from './delivery-workspace';
import { canReadDeliveryHistory, deliveryHistoryToday, deliveryHistoryPeriodError, isDeliveryHistory,
  type DeliveryHistoryPeriod } from './delivery-history';

export function useDeliveryHistory() {
  const { user, loading } = useAuth();
  const scope = JSON.stringify([...deliveryWorkspaceKey(user), user?.lastLoginAt ?? null]);
  const [selection, setSelection] = useState<{ scope: string; period: DeliveryHistoryPeriod | null; page: number } | null>(null);
  const today = deliveryHistoryToday();
  const period = selection?.scope === scope && selection.period ? selection.period : { from: today, to: today };
  const page = selection?.scope === scope ? selection.page : 1;
  const pageSize = 20;
  const periodError = deliveryHistoryPeriodError(period);
  const canRead = !loading && canReadDeliveryHistory(user);
  const identity = JSON.stringify([scope, period.from, period.to, page, pageSize]);
  const query = useQuery({
    queryKey: ['delivery-rider-history', scope, period.from, period.to, page, pageSize],
    enabled: canRead && !periodError,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ from: period.from, to: period.to, page: String(page), pageSize: String(pageSize) });
      const response = await apiFetch<unknown>(`/delivery-rider/history?${params}`, { signal });
      if (!isDeliveryHistory(response) || response.period.from !== period.from || response.period.to !== period.to ||
        response.page !== page || response.pageSize !== pageSize || response.items.some(item => item.assignedRiderId !== user?.sub)) {
        throw new Error('No pudimos verificar el historial de entregas.');
      }
      // Bind the response to its exact request; never render a previous actor/filter's earnings.
      return { identity, response };
    },
    gcTime: 0,
    staleTime: 3_000,
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: (count, error) => ![401, 403].includes(deliveryErrorStatus(error)) && count < 1,
  });
  const current = useRef({ scope, identity, query, canRead, periodError });
  current.current = { scope, identity, query, canRead, periodError };

  async function refresh() {
    const state = current.current;
    if (!state.canRead || state.periodError) return false;
    try {
      const result = await state.query.refetch({ cancelRefetch: true });
      return current.current.identity === state.identity && !result.isError;
    } catch { return false; }
  }

  useEffect(() => {
    if (!canRead || periodError) return;
    return subscribeOperationalStream(event => {
      const state = current.current;
      if (state.scope !== scope || !state.canRead || state.periodError) return;
      if (event.type === 'delivery.workflow.updated' ||
        (event.type === 'order.updated' && event.orderType === 'DELIVERY') ||
        (event.type === 'operational.refresh' && (event.scope === 'all' || event.scope === 'orders'))) {
        void state.query.refetch({ cancelRefetch: false });
      }
    });
  }, [canRead, scope, periodError]);

  return { query, canRead, period, page, pageSize, periodError,
    data: canRead && !periodError && query.isSuccess && !query.isError && query.data?.identity === identity
      ? query.data.response : null,
    setPeriod: (next: DeliveryHistoryPeriod | null) => setSelection({ scope, period: next, page: 1 }),
    setPage: (next: number) => {
      if (Number.isSafeInteger(next) && next >= 1 && (next - 1) * pageSize <= 2_147_483_647) {
        setSelection({ scope, period: selection?.scope === scope ? selection.period : null, page: next });
      }
    },
    refresh,
  };
}
