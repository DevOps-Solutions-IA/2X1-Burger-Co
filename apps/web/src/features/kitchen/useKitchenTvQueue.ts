'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-provider';
import { ApiError, apiFetch, subscribeOperationalStream } from '@/lib/api';
import { canViewKitchenTv, parseCompleteKitchenSnapshot, selectKitchenPreparationOrders } from './kitchen-queue';
import { kitchenTvQueueKey } from './kitchen-query-keys';

export type { KitchenTvOrder, KitchenTvQueuePage } from './kitchen-queue';
export { kitchenTvQueueKey } from './kitchen-query-keys';

export function useKitchenTvQueue({ preparationOnly = false }: { preparationOnly?: boolean } = {}) {
  const { user, loading } = useAuth();
  const client = useQueryClient();
  const canRead = !loading && canViewKitchenTv(user);
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [stale, setStale] = useState(false);
  const [continuityKey, setContinuityKey] = useState(0);
  const [revokedSubject, setRevokedSubject] = useState<string | null>(null);
  const previousStream = useRef<'connecting' | 'open' | 'closed'>('connecting');
  const previousFailure = useRef(false);
  const query = useQuery({
    queryKey: [...kitchenTvQueueKey, user?.sub ?? null, ...(preparationOnly ? ['preparation'] : [])],
    enabled: canRead,
    queryFn: async ({ signal }) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) controller.abort();
      const timeout = window.setTimeout(abort, 15000);
      try {
        const snapshot = parseCompleteKitchenSnapshot(await apiFetch<unknown>(
          '/orders/kitchen/queue?view=tv&snapshot=complete&page=1&limit=100' +
            (preparationOnly ? '&station=preparation' : ''),
          { signal: controller.signal, cache: 'no-store' },
        ));
        if (!controller.signal.aborted) setRevokedSubject((subject) => subject === user?.sub ? null : subject);
        return preparationOnly ? selectKitchenPreparationOrders(snapshot) : snapshot;
      } catch (error) {
        if (!controller.signal.aborted && error instanceof ApiError && [401, 403].includes(error.status)) {
          setRevokedSubject(user?.sub ?? null);
        }
        throw error;
      } finally {
        window.clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
      }
    },
    retry: false,
    staleTime: 2000,
    refetchInterval: 4000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (!canRead) return;
    const unsubscribe = subscribeOperationalStream((event) => {
      if (event.type === 'order.updated' || event.type === 'operational.refresh') {
        void client.invalidateQueries({ queryKey: kitchenTvQueueKey }, { cancelRefetch: false });
      }
    }, (status) => {
      if (previousStream.current === 'open' && status !== 'open') setContinuityKey((key) => key + 1);
      previousStream.current = status;
      setStreamStatus(status);
      if (status === 'open') void client.invalidateQueries({ queryKey: kitchenTvQueueKey }, { cancelRefetch: false });
    });
    return () => {
      unsubscribe();
    };
  }, [canRead, client, user?.sub]);

  useEffect(() => {
    const check = () => setStale(query.dataUpdatedAt > 0 && Date.now() - query.dataUpdatedAt > 12000);
    check();
    const timer = window.setInterval(check, 1000);
    return () => window.clearInterval(timer);
  }, [query.dataUpdatedAt]);

  useEffect(() => {
    if (query.isError && !previousFailure.current) setContinuityKey((key) => key + 1);
    previousFailure.current = query.isError;
  }, [query.isError]);

  const authorizationLost = revokedSubject !== null && revokedSubject === user?.sub ||
    query.error instanceof ApiError && [401, 403].includes(query.error.status);

  return {
    ...query,
    data: canRead && !authorizationLost ? query.data : undefined,
    canRead: canRead && !authorizationLost,
    authorizationLost,
    continuityKey,
    streamStatus,
    isStaleData: query.isError || stale,
  };
}
