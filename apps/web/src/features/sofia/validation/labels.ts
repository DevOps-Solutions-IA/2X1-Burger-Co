import {
  Bot,
  ClipboardList,
  CreditCard,
  LifeBuoy,
  MessageSquare,
  PackageMinus,
  Receipt,
  ShieldCheck,
  Truck,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { SofiaStatusTone } from '@/components/sofia';
import type { SecureCommandStatus, SecureCommandType } from '@/features/sofia/contracts';

/* ------------------------------------------------------------------ */
/*  Comandos gobernados (SecureCommand)                                */
/* ------------------------------------------------------------------ */

export const SECURE_COMMAND_STATUS_LABEL: Record<SecureCommandStatus, string> = {
  RECEIVED: 'Recibido',
  VALIDATED: 'Validado',
  APPROVAL_REQUIRED: 'Pendiente de aprobación',
  APPROVED: 'Aprobado',
  CLAIMED: 'En proceso',
  EXECUTING: 'Ejecutando',
  SUCCEEDED: 'Completado',
  FAILED: 'Falló',
  REJECTED: 'Rechazado',
  EXPIRED: 'Expirado',
};

export const SECURE_COMMAND_TYPE_LABEL: Record<SecureCommandType, string> = {
  SOFIA_INTERNAL_VALIDATE: 'Validación interna',
  SOFIA_CREATE_ORDER: 'Crear pedido',
  SOFIA_SEND_WHATSAPP: 'Enviar WhatsApp',
  SOFIA_MARK_PAYMENT: 'Marcar pago',
  SOFIA_DEDUCT_STOCK: 'Descontar stock',
  SOFIA_MUTATE_CASH: 'Mover caja',
  SOFIA_CREATE_SALE: 'Crear venta',
  SOFIA_ASSIGN_DELIVERY: 'Asignar domicilio',
  SOFIA_CUSTOMER_AUTO_RESPONSE: 'Respuesta automática al cliente',
};

/** Icono consistente por tipo de comando — misma iconografía en fila y detalle. */
export const SECURE_COMMAND_TYPE_ICON: Record<SecureCommandType, LucideIcon> = {
  SOFIA_INTERNAL_VALIDATE: ShieldCheck,
  SOFIA_CREATE_ORDER: ClipboardList,
  SOFIA_SEND_WHATSAPP: MessageSquare,
  SOFIA_MARK_PAYMENT: CreditCard,
  SOFIA_DEDUCT_STOCK: PackageMinus,
  SOFIA_MUTATE_CASH: Wallet,
  SOFIA_CREATE_SALE: Receipt,
  SOFIA_ASSIGN_DELIVERY: Truck,
  SOFIA_CUSTOMER_AUTO_RESPONSE: Bot,
};

export function secureCommandTypeIcon(commandType: string): LucideIcon {
  return SECURE_COMMAND_TYPE_ICON[commandType as SecureCommandType] ?? ShieldCheck;
}

export function isSecureCommandActionable(status: SecureCommandStatus): boolean {
  return status === 'APPROVAL_REQUIRED';
}

export function secureCommandTypeLabel(commandType: string): string {
  return Object.hasOwn(SECURE_COMMAND_TYPE_LABEL, commandType) ? SECURE_COMMAND_TYPE_LABEL[commandType as SecureCommandType] : 'Acción por revisar';
}

export function secureCommandStatusLabel(status: string): string {
  return Object.hasOwn(SECURE_COMMAND_STATUS_LABEL, status) ? SECURE_COMMAND_STATUS_LABEL[status as SecureCommandStatus] : 'Estado no reconocido';
}

/* ------------------------------------------------------------------ */
/*  Casos de servicio al cliente (escalaciones de SOFIA)                */
/* ------------------------------------------------------------------ */

export type SofiaCustomerServiceCaseStatus = 'OPEN' | 'HUMAN_REQUIRED' | 'HUMAN_TAKEN' | 'RESOLVED' | 'CLOSED';

export const CASE_STATUS_LABEL: Record<SofiaCustomerServiceCaseStatus, string> = {
  OPEN: 'Abierto',
  HUMAN_REQUIRED: 'Pendiente de atención',
  HUMAN_TAKEN: 'En atención',
  RESOLVED: 'Resuelto',
  CLOSED: 'Cerrado',
};

/** Icono único de escalación de servicio al cliente — la categoría es texto libre del backend. */
export const CASE_ICON: LucideIcon = LifeBuoy;

/** Máquina de estados lineal real del backend: solo el siguiente estado es válido, nunca se salta. */
const CASE_STATUS_ORDER: SofiaCustomerServiceCaseStatus[] = [
  'OPEN',
  'HUMAN_REQUIRED',
  'HUMAN_TAKEN',
  'RESOLVED',
  'CLOSED',
];

export function caseStatusLabel(status: string): string {
  return Object.hasOwn(CASE_STATUS_LABEL, status) ? CASE_STATUS_LABEL[status as SofiaCustomerServiceCaseStatus] : 'Estado no reconocido';
}

export function toneFromCaseStatus(status: string): SofiaStatusTone {
  switch (status as SofiaCustomerServiceCaseStatus) {
    case 'OPEN':
      return 'pending';
    case 'HUMAN_REQUIRED':
      return 'human_required';
    case 'HUMAN_TAKEN':
      return 'warning';
    case 'RESOLVED':
      return 'success';
    case 'CLOSED':
      return 'read_only';
    default:
      return 'unknown';
  }
}

/** Único siguiente estado válido para un caso, o null si ya está en un estado terminal (CLOSED). */
export function nextCaseStatus(status: string): SofiaCustomerServiceCaseStatus | null {
  const index = CASE_STATUS_ORDER.indexOf(status as SofiaCustomerServiceCaseStatus);
  if (index === -1 || index === CASE_STATUS_ORDER.length - 1) {
    return null;
  }
  return CASE_STATUS_ORDER[index + 1] ?? null;
}

export const CASE_CATEGORY_LABEL: Record<string, string> = {
  LATE_ORDER: 'Pedido demorado', WRONG_ITEM: 'Producto incorrecto', MISSING_ITEM: 'Producto faltante',
  COLD_FOOD: 'Comida fría', QUALITY: 'Calidad del producto', PAYMENT_PROBLEM: 'Consulta sobre el pago',
  DELIVERY_PROBLEM: 'Problema con el domicilio', OTHER: 'Otra consulta',
};

export function formatCaseCategory(category: string): string {
  return (Object.hasOwn(CASE_CATEGORY_LABEL, category) ? CASE_CATEGORY_LABEL[category] : undefined) ?? 'Otra consulta';
}

/** Trunca un id de registro de negocio (POS/Domicilios/Caja) solo para referencia visual — nunca se embebe el objeto completo. */
export function truncateReferenceId(id: string): string {
  return id.length <= 8 ? id : `${id.slice(0, 8)}…`;
}

/**
 * Clases de "avatar" de icono coherentes con el tono de `StatusBadge`
 * (mismos pares borde/fondo/texto) para que la fila y el detalle usen
 * exactamente la misma semántica de color en toda la superficie.
 */
export const TONE_AVATAR_CLASS: Record<SofiaStatusTone, string> = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  blocked: 'border-red-200 bg-red-50 text-red-700',
  pending: 'border-sky-200 bg-sky-50 text-sky-700',
  unknown: 'border-orange-200 bg-orange-50 text-orange-800',
  failed: 'border-red-300 bg-red-100 text-red-800',
  human_required: 'border-amber-300 bg-amber-100 text-amber-800',
  read_only: 'border-stone-200 bg-stone-100 text-stone-600',
};
