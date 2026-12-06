import { z } from 'zod';

export const whatsappUsageKeys = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose', 'sofia'] as const;
export type WhatsappUsageKey = typeof whatsappUsageKeys[number];
export const whatsappRequestedSchema = z.object({ invoice: z.boolean(), paymentReceipt: z.boolean(), orderReady: z.boolean(), deliveryDispatch: z.boolean(), cashClose: z.boolean(), sofia: z.boolean() }).strict();
const usageState = z.object({ enabled: z.boolean(), state: z.enum(['DISABLED', 'BLOCKED', 'READY']), blockers: z.array(z.string()) }).strict()
  .refine(value => value.enabled === (value.state === 'READY') && (!value.enabled || value.blockers.length === 0));
export const whatsappControlSchema = z.object({ schemaVersion: z.literal(1), revision: z.number().int().nonnegative(), requested: whatsappRequestedSchema,
  effective: z.object({ invoice: usageState, paymentReceipt: usageState, orderReady: usageState, deliveryDispatch: usageState, cashClose: usageState, sofia: usageState }).strict(),
}).strict();
export type WhatsappControl = z.infer<typeof whatsappControlSchema>;


/** User-facing projection: never infer provider delivery from permission or selection. */
export function whatsappUsagePresentation(usage: WhatsappUsageKey, state: WhatsappControl['effective'][WhatsappUsageKey], requested: boolean, dirty: boolean): {
  label: string; description: string; tone: 'neutral' | 'warning' | 'success';
} {
  const result = (label: string, description: string, tone: 'neutral' | 'warning' | 'success' = 'warning') => ({ label, description, tone });
  if (dirty) return result('Sin guardar', requested ? 'Guarda los cambios para habilitar este servicio.' : 'Guarda los cambios para deshabilitar este servicio.');
  if (!requested || state.state === 'DISABLED') return result('Desactivado', 'Este uso está desactivado.', 'neutral');
  if (state.state === 'READY' && state.enabled && !state.blockers.length) return result('Disponible', usage === 'cashClose' ? 'Cierre disponible para el grupo verificado.' : usage === 'sofia' ? 'Agente habilitado.' : 'Disponible para operaciones autorizadas.', 'success');
  const b = state.blockers;
  if (b.includes('CHANNEL_DISABLED')) return result('Canal desactivado', 'Habilita el canal de WhatsApp.');
  if (b.includes('CHANNEL_PAUSED')) return result('Canal pausado', 'Reanuda el canal de WhatsApp.');
  if (b.includes('WHATSAPP_CONNECTION_REQUIRED') || b.includes('WHATSAPP_VERIFIED_BINDING_REQUIRED')) return result('Conexión requerida', 'Conecta y verifica la cuenta de WhatsApp.');
  if (b.includes('CASH_CLOSE_GROUP_SELECTION_REQUIRED')) return result('Elige un grupo', 'Selecciona el grupo que recibirá los cierres de caja.');
  if (b.includes('CASH_CLOSE_GROUP_MEMBERSHIP_REQUIRED')) return result('Verifica el grupo', 'Selecciona y confirma el grupo de cierres de la cuenta conectada.');
  if (b.includes('CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE') || b.includes('CASH_CLOSE_TRANSPORT_UNAVAILABLE') || b.includes('NOTIFICATION_PRODUCER_NOT_CONNECTED')) return result('Envío no disponible', 'El envío de este documento aún no está habilitado.');
  if (b.includes('SOFIA_ACTIVATION_REQUIRED')) return result('Agente desactivado', 'El asistente está desactivado.');
  if (b.includes('NOTIFICATION_OUTBOX_WORKER_DISABLED')) return result('Procesador detenido', 'El procesador de mensajes está desactivado.');
  if (b.includes('TRANSACTIONAL_GROUP_BINDING_INVALID')) return result('Grupo sin permiso', 'La autorización no corresponde al grupo seleccionado.');
  if (b.includes('TRANSACTIONAL_GRANT_TIME_INVALID')) return result('Permiso no vigente', 'Renueva la autorización de envío.');
  if (b.includes('TRANSACTIONAL_QUOTA_EXHAUSTED')) return result('Límite alcanzado', 'Se agotó el cupo autorizado de mensajes.');
  if (b.includes('OWNER_AUTHORIZATION_EVIDENCE_REQUIRED') || b.some(v => v.startsWith('TRANSACTIONAL_'))) return result('Autorización requerida', 'El servicio está pendiente de autorización de envío.');
  return result('No disponible', 'No se pudo confirmar que este uso esté disponible.');
}
