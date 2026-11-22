import { z } from 'zod';

export const receiptSessionSchema = z.object({
  enabled: z.boolean(),
  connectionState: z.enum(['DISABLED', 'DISCONNECTED', 'CONNECTING', 'QR_REQUIRED', 'CONNECTED', 'ERROR']),
  qrDataUrl: z.null(),
  businessPhone: z.string().max(40).refine(value => /\*{2,}|[xX]{2,}|•{2,}/.test(value) && value.replace(/\D/g, '').length <= 4).nullable(),
});
export const receiptRequestSchema = z.object({
  success: z.literal(false), queued: z.boolean(),
  status: z.enum(['APPROVAL_PENDING', 'BLOCKED', 'ALREADY_REQUESTED', 'UNKNOWN_RESULT']),
  notificationIntentId: z.string().min(1).max(200).optional(), reason: z.string().max(2000), sent: z.literal(false),
});
export type ReceiptRequestResult = z.infer<typeof receiptRequestSchema>;
export type ReceiptSession = z.infer<typeof receiptSessionSchema>;

function canonicalPhone(value: string | null | undefined) {
  if (!value || !/^[+\d\s()-]{8,24}$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  if (/^3\d{9}$/.test(digits)) return `57${digits}`;
  return /^[1-9]\d{10,14}$/.test(digits) ? digits : null;
}

export function canRequestReceipt(session: ReceiptSession | undefined, typed: string, canonical: string | null | undefined) {
  const phone = canonicalPhone(typed);
  return Boolean(session?.enabled && session.connectionState === 'CONNECTED' && phone && phone === canonicalPhone(canonical));
}

const reasons: Record<string, string> = {
  CUSTOMER_PHONE_REQUIRED: 'Falta el destinatario canónico del cliente.',
  CUSTOMER_PHONE_MISMATCH: 'El teléfono no coincide con el destinatario de la venta.',
  WHATSAPP_REAL_SEND_DISABLED: 'El envío real está deshabilitado.',
  SECURE_COMMAND_APPROVAL_REQUIRED: 'Se requiere aprobación del responsable.',
  SALE_CONFIRMED_PAYMENT_REQUIRED: 'La venta requiere un pago confirmado por el servidor.',
};
export function receiptResultMessage(result: ReceiptRequestResult) {
  const label = {
    APPROVAL_PENDING: 'Solicitud pendiente de aprobación.',
    ALREADY_REQUESTED: 'Solicitud ya registrada. Consulta su aprobación antes de continuar.',
    BLOCKED: 'Solicitud bloqueada.',
    UNKNOWN_RESULT: 'Resultado sin confirmar. No repitas la solicitud; requiere revisión del responsable.',
  }[result.status];
  const reason = Object.hasOwn(reasons, result.reason) ? reasons[result.reason] : 'Revisa el estado con el responsable del canal.';
  return `${label} ${reason} No enviado. Estar en cola no implica aceptación del proveedor ni activa funciones automáticas.`;
}
