import { z } from 'zod';

export const noticeServices = {
  PURCHASE: 'Comprobante de compra (PDF)',
  PAYMENT: 'Confirmación de pago (mensaje)',
  TAKEAWAY_SERVED: 'Pedido listo para recoger',
  DELIVERY_KITCHEN_EXIT: 'Domicilio en camino al marcar SERVIDA',
  CASH_CLOSED: 'Informe de cierre de caja',
} as const;

export const noticePolicySchema = z.object({
  schemaVersion: z.literal(1), revision: z.number(), paused: z.boolean(), accountId: z.string(),
  customerMode: z.enum(['VERIFIED_CONSENT', 'ALLOWLIST', 'COMMERCIAL_CONTEXT']), allowedCustomerIds: z.array(z.string()),
  dailyLimit: z.number(), perDestinationDailyLimit: z.number(), remindersEnabled: z.boolean(),
  enabled: z.object({ PURCHASE: z.boolean(), PAYMENT: z.boolean(), TAKEAWAY_SERVED: z.boolean(),
    DELIVERY_KITCHEN_EXIT: z.boolean(), CASH_CLOSED: z.boolean() }),
});
export type NoticePolicy = z.infer<typeof noticePolicySchema>;
export const noticeStatusSchema = z.enum(['PENDING', 'IN_FLIGHT', 'ACCEPTED', 'DELIVERED', 'ERROR', 'UNKNOWN', 'SUPPRESSED', 'EXPIRED']);
export const noticeRowSchema = z.object({
  key: z.string(), event: z.string(), status: noticeStatusSchema, reason: z.string().nullable(),
  occurredAt: z.string(), acceptedAt: z.string().nullable(), deliveredAt: z.string().nullable(),
});
export const noticeSettingsSchema = z.object({
  policy: noticePolicySchema.nullable(), history: z.array(noticeRowSchema), accounts: z.array(z.object({ id: z.string() })),
  state: z.enum(['DISABLED', 'CERTIFICATION_REQUIRED', 'DISCONNECTED', 'READY']), groupReady: z.boolean().default(false),
});
export const noticeStatusLabels: Record<z.infer<typeof noticeStatusSchema>, string> = {
  PENDING: 'Pendiente', IN_FLIGHT: 'En proceso', ACCEPTED: 'Aceptado por el proveedor', DELIVERED: 'Entregado',
  ERROR: 'Error', UNKNOWN: 'Resultado desconocido', SUPPRESSED: 'Bloqueado', EXPIRED: 'Vencido',
};
export function noticeReasonLabel(reason: string | null | undefined) {
  switch (reason) {
    case 'WHATSAPP_CONVERSATION_REQUIRED': return 'No hay una conversación de WhatsApp asociada al teléfono del pedido.';
    case 'WHATSAPP_ACCOUNT_BINDING_REQUIRED': return 'No se pudo confirmar el canal de la conversación del cliente.';
    case 'WHATSAPP_BINDING_AMBIGUOUS':
    case 'WHATSAPP_ACCOUNT_BINDING_AMBIGUOUS':
    case 'WHATSAPP_RECIPIENT_BINDING_INVALID': return 'No se pudo identificar de forma inequívoca el destinatario.';
    case 'CUSTOMER_OPTED_OUT': return 'El cliente solicitó no recibir mensajes.';
    case 'CUSTOMER_PHONE_REQUIRED': return 'Falta un teléfono válido del cliente.';
    case 'CUSTOMER_IDENTITY_NOT_REGISTERED': return 'El teléfono no tiene un cliente registrado para avisos de servicio.';
    case 'CUSTOMER_INACTIVE': return 'El cliente está inactivo.';
    case 'CUSTOMER_NOT_IN_SELECTED_LIST': return 'El cliente está fuera de la lista específica configurada.';
    case 'VERIFIED_CUSTOMER_REQUIRED': return 'El cliente no está identificado de forma inequívoca o no está autorizado.';
    case 'SERVICE_CONSENT_REQUIRED': return 'El cliente no tiene permiso registrado para recibir avisos por WhatsApp.';
    case 'CUSTOMER_IDENTITY_AMBIGUOUS': return 'El teléfono del pedido y el de la venta no coinciden.';
    case 'VERIFIED_GROUP_REQUIRED': return 'Selecciona un grupo verificado para el cierre de caja.';
    case 'VERIFIED_ACCOUNT_REQUIRED': return 'Selecciona una cuenta de WhatsApp verificada.';
    case 'CHANNEL_PAUSED': return 'El canal está pausado.';
    case 'CHANNEL_UNAVAILABLE': return 'El canal está desconectado.';
    case 'DEPLOYMENT_AUTHORIZATION_REQUIRED': return 'La autorización de despliegue no está vigente.';
    case 'HISTORICAL_NOTICE_EXISTS': return 'Este evento ya tiene un registro histórico.';
    default: return reason ? 'Consulta el estado del aviso en Configuración de WhatsApp.' : null;
  }
}
