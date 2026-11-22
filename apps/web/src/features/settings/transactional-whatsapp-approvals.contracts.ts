import { z } from 'zod';
import { canWriteWhatsAppChannel, type WhatsAppChannelActor } from './whatsapp-channel-contracts';

export const approvalSchema = z.object({
  id: z.string().min(1).max(200), scope: z.string().min(1).max(200), status: z.string().min(1).max(80),
  version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expiresAt: z.iso.datetime().nullable(), createdAt: z.iso.datetime(),
});
export const approvalsSchema = z.array(approvalSchema).max(500);
export type TransactionalApproval = z.infer<typeof approvalSchema>;

const scopeLabels: Record<string, string> = {
  'whatsapp_transactional:invoice': 'Comprobante de compra',
  'whatsapp_transactional:paymentReceipt': 'Confirmación de pago',
  'whatsapp_transactional:orderReady': 'Pedido listo',
  'whatsapp_transactional:deliveryDispatch': 'Domicilio en camino',
  'whatsapp_transactional:cashClose': 'Cierre de caja',
};

export function canApproveTransactional(actor: WhatsAppChannelActor | null, row: TransactionalApproval, now: number) {
  return canWriteWhatsAppChannel(actor) && Object.hasOwn(scopeLabels, row.scope) &&
    ['APPROVAL_PENDING', 'APPROVAL_REQUIRED'].includes(row.status) &&
    row.expiresAt !== null && Date.parse(row.expiresAt) > now;
}

export function approvalStatusLabel(status: string) {
  const labels: Record<string, string> = {
    APPROVAL_PENDING: 'Pendiente de aprobación', APPROVAL_REQUIRED: 'Pendiente de aprobación', APPROVED: 'Aprobada', REVOKED: 'Revocada', EXPIRED: 'Vencida',
    BLOCKED: 'Bloqueada', UNKNOWN_RESULT: 'Resultado sin confirmar', SUCCEEDED: 'Comando completado; entrega no verificada',
  };
  return Object.hasOwn(labels, status) ? labels[status] : 'Requiere revisión';
}

export function approvalScopeLabel(scope: string) {
  return Object.hasOwn(scopeLabels, scope) ? scopeLabels[scope] : 'Alcance no reconocido: requiere revisión';
}
