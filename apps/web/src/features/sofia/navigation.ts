/**
 * Arquitectura de información de la Torre de Control SOFIA + CRM.
 *
 * Una entrada SOFIA con dos áreas funcionales:
 * - Torre de Control (`/sofia`): mando, control, validación y verificación
 *   del comportamiento/tasa de éxito del agente SOFIA. Nunca aloja
 *   registros de negocio (pedidos/pagos/domicilios) — esos viven en POS,
 *   Domicilios y Caja como siempre.
 * - CRM (`/sofia/crm`): relación comercial con el cliente — pipeline de
 *   leads, tareas, notas, segmentos, campañas (envío bloqueado por diseño).
 */

export type SofiaNavSection = {
  key: string;
  label: string;
  href: string;
  description: string;
};

export const SOFIA_CONTROL_TOWER_SECTIONS: SofiaNavSection[] = [
  {
    key: 'overview',
    label: 'Resumen',
    href: '/sofia',
    description: 'Estado del canal, atención pendiente y actividad del día.',
  },
  {
    key: 'conversations',
    label: 'Conversaciones',
    href: '/sofia/conversations',
    description: 'Bandeja de conversaciones y atención del equipo.',
  },
  {
    key: 'crm',
    label: 'Clientes',
    href: '/sofia/crm',
    description: 'Clientes, oportunidades y seguimientos del equipo.',
  },
  {
    key: 'whatsapp-qr',
    label: 'WhatsApp',
    href: '/sofia/whatsapp-qr',
    description: 'Vinculación y estado de la cuenta de WhatsApp.',
  },
  {
    key: 'safety',
    label: 'Controles',
    href: '/sofia/safety',
    description: 'Permisos operativos, pausas y registro de cambios.',
  },
];

export const SOFIA_CRM_SECTIONS: SofiaNavSection[] = [
  {
    key: 'overview',
    label: 'Resumen',
    href: '/sofia/crm',
    description: 'Clientes, oportunidades y seguimientos pendientes.',
  },
  {
    key: 'customers',
    label: 'Directorio',
    href: '/sofia/crm/customers',
    description: 'Directorio de clientes y sus relaciones comerciales.',
  },
  {
    key: 'pipeline',
    label: 'Oportunidades',
    href: '/sofia/crm/pipeline',
    description: 'Oportunidades comerciales organizadas por etapa.',
  },
  {
    key: 'segments',
    label: 'Segmentos',
    href: '/sofia/crm/segments',
    description: 'Segmentos de clientes y su membresía.',
  },
  {
    key: 'campaigns',
    label: 'Campañas',
    href: '/sofia/crm/campaigns',
    description: 'Planificación de comunicaciones por segmento.',
  },
  {
    key: 'tasks',
    label: 'Tareas',
    href: '/sofia/crm/tasks',
    description: 'Tareas y seguimientos vinculados a leads, clientes o casos.',
  },
];

export type SofiaCustomer360SectionKey =
  | 'identity'
  | 'consents'
  | 'tags'
  | 'segments'
  | 'activity'
  | 'lead'
  | 'tasks'
  | 'notes'
  | 'cases';

export type SofiaCustomer360Section = {
  key: SofiaCustomer360SectionKey;
  label: string;
  description: string;
};

export const SOFIA_CUSTOMER_360_SECTIONS: SofiaCustomer360Section[] = [
  { key: 'identity', label: 'Datos del cliente', description: 'Información de contacto protegida y fechas de registro.' },
  { key: 'tags', label: 'Etiquetas', description: 'Etiquetas asignadas al cliente.' },
  { key: 'segments', label: 'Segmentos', description: 'Segmentos a los que pertenece el cliente.' },
  { key: 'consents', label: 'Consentimientos', description: 'Consentimientos de contacto por canal y propósito, con evidencia.' },
  { key: 'activity', label: 'Actividad', description: 'Historial de interacciones del cliente.' },
  { key: 'lead', label: 'Oportunidades', description: 'Oportunidades comerciales del cliente.' },
  { key: 'tasks', label: 'Tareas', description: 'Tareas de seguimiento vinculadas a este cliente.' },
  { key: 'notes', label: 'Notas', description: 'Notas internas del equipo sobre este cliente.' },
  { key: 'cases', label: 'Casos', description: 'Casos de atención del cliente.' },
];

export function findActiveSection(sections: SofiaNavSection[], pathname: string) {
  // Prefer the most specific route without mutating the shared navigation list.
  return sections.filter(
    (section) => pathname === section.href || (section.href !== '/sofia' && pathname.startsWith(`${section.href}/`)),
  ).sort((a, b) => b.href.length - a.href.length)[0];
}
