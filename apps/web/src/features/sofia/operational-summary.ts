export function operationalControlState(state: { globalPaused: boolean; killSwitchActive: boolean }) {
  if (state.killSwitchActive) return { label: 'Detención de emergencia', tone: 'blocked' as const };
  if (state.globalPaused) return { label: 'Operación pausada', tone: 'warning' as const };
  return { label: 'Supervisión habilitada', tone: 'read_only' as const };
}

const REASONS: Readonly<Record<string, string>> = {
  PAYMENT_SENSITIVE: 'Consulta sobre pagos',
  PAID_CLAIM_BLOCKED: 'Pago sin confirmación',
  UNKNOWN_RESULT: 'Resultado pendiente de confirmar',
  UNKNOWN_PRODUCT: 'Producto por confirmar',
  UNKNOWN_PRICE: 'Precio por confirmar',
  HUMAN_REQUIRED: 'Atención del equipo',
  CONSENT_REQUIRED: 'Restricción histórica de contacto',
  CONSENT_MISSING: 'Restricción histórica de contacto',
  HANDOFF_REQUIRED: 'Atención del equipo',
  GLOBAL_PAUSED: 'Operación pausada',
  KILL_SWITCH_ACTIVE: 'Detención de emergencia',
  REAL_SEND_DISABLED: 'Envío de mensajes deshabilitado',
  ALLOWLIST_BLOCKED: 'Destinatario no autorizado',
  ALLOWLIST_NOT_CONFIGURED: 'Destinatarios por configurar',
  MAXI_FAMILY_COPY_RISK: 'Descripción del combo por revisar',
  INVENTED_PROMOTION: 'Promoción no autorizada',
  MEDIA_WITHOUT_TRANSCRIPT: 'Archivo pendiente de revisión',
};

export function operationalReasonLabel(value: unknown): string {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(REASONS, value)
    ? REASONS[value]!
    : 'Requiere revisión';
}
