import { z } from 'zod';
import type { OrderType } from './pos.types';

export type CustomerNotificationScope = { orderId: string; revision: number; type: OrderType };
export type CustomerNotificationActor = { sub: string; roles: string[]; permissions: string[] };

const eventSchema = z.enum(['READY_FOR_PICKUP', 'IN_TRANSIT']);
const blockersSchema = z.array(z.string().min(1).max(500)).max(50);
const maskedRecipientSchema = z.string().min(1).max(100).refine(value => /\*{2,}|•{2,}|[xX]{2,}|…|\.{3}/.test(value), 'Recipient must be masked');
const readinessSchema = z.object({
  orderId: z.string().min(1), revision: z.number().int().nonnegative(), eventType: eventSchema,
  body: z.string().max(10_000), recipientMasked: maskedRecipientSchema.nullable(), blockers: blockersSchema,
  status: z.enum(['BLOCKED', 'READY', 'ALREADY_REQUESTED', 'UNKNOWN_RESULT']), sent: z.literal(false),
}).refine(data => Boolean(data.body.trim()) || (data.status === 'BLOCKED' && data.blockers.length > 0), 'Empty preview requires a blocked reason');
const resultSchema = z.object({
  orderId: z.string().min(1), status: z.enum(['BLOCKED', 'APPROVAL_PENDING', 'ALREADY_REQUESTED', 'UNKNOWN_RESULT']),
  sent: z.literal(false), reasonCode: z.string().min(1).max(500).optional(), blockers: blockersSchema,
  notificationIntentId: z.string().min(1).max(200).optional(),
});
export type CustomerNotificationReadiness = z.infer<typeof readinessSchema>;
export type CustomerNotificationResult = z.infer<typeof resultSchema>;

export function canReadCustomerNotification(actor: CustomerNotificationActor | null | undefined, scope: CustomerNotificationScope) {
  return Boolean(actor?.sub && actor.roles.some(role => ['admin', 'cashier', 'supervisor'].includes(role)) &&
    actor.permissions.includes('orders.read') && actor.permissions.includes('orders.update') &&
    scope.orderId.trim() && Number.isSafeInteger(scope.revision) && scope.revision >= 0 &&
    (scope.type === 'TAKEAWAY' || scope.type === 'DELIVERY'));
}

export function canRequestCustomerNotification(actor: CustomerNotificationActor | null | undefined, scope: CustomerNotificationScope) {
  return canReadCustomerNotification(actor, scope);
}

export function customerNotificationKey(actor: CustomerNotificationActor | null | undefined, scope: CustomerNotificationScope) {
  return ['pos-customer-notification-readiness', actor?.sub ?? null, [...(actor?.roles ?? [])].sort(),
    [...(actor?.permissions ?? [])].sort(), scope.orderId, scope.revision, scope.type] as const;
}

export function parseCustomerNotificationReadiness(value: unknown, scope: CustomerNotificationScope) {
  const data = readinessSchema.parse(value);
  const expectedEvent = scope.type === 'TAKEAWAY' ? 'READY_FOR_PICKUP' : scope.type === 'DELIVERY' ? 'IN_TRANSIT' : null;
  if (data.orderId !== scope.orderId || data.revision !== scope.revision || data.eventType !== expectedEvent) {
    throw new Error('Customer notification preview does not match the current order');
  }
  return data;
}

export function parseCustomerNotificationResult(value: unknown, scope: CustomerNotificationScope) {
  const data = resultSchema.parse(value);
  if (data.orderId !== scope.orderId) throw new Error('Customer notification result does not match the current order');
  return data;
}

export function canSubmitCustomerNotificationPreview(data: CustomerNotificationReadiness) {
  const businessBlockers = ['ORDER_CANCELLED', 'ORDER_ALREADY_HANDED_OVER', 'ORDER_KITCHEN_NOT_READY', 'DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED'];
  return (data.status === 'READY' ? data.blockers.length === 0 : data.status === 'BLOCKED' && data.blockers.length > 0) && Boolean(data.body.trim()) &&
    !data.blockers.some(code => businessBlockers.includes(code));
}

const blockerLabels: Record<string, string> = {
  CUSTOMER_NOTIFICATION_SEND_DISABLED: 'El canal de avisos está deshabilitado.',
  WHATSAPP_REAL_SEND_DISABLED: 'El envío real está deshabilitado.',
  WHATSAPP_CONVERSATION_REQUIRED: 'Falta una conversación vinculada al pedido.',
  WHATSAPP_ACCOUNT_BINDING_REQUIRED: 'Falta validar la cuenta de WhatsApp vinculada.',
  WHATSAPP_BINDING_AMBIGUOUS: 'La vinculación del destinatario requiere revisión.',
  WHATSAPP_RECIPIENT_BINDING_INVALID: 'El destinatario no coincide con la vinculación del pedido.',
  CUSTOMER_PHONE_REQUIRED: 'Falta un destinatario válido para el aviso.',
  CUSTOMER_OPTED_OUT: 'El cliente no desea recibir mensajes.',
  CONSENT_REVOKED: 'El cliente retiró su consentimiento para recibir mensajes.',
  MARKETING_CONSENT_REQUIRED: 'Falta el consentimiento requerido.',
  HUMAN_HANDOFF_ACTIVE: 'La conversación está bajo atención humana.',
  KILL_SWITCH_ACTIVE: 'La detención de seguridad está activa.',
  GLOBAL_PAUSED: 'Los avisos están pausados.',
  RUNTIME_SAFETY_UNAVAILABLE: 'No se pudo verificar la seguridad del canal.',
  WHATSAPP_POLICY_UNAVAILABLE: 'No se pudo verificar la autorización del aviso.',
  CUSTOMER_NOTIFICATION_POLICY_BLOCKED: 'La política actual no permite este aviso.',
  SOFIA_COMMAND_POLICY_BLOCKED: 'La política actual no permite solicitar este aviso.',
  SECURE_COMMAND_POLICY_DISABLED: 'La política de solicitudes está deshabilitada.',
  SECURE_COMMAND_APPROVAL_REQUIRED: 'La solicitud requiere aprobación.',
  ORDER_CANCELLED: 'El pedido está cancelado.',
  ORDER_KITCHEN_NOT_READY: 'El pedido aún no está servido.',
  ORDER_ALREADY_HANDED_OVER: 'El pedido ya fue entregado al cliente.',
  DELIVERY_IN_TRANSIT_EVIDENCE_REQUIRED: 'El domicilio aún no tiene una salida a reparto confirmada.',
  NOTIFICATION_ALREADY_REQUESTED: 'Este aviso ya tiene una solicitud registrada.',
  NOTIFICATION_RECONCILIATION_REQUIRED: 'El resultado está sin confirmar y requiere revisión del responsable.',
  UNKNOWN_RESULT: 'El resultado está sin confirmar y requiere revisión del responsable.',
};

export function customerNotificationBlockerLabel(code: string) {
  return Object.hasOwn(blockerLabels, code) ? blockerLabels[code]! : 'Este aviso requiere revisión del responsable.';
}

export function customerNotificationBodyParts(body: string) {
  const parts: Array<{ text: string; bold: boolean }> = [];
  let cursor = 0;
  for (const match of body.matchAll(/\*([^*\n]+)\*/g)) {
    if (match.index > cursor) parts.push({ text: body.slice(cursor, match.index), bold: false });
    parts.push({ text: match[0].slice(1, -1), bold: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor), bold: false });
  return parts;
}

// In-memory attempt ownership survives dialog close/remount, without persisting customer data.
export function createCustomerNotificationRequestGate() {
  const attempts = new Map<string, Pick<CustomerNotificationResult, 'status' | 'sent' | 'blockers' | 'reasonCode'>>();
  return {
    reserve(key: string) {
      if (attempts.has(key)) return false;
      attempts.set(key, { status: 'UNKNOWN_RESULT', sent: false, blockers: [] });
      return true;
    },
    get(key: string) { return attempts.get(key); },
    settle(key: string, result: CustomerNotificationResult) {
      if (attempts.has(key)) attempts.set(key, { status: result.status, sent: false, blockers: result.blockers, reasonCode: result.reasonCode });
    },
  };
}
