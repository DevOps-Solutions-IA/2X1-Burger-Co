'use client';

import { useEffect, useState } from 'react';
import { z } from 'zod';
import { parseCompleteKitchenSnapshot, selectKitchenPreparationOrders } from './kitchen-queue';

const POLL_MS = 4000;
const REQUEST_TIMEOUT_MS = 8000;
const STALE_MS = 12000;

const envelope = z.object({
  cashState: z.enum(['OPEN', 'CLOSED']),
  sessionKey: z.string().min(1).nullable(),
  previousPending: z.number().int().nonnegative(),
  queue: z.unknown(),
  timing: z.object({ attention: z.number().int().min(1), delayed: z.number().int().max(180) })
    .refine(timing => timing.attention < timing.delayed),
});

export function parseKitchenDeviceSnapshot(payload: unknown) {
  const { queue, ...snapshot } = envelope.parse(payload);
  const orders = parseCompleteKitchenSnapshot(queue);
  if (snapshot.cashState === 'OPEN' ? snapshot.sessionKey === null : snapshot.sessionKey !== null || orders.length > 0) {
    throw new Error('Estado de caja incompatible con la cola de cocina.');
  }
  return { ...snapshot, orders: selectKitchenPreparationOrders(orders) };
}

type Snapshot = ReturnType<typeof parseKitchenDeviceSnapshot>;
export type KitchenDeviceQueue =
  | { state: 'checking' | 'absent' | 'denied' | 'unavailable' | 'ambiguous' | 'changing' }
  | (Snapshot & { state: 'current'; version: number; continuityKey: number });

export function useKitchenDeviceQueue() {
  const [queue, setQueue] = useState<KitchenDeviceQueue>({ state: 'checking' });

  useEffect(() => {
    let stopped = false;
    let terminal = false;
    let paired = false;
    let version = 0;
    let continuityKey = 0;
    let lastSession: string | null = null;
    let freshUntil = 0;
    let pollTimer: number | undefined;
    let freshnessTimer: number | undefined;
    let request: AbortController | undefined;

    const clearSnapshot = (state: 'unavailable' | 'ambiguous' | 'changing' | 'absent' | 'denied') => {
      window.clearTimeout(freshnessTimer);
      freshUntil = 0;
      continuityKey++;
      setQueue({ state });
    };

    const poll = async () => {
      if (stopped || terminal || request) return;
      window.clearTimeout(pollTimer);
      if (navigator.onLine === false) {
        clearSnapshot('unavailable');
        return;
      }
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true });
      try {
        const response = await fetch('/api/kitchen-display/snapshot', {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
        });
        if (stopped || request !== controller) return;
        if (controller.signal.aborted) throw new Error('Consulta de cocina vencida.');
        if (response.status === 401 || response.status === 403) {
          terminal = true;
          clearSnapshot(response.status === 401 && !paired ? 'absent' : 'denied');
          return;
        }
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
        paired = true;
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
          if (!stopped && !terminal) pollTimer = window.setTimeout(() => void poll(), POLL_MS);
        }
      }
    };

    const interrupt = () => {
      if (terminal) return;
      window.clearTimeout(pollTimer);
      request?.abort();
      request = undefined;
      clearSnapshot('unavailable');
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
    window.addEventListener('offline', interrupt);
    window.addEventListener('online', restore);
    window.addEventListener('pageshow', onPageShow);
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(pollTimer);
      window.clearTimeout(freshnessTimer);
      request?.abort();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('offline', interrupt);
      window.removeEventListener('online', restore);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  return queue;
}
