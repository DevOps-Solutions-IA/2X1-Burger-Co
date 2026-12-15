'use client';

import { useEffect, useState } from 'react';
import { z } from 'zod';
import { kitchenOrderType, kitchenPreparationBlocked, kitchenQuantity, kitchenQueueOpenedAt, kitchenTimestamp } from './kitchen-queue';

const POLL_MS = 4000;
const REQUEST_TIMEOUT_MS = 8000;
const STALE_MS = 12000;

const opaqueId = z.string().regex(/^[a-f0-9]{32}$/);
const publicOrder = z.strictObject({
  id: opaqueId,
  type: kitchenOrderType,
  openedAt: kitchenTimestamp,
  kitchenPendingSince: kitchenTimestamp.nullable(),
  kitchenRoundId: opaqueId,
  preparationBlocked: kitchenPreparationBlocked.optional(),
  table: z.strictObject({ label: z.string().min(1).max(80).regex(/^[\p{L}\p{M}\p{N} .#'’()_-]+$/u) }).nullable(),
  counterCustomerLabel: z.string().max(120).regex(/^[\p{L}][\p{L}\p{M} '’-]*$/u).optional(),
  counterLabel: z.string().regex(/^Mostrador(?: [a-f0-9]{8})?$/).nullable(),
  waiterLabel: z.string().min(1).max(80).regex(/^(?:[\p{L}\p{M} .'’-]+|[a-f0-9]{8})$/u).nullable(),
  notes: z.string().nullable(),
  items: z.array(z.strictObject({
    id: opaqueId,
    quantity: kitchenQuantity,
    notes: z.string().nullable(),
    modifiersSnapshot: z.array(z.strictObject({ label: z.string() })).max(41),
    product: z.strictObject({ name: z.string() }),
  })),
}).refine(order => (order.preparationBlocked ? order.items.length === 0 : order.items.length > 0)
  && (order.counterCustomerLabel === undefined || order.type === 'COUNTER' || order.type === 'TAKEAWAY' || order.type === 'DELIVERY'));

const envelope = z.strictObject({
  cashState: z.enum(['OPEN', 'CLOSED']),
  sessionKey: opaqueId.nullable(),
  orders: z.array(publicOrder).max(10000),
  timing: z.strictObject({ attention: z.number().int().min(1), delayed: z.number().int().max(180) })
    .refine(timing => timing.attention < timing.delayed),
});

export function parseKitchenDeviceSnapshot(payload: unknown) {
  const snapshot = envelope.parse(payload);
  const { orders } = snapshot;
  if (snapshot.cashState === 'OPEN' ? snapshot.sessionKey === null : snapshot.sessionKey !== null || orders.length > 0) {
    throw new Error('Estado de caja incompatible con la cola de cocina.');
  }
  const ids = new Set<string>();
  let previous = -Infinity;
  for (const order of orders) {
    const time = Date.parse(kitchenQueueOpenedAt(order));
    if (ids.has(order.id) || time < previous) throw new Error('La cola no conserva el orden de llegada.');
    ids.add(order.id);
    previous = time;
  }
  return snapshot;
}

type Snapshot = ReturnType<typeof parseKitchenDeviceSnapshot>;
export type KitchenDeviceQueue =
  | { state: 'checking' | 'unavailable' | 'ambiguous' | 'changing' }
  | (Snapshot & { state: 'current'; version: number; continuityKey: number });

export function useKitchenDeviceQueue() {
  const [queue, setQueue] = useState<KitchenDeviceQueue>({ state: 'checking' });

  useEffect(() => {
    let stopped = false;
    let version = 0;
    let continuityKey = 0;
    let lastSession: string | null = null;
    let freshUntil = 0;
    let pollTimer: number | undefined;
    let freshnessTimer: number | undefined;
    let request: AbortController | undefined;

    const clearSnapshot = (state: 'unavailable' | 'ambiguous' | 'changing') => {
      window.clearTimeout(freshnessTimer);
      freshUntil = 0;
      continuityKey++;
      setQueue({ state });
    };

    const poll = async () => {
      if (stopped || request) return;
      window.clearTimeout(pollTimer);
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true });
      try {
        const response = await fetch('/api/kitchen-display/snapshot', {
          credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { 'X-Kitchen-Display-Contract': 'unified-kitchen-v3' },
        });
        if (stopped || request !== controller) return;
        if (controller.signal.aborted) throw new Error('Consulta de cocina vencida.');
        const payload: unknown = await response.json();
        if (stopped || request !== controller) return;
        if (controller.signal.aborted) throw new Error('Consulta de cocina vencida.');
        if (response.status === 409 && payload && typeof payload === 'object' && 'code' in payload) {
          if (payload.code === 'KITCHEN_CASH_SESSION_AMBIGUOUS') {
            clearSnapshot('ambiguous');
            return;
          }
          if (payload.code === 'KITCHEN_CASH_SESSION_CHANGED') {
            clearSnapshot('changing');
            return;
          }
        }
        if (!response.ok) throw new Error('Consulta de cocina rechazada.');
        const snapshot = parseKitchenDeviceSnapshot(payload);
        if (snapshot.sessionKey !== lastSession) continuityKey++;
        lastSession = snapshot.sessionKey;
        setQueue({ ...snapshot, state: 'current', version: ++version, continuityKey });
        freshUntil = Date.now() + STALE_MS;
        window.clearTimeout(freshnessTimer);
        freshnessTimer = window.setTimeout(() => clearSnapshot('unavailable'), STALE_MS);
      } catch {
        if (!stopped && request === controller) clearSnapshot('unavailable');
      } finally {
        window.clearTimeout(timeout);
        if (request === controller) {
          request = undefined;
          if (!stopped) pollTimer = window.setTimeout(() => void poll(), POLL_MS);
        }
      }
    };

    const interrupt = () => {
      window.clearTimeout(pollTimer);
      request?.abort();
      request = undefined;
      clearSnapshot('unavailable');
    };
    const onOffline = () => {
      interrupt();
      // Local origins can still be reachable when the browser reports offline.
      pollTimer = window.setTimeout(() => void poll(), POLL_MS);
    };
    const restore = () => {
      interrupt();
      void poll();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) restore();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && (!freshUntil || freshUntil <= Date.now())) restore();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', restore);
    window.addEventListener('pageshow', onPageShow);
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(pollTimer);
      window.clearTimeout(freshnessTimer);
      request?.abort();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', restore);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  return queue;
}
