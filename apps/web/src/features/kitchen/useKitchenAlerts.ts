'use client';

import { useEffect, useRef, useState } from 'react';
import { createKitchenArrivalController, type KitchenAlertSnapshot, type KitchenAlertStatus } from './kitchen-arrival';
import { createKitchenAudio } from './kitchen-audio';

/** Keep the audio context mounted while the board changes cash sessions or reconnects. */
export function useKitchenAlerts({ orders, snapshotAt, healthy, continuityKey, sessionKey }: Omit<KitchenAlertSnapshot, 'orders'> & {
  orders: readonly { id: string; openedAt: string; kitchenRoundId?: string | null }[];
}): {
  status: KitchenAlertStatus;
  enableAudio: () => Promise<void>;
} {
  const [status, setStatus] = useState<KitchenAlertStatus>('checking');
  const controllerRef = useRef<ReturnType<typeof createKitchenArrivalController> | null>(null);
  // Capture the mount-time cache version once; a first network result after an empty mount must not be skipped.
  const startupSnapshotAtRef = useRef(snapshotAt);

  useEffect(() => {
    const controller = createKitchenArrivalController({
      createAudio: createKitchenAudio,
      onStatusChange: setStatus,
      baselineAfterSnapshotAt: startupSnapshotAtRef.current,
    });
    controllerRef.current = controller;
    setStatus('checking');
    controller.start();
    // Permitted browsers start automatically. Ordinary input
    // can recover a suspended context, but cannot bypass a browser autoplay policy.
    const recoverAudio = () => {
      if (controller.getState().status === 'blocked') void controller.enableAudio();
    };
    const target = typeof window === 'undefined' ? undefined : window;
    target?.addEventListener('pointerdown', recoverAudio, { capture: true, passive: true });
    target?.addEventListener('keydown', recoverAudio, { capture: true, passive: true });
    return () => {
      target?.removeEventListener('pointerdown', recoverAudio, true);
      target?.removeEventListener('keydown', recoverAudio, true);
      if (controllerRef.current === controller) controllerRef.current = null;
      controller.dispose();
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.observe({
      orders: orders.map((order) => ({ id: order.kitchenRoundId ?? order.id, openedAt: order.openedAt })),
      snapshotAt, healthy, continuityKey, sessionKey,
    });
  }, [orders, snapshotAt, healthy, continuityKey, sessionKey]);

  // Keep this call in the click stack so browsers can honor the user's setup gesture.
  const enableAudio = () => controllerRef.current?.enableAudio() ?? Promise.resolve();
  return { status, enableAudio };
}
