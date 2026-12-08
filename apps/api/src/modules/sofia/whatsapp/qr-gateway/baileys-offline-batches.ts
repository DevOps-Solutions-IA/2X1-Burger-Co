import type { OfflineBatchGatewayNode, OfflineBatchGatewaySocket } from './sofia-whatsapp-qr-gateway.service';

const BATCH_SIZE = 100;
const COMPLETION_GRACE_MS = 1000;

/** Baileys 7.0.1 requests the first batch itself (upstream #2926). */
export function continueBaileysOfflineBatches(
  socket: OfflineBatchGatewaySocket,
  requestBatch: (node: OfflineBatchGatewayNode, isPending: () => boolean) => Promise<void>,
): void {
  const { ws } = socket;
  let receiving = false;
  let received = 0;
  let nextBatch: NodeJS.Timeout | undefined;

  function onPreview() {
    receiving = true;
    received = 0;
    clearTimeout(nextBatch);
    nextBatch = undefined;
  }

  function onFrame(frame: OfflineBatchGatewayNode | Uint8Array) {
    if (!receiving || frame instanceof Uint8Array || frame.attrs.offline === undefined) return;
    if (++received !== BATCH_SIZE) return;

    // An exactly full final batch can still be followed by the completion marker.
    nextBatch = setTimeout(() => {
      nextBatch = undefined;
      if (!receiving || !ws.isOpen) return;
      received = 0;
      void requestBatch({
        tag: 'ib',
        attrs: {},
        content: [{ tag: 'offline_batch', attrs: { count: String(BATCH_SIZE) } }],
      }, () => receiving && ws.isOpen);
    }, COMPLETION_GRACE_MS);
    nextBatch.unref();
  }

  function stop() {
    receiving = false;
    clearTimeout(nextBatch);
    ws.off('frame', onFrame);
    ws.off('CB:ib,,offline_preview', onPreview);
    ws.off('CB:ib,,offline', stop);
  }

  ws.on('CB:ib,,offline_preview', onPreview);
  ws.on('frame', onFrame);
  ws.on('CB:ib,,offline', stop);
  socket.registerSocketEndHandler(stop);
}
