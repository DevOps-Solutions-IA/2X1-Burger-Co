export function crmCount(query: { data: unknown; isLoading: boolean; isError: boolean }, count: number): string {
  if (query.isLoading) return 'Cargando…';
  return query.isError || !query.data ? 'No disponible' : count.toLocaleString('es-CO');
}

export function crmReasonCode(reason: string): string | null {
  const value = reason.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : null;
}

const STATUS_LABELS: Record<string, string> = {
  OPEN: 'Abierto', NEW: 'Nuevo', ACTIVE: 'Activo', QUALIFIED: 'Calificado',
  WON: 'Ganado', LOST: 'Perdido', ARCHIVED: 'Archivado', CANCELLED: 'Cancelado',
  IN_PROGRESS: 'En curso', COMPLETED: 'Completado', RESOLVED: 'Resuelto', CLOSED: 'Cerrado',
  PAID: 'Pagado', PENDING: 'Pendiente', FAILED: 'Fallido', BLOCKED: 'Bloqueado',
  UNKNOWN_RESULT: 'Pendiente de confirmar', HUMAN_REQUIRED: 'Requiere atención', HUMAN_TAKEN: 'En atención',
  DRAFT: 'Borrador', CONFIRMED: 'Confirmado', DELIVERED: 'Entregado', SENT: 'Enviado',
};
export function crmStatusLabel(value: string): string { return STATUS_LABELS[value] ?? 'Por revisar'; }

const CASE_LABELS: Record<string, string> = {
  LATE_ORDER: 'Demora en el pedido', WRONG_ITEM: 'Producto incorrecto', MISSING_ITEM: 'Producto faltante',
  COLD_FOOD: 'Temperatura del pedido', QUALITY: 'Calidad', PAYMENT_PROBLEM: 'Consulta de pago',
  DELIVERY_PROBLEM: 'Novedad de domicilio', OTHER: 'Otra consulta',
};
export function crmCaseLabel(value: string): string { return CASE_LABELS[value] ?? 'Caso de atención'; }

export function isCampaignSendBlocked(value: unknown, campaignId: string): boolean {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  return result.campaignId === campaignId && result.status === 'BLOCKED' && result.sent === false &&
    result.reason === 'BAILEYS_PROACTIVE_OUTREACH_DISABLED';
}
