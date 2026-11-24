const CODE_LABELS: Record<string, string> = {
  SAFETY_GUARD_BLOCKED: 'Respuesta detenida por seguridad',
  LOW_CONFIDENCE: 'Respuesta que requiere revisión',
  UNKNOWN_PRODUCT: 'Producto sin identificar',
  UNKNOWN_PRICE: 'Precio sin verificar',
  INVENTED_PROMOTION: 'Promoción no autorizada',
  MAXI_FAMILY_COPY_RISK: 'Descripción del combo por corregir',
  PAYMENT_SENSITIVE: 'Consulta de pago que requiere revisión',
  PAID_CLAIM_BLOCKED: 'Confirmación de pago no autorizada',
  CASH_OR_NEQUI_VERIFICATION_REQUIRED: 'Pago pendiente de verificación operativa',
  CUSTOMER_COMPLAINT: 'Reclamo del cliente',
  CUSTOMER_ANGRY: 'Cliente inconforme',
  HUMAN_REQUESTED: 'Cliente solicita atención personal',
  HUMAN_TAKEN: 'Conversación atendida por una persona',
  SOFIA_PAUSED: 'Asistente en pausa',
  OUTSIDE_SCOPE: 'Solicitud fuera del alcance permitido',
  MEMORY_UNCERTAIN: 'Información del cliente por verificar',
  ADDRESS_MISSING: 'Falta la dirección',
  CUSTOMER_NAME_MISSING: 'Falta el nombre del cliente',
  ORDER_CONFIRMATION_MISSING: 'Falta confirmar el pedido',
  ORDER_TOO_COMPLEX: 'Pedido que requiere atención personal',
  RATE_LIMIT_RISK: 'Límite de actividad alcanzado',
  OUTSIDE_HOURS: 'Fuera del horario de atención',
  QR_NOT_READY: 'WhatsApp no está listo',
  DEEPSEEK_NOT_READY: 'Asistente de respuestas no disponible',
  SECRET_ROTATION_PENDING: 'Acceso del servicio pendiente de revisión',
  AUTO_SAFE_DISABLED: 'Respuestas automáticas deshabilitadas',
  SANDBOX_ONLY: 'Solo disponible en pruebas',
  PASS_ALL_RULES: 'Revisión de reglas aprobada',
  SOFIA_COMMAND_POLICY_BLOCKED: 'Acción bloqueada por los controles de seguridad',
  SOFIA_COMMAND_APPROVAL_INVALID: 'La aprobación no es válida para esta acción',
  SOFIA_COMMAND_APPROVAL_REQUIRED: 'Se requiere aprobación',
  SOFIA_COMMAND_EXPIRED: 'La solicitud venció',
  SOFIA_COMMAND_ACTOR_CONFLICT: 'El responsable no coincide con la solicitud',
  SOFIA_COMMAND_SOURCE_CONFLICT: 'El origen no coincide con la solicitud',
  SOFIA_COMMAND_TARGET_CONFLICT: 'El registro de destino cambió',
  SOFIA_COMMAND_PAYLOAD_CONFLICT: 'El contenido de la solicitud cambió',
  SOFIA_COMMAND_IDEMPOTENCY_CONFLICT: 'Ya existe una solicitud con datos diferentes',
  SOFIA_COMMAND_ALREADY_RUNNING: 'La acción ya está en proceso',
  SOFIA_COMMAND_NOT_RETRYABLE: 'No se permite repetir esta acción',
  SOFIA_COMMAND_DEPENDENCY_UNAVAILABLE: 'Servicio necesario no disponible',
  SOFIA_COMMAND_UNKNOWN_RESULT: 'Resultado sin confirmar',
  UNKNOWN_RESULT: 'Resultado sin confirmar',
  CASE_VERSION_CONFLICT: 'El caso cambió; actualiza antes de continuar',
  CASE_STATUS_CONFLICT: 'El estado del caso cambió; actualiza antes de continuar',
  CASE_IDEMPOTENCY_CONFLICT: 'La solicitud del caso no coincide con la registrada',
  CASE_NOT_FOUND: 'El caso ya no está disponible',
  CUSTOMER_SERVICE_CASE_TRANSITION_BLOCKED: 'Este cambio de estado no está permitido',
  CUSTOMER_SERVICE_CASE_INPUT_INVALID: 'Revisa los datos del cambio solicitado',
  CUSTOMER_SERVICE_CASE_ACTOR_REQUIRED: 'Identifica al responsable antes de continuar',
};

export function operationCodeLabel(code: string): string {
  return (Object.hasOwn(CODE_LABELS, code) ? CODE_LABELS[code] : undefined) ?? 'Detalle disponible en el registro técnico';
}

export function operationSourceLabel(source: string): string {
  const labels: Record<string, string> = {
    WHATSAPP: 'WhatsApp', whatsapp: 'WhatsApp', qr_gateway: 'WhatsApp QR',
    POS: 'Punto de venta', ADMIN: 'Administración', SYSTEM: 'Sistema',
    SOFIA: 'SOFIA', USER: 'Operador', INTERNAL: 'Interno',
    NOTIFICATION_DISPATCH: 'Avisos al cliente',
  };
  return (Object.hasOwn(labels, source) ? labels[source] : undefined) ?? 'Origen registrado';
}

export function caseEventLabel(action: string): string {
  const labels: Record<string, string> = {
    CASE_OPENED: 'Caso abierto', HUMAN_REVIEW_REQUIRED: 'Atención personal solicitada',
    HUMAN_TAKEOVER: 'Atención asumida', CASE_RESOLVED: 'Caso resuelto', CASE_CLOSED: 'Caso cerrado',
  };
  return (Object.hasOwn(labels, action) ? labels[action] : undefined) ?? 'Actualización del caso';
}

export function operationErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'status' in error) {
    if (error.status === 401) return 'La sesión venció. Inicia sesión antes de continuar.';
    if (error.status === 403) return 'No tienes permisos para realizar esta acción.';
  }
  if (error instanceof Error && Object.hasOwn(CODE_LABELS, error.message)) return operationCodeLabel(error.message);
  if (error && typeof error === 'object' && 'status' in error && error.status === 409) {
    return 'La solicitud cambió o está bloqueada. Actualiza y revisa su estado antes de continuar.';
  }
  return 'No se pudo confirmar la acción. Revisa el estado antes de volver a intentarlo.';
}

// Match the case service's audit identifiers; never infer a resolution or financial effect.
export function isCaseAuditCode(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,199}$/.test(value);
}
