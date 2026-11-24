const QR_BLOCKER_LABEL: Record<string, string> = {
  REAL_SEND_DISABLED: 'El envío de mensajes está bloqueado.',
  AUTO_SAFE_PRODUCTION_DISABLED: 'La atención automática está desactivada.',
  DEEPSEEK_REAL_DISABLED: 'El análisis con inteligencia artificial de este canal está desactivado.',
};

/** `SofiaQrStatus.warnings` — strings fijos devueltos por `getStatus()` en el QR Gateway. */
const QR_WARNING_LABEL: Record<string, string> = {
  'F8B: adapter real Baileys activo en receive_only.':
    'La conexión de WhatsApp está iniciada. Solo permite recibir mensajes.',
  'F8B: adapter real pendiente de iniciar; no hay QR/CONNECTED sin socket Baileys vivo.':
    'La conexión no está iniciada. Usa Conectar para solicitar la vinculación.',
  'El envío real permanece bloqueado.': 'El envío real de mensajes permanece bloqueado.',
  'Escanea el QR con WhatsApp Business para conectar.':
    'Escanea el código QR con WhatsApp Business para conectar el canal.',
};

/** Traduce un blocker o warning crudo del QR Gateway a copy profesional en español. */
export function translateQrBlockerOrWarning(raw: string): string {
  return QR_BLOCKER_LABEL[raw] ?? QR_WARNING_LABEL[raw] ?? 'Hay una condición del canal sin identificar. Requiere revisión.';
}

const CHECK_LABEL: Record<string, string> = {
  prompt_active: 'Instrucciones de atención', catalog_active: 'Catálogo comercial',
  memory_active: 'Historial de conversaciones', safetyguard_active: 'Protección de mensajes',
  auto_safe_sandbox: 'Evaluación de atención automática', kill_switch: 'Parada de emergencia',
  secret_rotation: 'Renovación de credenciales', qr_gateway_architecture: 'Servicio de vinculación',
  qr_receive_only: 'Recepción de WhatsApp', qr_gateway_real_send: 'Envío de WhatsApp',
  qr_gateway_real: 'Uso de WhatsApp con clientes', deepseek_real: 'Análisis con inteligencia artificial',
  whatsapp_real: 'Envío de mensajes', maxi_family_protected: 'Regla del combo Maxy Family',
  whatsapp_no_paid: 'Protección de pagos', checkout_cash_stock_regression: 'Revisión de ventas, caja e inventario',
};

export function readinessItemLabel(checklist: { key: string; label: string }[], key: string): string {
  return CHECK_LABEL[key] ?? (checklist.some((item) => item.key === key)
    ? 'Control adicional pendiente de revisión' : 'Control sin identificar. Requiere revisión.');
}

const STATUS_LABEL: Record<string, string> = {
  PASS: 'Verificado', WARNING: 'Requiere revisión', BLOCKED: 'Bloqueado',
  PENDING: 'Pendiente', COMPLETE: 'Completa', IN_PROGRESS: 'En revisión',
  OPEN: 'Abierta', ACKNOWLEDGED: 'En revisión', RESOLVED: 'Resuelta',
  INFO: 'Información', CRITICAL: 'Crítica',
  SUPERVISED_PREPRODUCTION: 'Operación supervisada', F3_GOVERNANCE_ONLY: 'Operación supervisada',
  KILL_SWITCH: 'Parada de emergencia', PAUSE: 'Pausa global', PRODUCTION: 'Uso con clientes',
  AUTO_SAFE: 'Atención automática', AUTO_REPLY: 'Respuesta automática', REAL_SEND: 'Envío de mensajes',
  AUTO_SAFE_DECISION: 'Revisión de atención automática', COMMERCIAL_RULE: 'Regla comercial', GOVERNANCE: 'Cambio de control',
  SOFIA_GLOBAL_PAUSED: 'SOFIA pausada', SOFIA_GLOBAL_RESUMED: 'SOFIA reanudada',
  SOFIA_KILL_SWITCH_ACTIVATED: 'Parada de emergencia activada', SOFIA_KILL_SWITCH_DEACTIVATED: 'Parada de emergencia desactivada',
};
export function operationalStatusLabel(value: string): string {
  return STATUS_LABEL[value] ?? 'Estado sin identificar. Requiere revisión.';
}

const TEXT_LABEL: Record<string, string> = {
  SofiaGlobalControl: 'Control de pausa y parada de emergencia',
  SofiaGovernance: 'Control de la operación',
  'WhatsApp QR está bloqueado por gobernanza operativa.': 'La conexión de WhatsApp está bloqueada por los controles de operación.',
  'WhatsApp Business conectado en receive-only.': 'WhatsApp Business está conectado. Solo recepción de mensajes.',
  'QR real de WhatsApp disponible para escanear.': 'Escanea el código QR con WhatsApp para vincular el canal.',
  'Esperando QR real de WhatsApp.': 'Preparando el código QR de vinculación.',
  'La sesión QR no puede escribirse. Revisa permisos del storage.': 'No se pudo guardar la sesión de WhatsApp. Solicita revisión del acceso al almacenamiento.',
  'Adapter real falló. Revisa logs backend sanitizados.': 'La conexión de WhatsApp falló. Solicita una revisión antes de volver a intentar.',
  'Sesión cerrada. Genera un nuevo QR real.': 'La sesión está cerrada. Usa Conectar para volver a vincular WhatsApp.',
  'Adapter real no disponible. No se generó QR de WhatsApp.': 'La conexión no está iniciada. Todavía no hay un código QR disponible.',
  QR_SESSION_STORAGE_NOT_WRITABLE: 'No se pudo guardar la sesión. Solicita una revisión del acceso al almacenamiento.',
  QR_SESSION_FENCE_LOST: 'Esta sesión dejó de estar bajo el control de esta conexión. No vuelvas a intentar hasta revisar el canal.',
  WHATSAPP_VERIFIED_BINDING_MISSING: 'Falta validar la identidad de la cuenta de WhatsApp.',
  WHATSAPP_DISCOVERY_IDENTITY_INCOMPLETE: 'No se pudo completar la captura de identidad. La cuenta sigue pendiente de validación.',
  CONNECTION_CLOSED: 'La conexión se cerró.',
  RECONNECT_ATTEMPTS_EXHAUSTED: 'Se agotaron los intentos de reconexión. Solicita una revisión.',
  RECONNECT_DISABLED: 'La reconexión automática está desactivada.',
  REAL_ADAPTER_BOOTSTRAP_FAILED: 'No se pudo iniciar la conexión de WhatsApp. Solicita una revisión.',
  'Prompt maestro versionado activo.': 'Las instrucciones de atención están disponibles.',
  'Catálogo comercial canónico disponible.': 'El catálogo comercial está disponible.',
  'Memoria por cliente/conversación disponible.': 'El historial de conversaciones está disponible.',
  'SafetyGuard está integrado en SofiaAgentService.': 'La protección de mensajes está incorporada.',
  'Auto Safe Engine registra decisiones auditables.': 'Las decisiones de atención automática quedan registradas.',
  'QR Gateway dedicado disponible para receive_only.': 'El servicio de vinculación está disponible para recibir mensajes.',
  'QR Gateway dedicado no está listo.': 'El servicio de vinculación no está listo.',
  'Inbound controlado receive_only disponible.': 'La recepción supervisada está disponible.',
  'Inbound receive_only no está disponible.': 'La recepción de mensajes no está disponible.',
  'Envío real bloqueado en F4.': 'El envío real de mensajes está bloqueado.',
  'Envío real bloqueado en F3.': 'El envío real de mensajes está bloqueado.',
  'Producción QR sigue bloqueada hasta rotación externa y fase piloto.': 'El uso con clientes sigue bloqueado hasta renovar credenciales y completar la prueba controlada.',
  'DeepSeek real configurado.': 'El servicio de análisis está configurado.',
  'DeepSeek real permanece desactivado en F3.': 'El servicio de análisis está desactivado.',
  'IA/WhatsApp no tienen permiso para marcar pagos como PAID.': 'WhatsApp y la inteligencia artificial no pueden marcar pagos como pagados.',
  'Gate de regresión documentado por fases previas.': 'Revisión registrada en una etapa anterior.',
  'Bloqueo esperado en F3': 'Control pendiente; la operación continúa bloqueada.',
  'Completar rotación externa y fases QR/DeepSeek/auto_safe real antes de producción.': 'Completar la renovación de credenciales y las revisiones de conexión, análisis y atención automática antes del uso con clientes.',
  NONE: 'No hay una acción adicional indicada.',
};
export function operationalText(value: string): string {
  return TEXT_LABEL[value] ?? (/^[A-Z0-9_ ,:-]+$/.test(value)
    ? 'Información sin identificar. Requiere revisión.' : value);
}
