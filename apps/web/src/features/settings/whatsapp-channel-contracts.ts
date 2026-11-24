import { z } from 'zod';

export const WHATSAPP_CHANNEL_RESPONSE_LIMIT = 500_000;
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const whatsappChannelPolicySchema = z.object({
  schemaVersion: z.literal(1), revision, enabled: z.boolean(), paused: z.boolean(),
}).strict();
export const whatsappChannelPolicyPatchSchema = z.object({
  expectedRevision: revision, enabled: z.boolean(), paused: z.boolean(),
}).strict();
export type WhatsAppChannelPolicy = z.infer<typeof whatsappChannelPolicySchema>;

export interface WhatsAppChannelActor { sub: string; roles: string[]; permissions: string[] }
export function whatsappChannelScope(actor: WhatsAppChannelActor) {
  return JSON.stringify([actor.sub, [...actor.roles].sort(), [...actor.permissions].sort()]);
}
export function canReadWhatsAppChannel(actor: WhatsAppChannelActor | null) {
  return Boolean(actor?.sub && actor.permissions.includes('settings.read') &&
    actor.roles.some(role => role === 'admin' || role === 'supervisor'));
}
export function canWriteWhatsAppChannel(actor: WhatsAppChannelActor | null) {
  return canReadWhatsAppChannel(actor) && Boolean(actor?.roles.includes('admin') && actor.permissions.includes('settings.update'));
}

function isQrImage(value: string) {
  if (value.length >= WHATSAPP_CHANNEL_RESPONSE_LIMIT || !value.startsWith('data:image/png;base64,')) return false;
  try {
    const encoded = value.slice('data:image/png;base64,'.length);
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
    const bytes = atob(encoded);
    return bytes.startsWith('\x89PNG\r\n\x1a\n') && btoa(bytes) === encoded;
  } catch { return false; }
}

// Minimal projection of the gateway response. Unknown fields (including PII) are stripped.
export const whatsappChannelStatusSchema = z.object({
  provider: z.literal('qr_gateway'),
  mode: z.enum(['disabled', 'receive_only']),
  status: z.enum(['DISABLED', 'DISCONNECTED', 'CONNECTING', 'WAITING_QR', 'QR_READY',
    'CONNECTED', 'RECONNECTING', 'FAILED', 'LOGGED_OUT', 'DISCOVERY_CAPTURED']),
  ok: z.boolean(), connected: z.boolean(), adapterReal: z.boolean(), qrAvailable: z.boolean(),
  qrImageDataUrl: z.string().max(WHATSAPP_CHANNEL_RESPONSE_LIMIT - 1).refine(isQrImage).nullable(),
  qrExpiresAt: z.iso.datetime().nullable(), updatedAt: z.iso.datetime(),
}).refine(value => value.connected === (value.status === 'CONNECTED') &&
  (!value.connected || (value.adapterReal && value.ok && value.mode === 'receive_only')) &&
  (!value.qrAvailable || (value.status === 'QR_READY' && value.adapterReal && value.ok &&
    value.mode === 'receive_only' && value.qrImageDataUrl !== null && value.qrExpiresAt !== null)),
{ message: 'Estado del canal no verificable.' });
export type WhatsAppChannelStatus = z.infer<typeof whatsappChannelStatusSchema>;

export function channelQrImage(value: WhatsAppChannelStatus, now: number): string | null {
  const parsed = whatsappChannelStatusSchema.safeParse(value);
  if (!parsed.success) return null;
  const status = parsed.data;
  return status.status === 'QR_READY' && status.qrAvailable && status.adapterReal && status.ok &&
    status.mode === 'receive_only' && status.qrExpiresAt && Date.parse(status.qrExpiresAt) > now
    ? status.qrImageDataUrl : null;
}

export class WhatsAppChannelResponseError extends Error {
  constructor(public readonly status: number) { super('No se pudo verificar la respuesta del canal.'); }
}

export async function readWhatsAppChannelResponse<T extends z.ZodType>(response: Response, schema: T): Promise<z.infer<T>> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new WhatsAppChannelResponseError(response.status);
  }
  const length = response.headers.get('content-length');
  if ((length !== null && (!/^\d+$/.test(length) || Number(length) >= WHATSAPP_CHANNEL_RESPONSE_LIMIT)) || !response.body) {
    await response.body?.cancel();
    throw new WhatsAppChannelResponseError(0);
  }
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total >= WHATSAPP_CHANNEL_RESPONSE_LIMIT) throw new WhatsAppChannelResponseError(0);
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const parsed = schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    if (!parsed.success) throw new WhatsAppChannelResponseError(0);
    return parsed.data;
  } catch {
    // Never propagate JSON/parser diagnostics, which could contain session data.
    await reader.cancel().catch(() => undefined);
    throw new WhatsAppChannelResponseError(0);
  } finally { reader.releaseLock(); }
}
