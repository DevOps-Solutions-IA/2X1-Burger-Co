import type { DeliveryPricingEstimate } from './pos.types';

export type DeliveryAvailabilityInput = Readonly<Partial<Pick<DeliveryPricingEstimate,
  'pricingStatus' | 'canCheckout' | 'finalFee' | 'requiresManualQuote' | 'reasonCode' | 'warnings' | 'providerUsage' | 'providersUsed'
>>>;

export type DeliveryAvailability = Readonly<{
  kind: 'PENDING' | 'READY' | 'SETUP_REQUIRED' | 'PROVIDER_UNAVAILABLE' | 'ADDRESS_REQUIRED' | 'OUT_OF_COVERAGE' | 'REVIEW_REQUIRED';
  reasonCode: string;
  label: string;
  humanMessage: string;
  action: 'CONFIGURE' | 'CORRECT_ADDRESS' | 'RETRY' | 'REVIEW' | null;
  actionLabel: string | null;
  retryable: boolean;
  quoteAvailable: boolean;
}>;

const SETUP: Readonly<Record<string, readonly [string, string]>> = {
  ORIGIN_COORDINATES_MISSING: [
    'Falta configurar la ubicación del local para calcular el domicilio.',
    'Solicita configurar el origen del local.',
  ],
  EXTERNAL_PROVIDERS_DISABLED: [
    'Los proveedores de domicilio están deshabilitados en este entorno.',
    'Solicita revisar la configuración de domicilios.',
  ],
  PROVIDER_ACCESS_DENIED: [
    'El proveedor rechazó el acceso. Revisa la credencial, restricciones y permisos.',
    'Solicita revisar el acceso al proveedor.',
  ],
  PROVIDER_API_KEY_MISSING: [
    'Falta configurar la credencial del proveedor de domicilio.',
    'Solicita configurar la credencial por el canal seguro.',
  ],
};

const OUTAGES: Readonly<Record<string, string>> = {
  GEOCODING_UNAVAILABLE: 'El proveedor no pudo ubicar la dirección en este momento.',
  PROVIDER_TIMEOUT: 'El proveedor tardó demasiado en responder.',
  PROVIDER_RATE_LIMITED: 'El proveedor limitó temporalmente las consultas.',
  CACHE_UNAVAILABLE: 'No se pudo verificar la dirección seleccionada.',
  ROUTING_UNAVAILABLE: 'El proveedor no pudo calcular la ruta en este momento.',
  PROVIDER_UNAVAILABLE: 'El proveedor de domicilio no está disponible en este momento.',
  PROVIDER_CIRCUIT_OPEN: 'Las consultas al proveedor están suspendidas temporalmente por fallos.',
  PROVIDER_QUOTA_HARD_LIMIT: 'Se alcanzó el límite de consultas al proveedor de domicilio.',
  PROVIDER_USAGE_UNAVAILABLE: 'No se pudo verificar la disponibilidad de consultas del proveedor.',
  ERROR_RETRYABLE: 'No se pudo completar la cotización de domicilio en este momento.',
};

const ADDRESSES: Readonly<Record<string, string>> = {
  CATALOG_NEIGHBORHOOD_REQUIRED: 'Selecciona un barrio válido del tarifario.',
  CATALOG_FEE_CONFIRMATION_REQUIRED: 'Confirma el importe manual y el motivo si corresponde.',
  DESTINATION_MISSING: 'Completa la dirección de entrega para calcular el domicilio.',
  DESTINATION_COORDINATES_MISSING: 'La dirección no tiene una ubicación confiable para calcular la ruta.',
  DESTINATION_COORDINATES_LOW_CONFIDENCE: 'La ubicación de entrega necesita confirmación.',
  GEOCODING_NOT_FOUND: 'No se pudo ubicar la dirección de entrega.',
  GEOCODING_AMBIGUOUS: 'La dirección coincide con varios lugares y necesita más detalle.',
  LOCAL_ZONE_AMBIGUOUS: 'La referencia a la zona local es ambigua.',
  LOW_CONFIDENCE_ROUTE: 'La dirección o ruta no tiene confianza suficiente para cotizar.',
  NEEDS_ADDRESS_CORRECTION: 'La dirección necesita más detalle para calcular el domicilio.',
  INVALID_INPUT: 'Revisa los datos de la dirección de entrega.',
};

function code(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z_]{1,80}$/.test(value) ? value : null;
}

function warnings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(code).filter((item): item is string => item !== null) : [];
}

function blocked(
  kind: DeliveryAvailability['kind'], reasonCode: string, label: string, humanMessage: string,
  action: DeliveryAvailability['action'], actionLabel: string, retryable = false,
): DeliveryAvailability {
  return Object.freeze({ kind, reasonCode, label, humanMessage, action, actionLabel, retryable, quoteAvailable: false });
}

/** Presentation only: never calculates a fee, enables a provider or authorizes checkout. */
export function getDeliveryAvailability(input?: DeliveryAvailabilityInput | null): DeliveryAvailability {
  const status = code(input?.pricingStatus);
  const finalFee = input?.finalFee;
  const validFinalFee = typeof finalFee === 'number' && Number.isFinite(finalFee) && finalFee >= 0;
  const automaticQuote = input?.requiresManualQuote === false || input?.requiresManualQuote === undefined;
  if ((status === 'LOCAL_FREE' || status === 'AUTO_PRICED') && input?.canCheckout === true &&
    validFinalFee && (status !== 'LOCAL_FREE' || finalFee === 0) && automaticQuote) {
    return Object.freeze({
      kind: 'READY', reasonCode: status, quoteAvailable: true, retryable: false,
      label: status === 'LOCAL_FREE' ? 'Gratis' : 'Calculada',
      humanMessage: status === 'LOCAL_FREE' ? 'Zona local sin costo.' : 'Tarifa calculada por el sistema.',
      action: null, actionLabel: null,
    });
  }

  const codes = [code(input?.reasonCode), ...warnings(input?.warnings),
    ...warnings(input?.providerUsage?.warnings), ...warnings(input?.providersUsed?.warnings)];

  if (status === 'OUT_OF_COVERAGE' || codes.includes('OUT_OF_COVERAGE')) {
    return blocked('OUT_OF_COVERAGE', 'OUT_OF_COVERAGE', 'Sin cobertura',
      'La dirección está fuera de la cobertura automática de domicilios.', 'REVIEW',
      'Revisa la cobertura; no cobres una tarifa sin autorización.');
  }

  // A definitive local-zone ambiguity is actionable independently of origin
  // coordinates or external-provider setup. Preserve the server's block and
  // show the actual address correction, rather than masking it with a warning.
  if (status === 'NEEDS_ADDRESS_CORRECTION' && code(input?.reasonCode) === 'LOCAL_ZONE_AMBIGUOUS') {
    return blocked('ADDRESS_REQUIRED', 'LOCAL_ZONE_AMBIGUOUS', 'Revisar dirección',
      ADDRESSES.LOCAL_ZONE_AMBIGUOUS!, 'CORRECT_ADDRESS', 'Agrega ciudad, barrio y una referencia precisa.');
  }

  if (status === 'NEEDS_ADDRESS_CORRECTION' && ['CATALOG_NEIGHBORHOOD_REQUIRED', 'CATALOG_FEE_CONFIRMATION_REQUIRED'].includes(code(input?.reasonCode) ?? '')) {
    const reason = code(input?.reasonCode)!;
    return blocked('ADDRESS_REQUIRED', reason, 'Revisar tarifa', ADDRESSES[reason]!, 'CORRECT_ADDRESS', 'Confirma barrio y valor.');
  }

  // Setup evidence explains a generic outage; incidental warnings do not override an approved quote above.
  for (const reason of codes) {
    const setup = reason && Object.hasOwn(SETUP, reason) ? SETUP[reason] : undefined;
    if (reason && setup) {
      const [message, action] = setup;
      return blocked('SETUP_REQUIRED', reason, 'Configuración pendiente', message, 'CONFIGURE', action);
    }
  }
  for (const reason of [...codes, status]) {
    const message = reason && Object.hasOwn(OUTAGES, reason) ? OUTAGES[reason] : undefined;
    if (reason && message) {
      const quota = reason === 'PROVIDER_QUOTA_HARD_LIMIT';
      return blocked('PROVIDER_UNAVAILABLE', reason, 'Proveedor no disponible', message,
        quota ? 'REVIEW' : 'RETRY', quota ? 'Solicita revisar la cuota antes de volver a cotizar.'
          : 'Reintenta la cotización más tarde; no asumas una tarifa.', !quota);
    }
  }
  for (const reason of codes) {
    const message = reason && Object.hasOwn(ADDRESSES, reason) ? ADDRESSES[reason] : undefined;
    if (reason && message) {
      return blocked('ADDRESS_REQUIRED', reason, 'Revisar dirección', message,
        'CORRECT_ADDRESS', 'Agrega ciudad, barrio y una referencia precisa.');
    }
  }
  if (status === 'NEEDS_ADDRESS_CORRECTION' || status === 'INVALID_INPUT') {
    return blocked('ADDRESS_REQUIRED', status, 'Revisar dirección', ADDRESSES[status] ?? 'La dirección necesita más detalle para calcular el domicilio.',
      'CORRECT_ADDRESS', 'Agrega ciudad, barrio y una referencia precisa.');
  }
  if ((!input?.pricingStatus && !input?.reasonCode) || status === 'PENDING') {
    return blocked('PENDING', 'QUOTE_PENDING', 'Pendiente', 'Completa la dirección y solicita una cotización.',
      'CORRECT_ADDRESS', 'Completa los datos de entrega.');
  }
  return blocked('REVIEW_REQUIRED', 'QUOTE_NOT_APPROVED', 'Cotización pendiente de revisión',
    'No hay una cotización automática aprobada para este domicilio.', 'REVIEW',
    'Revisa el estado con un responsable antes de cobrar.');
}

/** Only fixed, operator-safe copy; never display raw upstream response data. */
export function getDeliverySearchIssue(rawWarnings: unknown, failed = false): string | null {
  const codes = warnings(rawWarnings);
  for (const reason of codes) {
    if (Object.hasOwn(SETUP, reason)) return SETUP[reason]![0];
  }
  for (const reason of codes) {
    if (Object.hasOwn(OUTAGES, reason)) return OUTAGES[reason]!;
  }
  return failed ? 'La búsqueda de direcciones no está disponible. Reintenta antes de cotizar.' : null;
}
