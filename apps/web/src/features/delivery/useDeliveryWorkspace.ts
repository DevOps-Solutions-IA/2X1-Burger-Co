'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/auth-provider';
import { apiFetch, subscribeOperationalStream } from '@/lib/api';
import {
  canReadDeliveryWorkspace, deliveryErrorMessage, deliveryErrorStatus, deliveryWorkspaceKey,
  getDeliveryActions, isDeliverySnapshotFresh, isDeliveryWorkflowAcknowledgement,
  type DeliveryAction, type DeliveryOrder,
} from './delivery-workspace';

type Notice = { workspace: string; tone: 'success' | 'warning' | 'danger'; text: string };
type WorkflowRequest = { workspace: string; orderId: string; workflowStatus: DeliveryAction };

export function useDeliveryWorkspace(onDelivered?: () => void | Promise<unknown>) {
  const { user, loading } = useAuth();
  const key = deliveryWorkspaceKey(user);
  const workspace = JSON.stringify(key);
  const canRead = !loading && canReadDeliveryWorkspace(user);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const [now, setNow] = useState(Date.now);
  const [streamStatus, setStreamStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  const [noticeState, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState<WorkflowRequest | null>(null);
  const inFlight = useRef(false);
  const readLock = useRef<{ workspace: string; orderId: string; since: number } | null>(null);
  const deniedRead = useRef<{ workspace: string; snapshotAt: number } | null>(null);
  const deniedMutationWorkspace = useRef<string | null>(null);

  const query = useQuery({
    queryKey: key,
    enabled: canRead,
    queryFn: async ({ signal }) => {
      const data = await apiFetch<DeliveryOrder[]>('/orders/delivery-active', { signal });
      if (!Array.isArray(data) || data.some(order => !order?.id || !Array.isArray(order.items))) {
        throw new Error('No pudimos verificar la lista de entregas.');
      }
      return data;
    },
    gcTime: 0,
    staleTime: 3_000,
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: (count, error) => ![401, 403].includes(deliveryErrorStatus(error)) && count < 1,
  });
  const status = deliveryErrorStatus(query.error);
  if (query.isError && (status === 401 || status === 403)) {
    deniedRead.current = { workspace, snapshotAt: query.dataUpdatedAt };
  }
  if (deniedRead.current?.workspace === workspace && query.isSuccess && !query.isError &&
    query.dataUpdatedAt > deniedRead.current.snapshotAt) {
    deniedRead.current = null;
  }
  const canShowData = canRead && deniedRead.current?.workspace !== workspace;
  const ready = canRead && online && query.isSuccess && !query.isError && query.fetchStatus !== 'paused' &&
    canShowData && isDeliverySnapshotFresh(query.dataUpdatedAt, Math.max(now, Date.now()));
  const current = useRef({ user, workspace, canRead, query, ready, onDelivered });
  current.current = { user, workspace, canRead, query, ready, onDelivered };

  const mutation = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async (request: WorkflowRequest) => {
      const state = current.current;
      const order = state.query.data?.find(order => order.id === request.orderId);
      if (state.workspace !== request.workspace || deniedMutationWorkspace.current === state.workspace || !state.ready || !order ||
        !getDeliveryActions(order, state.user).includes(request.workflowStatus)) {
        throw new Error('Actualiza la lista antes de continuar.');
      }
      const response = await apiFetch<unknown>(`/orders/${encodeURIComponent(request.orderId)}/delivery-workflow`, {
        method: 'POST', body: JSON.stringify({ workflowStatus: request.workflowStatus }),
      }, { skipAuthRefresh: true });
      if (!isDeliveryWorkflowAcknowledgement(response, request.orderId, request.workflowStatus)) {
        throw new Error('No pudimos confirmar el nuevo estado.');
      }
      return response;
    },
  });

  async function refresh() {
    const state = current.current;
    if (!state.canRead) return false;
    try {
      // Retry safety requires a read started after the workflow outcome, not an older in-flight read.
      const result = await state.query.refetch({ cancelRefetch: true });
      if (current.current.workspace !== state.workspace || result.isError) return false;
      readLock.current = null;
      setNow(Date.now());
      return true;
    } catch {
      return false;
    }
  }

  async function transition(orderId: string, workflowStatus: DeliveryAction) {
    const state = current.current;
    const order = state.query.data?.find(order => order.id === orderId);
    const lock = readLock.current;
    const locked = lock?.workspace === state.workspace && lock.orderId === orderId &&
      state.query.dataUpdatedAt <= lock.since;
    if (inFlight.current || locked || deniedMutationWorkspace.current === state.workspace || !state.ready || !order ||
      !getDeliveryActions(order, state.user).includes(workflowStatus)) return;

    inFlight.current = true;
    const request = { workspace: state.workspace, orderId, workflowStatus };
    setPending(request);
    setNotice(null);
    try {
      await mutation.mutateAsync(request);
      if (current.current.workspace !== request.workspace) return;
      if (workflowStatus === 'DELIVERED' && current.current.onDelivered) {
        // History is read-only; a failed refresh cannot undo a canonical delivery acknowledgement.
        void Promise.resolve().then(() => {
          if (current.current.workspace === request.workspace) return current.current.onDelivered?.();
        }).catch(() => undefined);
      }
      readLock.current = { workspace: request.workspace, orderId, since: Date.now() };
      const synced = await refresh();
      if (current.current.workspace !== request.workspace) return;
      const text = workflowStatus === 'DELIVERED' ? 'Entrega confirmada.' :
        workflowStatus === 'IN_TRANSIT' ? 'Entrega marcada en camino.' : 'Entrega a tu cargo.';
      setNotice({ workspace: request.workspace, tone: synced ? 'success' : 'warning',
        text: synced ? text : `${text} Actualiza la lista antes de otra acción.` });
    } catch (error) {
      if (current.current.workspace !== request.workspace) return;
      if ([401, 403].includes(deliveryErrorStatus(error))) deniedMutationWorkspace.current = request.workspace;
      readLock.current = { workspace: request.workspace, orderId, since: Date.now() };
      setNotice({ workspace: request.workspace, tone: 'danger', text: deliveryErrorMessage(error) });
      await refresh();
    } finally {
      inFlight.current = false;
      if (current.current.workspace === request.workspace) setPending(null);
    }
  }

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 5_000);
    const handleOnline = () => { setOnline(true); void refresh(); };
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!canRead) return;
    return subscribeOperationalStream(event => {
      if (current.current.workspace !== workspace || !current.current.canRead) return;
      const relevant = event.type === 'delivery.workflow.updated' || event.type === 'delivery.location.received' ||
        event.type === 'delivery.location.pending' ||
        (event.type === 'order.updated' && event.orderType === 'DELIVERY') ||
        (event.type === 'operational.refresh' && (event.scope === 'all' || event.scope === 'orders'));
      // Payment and stream events trigger reads, never a local delivered acknowledgement.
      if (relevant) void current.current.query.refetch({ cancelRefetch: false });
    }, setStreamStatus);
  }, [canRead, workspace]);

  const lock = readLock.current;
  return {
    user, query, canRead, online, ready, streamStatus,
    mutationDenied: deniedMutationWorkspace.current === workspace,
    orders: canShowData ? query.data ?? [] : [],
    notice: noticeState?.workspace === workspace ? noticeState : null,
    pendingOrderId: pending?.workspace === workspace ? pending.orderId : null,
    lockedOrderId: lock?.workspace === workspace && query.dataUpdatedAt <= lock.since ? lock.orderId : null,
    refresh, transition,
  };
}
