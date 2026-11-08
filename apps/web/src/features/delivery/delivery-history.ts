import { canReadDeliveryWorkspace, type DeliveryActor } from './delivery-workspace';

export const DELIVERY_HISTORY_TIME_ZONE = 'America/Bogota';
export type DeliveryHistoryPeriod = { from: string; to: string };
export type DeliveryHistory = {
  items: Array<{ id: string; number: string; assignedRiderId: string; deliveryDeliveredAt: string; deliveryFee: string }>;
  total: number;
  page: number;
  pageSize: number;
  summary: { deliveredCount: number; deliveryFeeTotal: string };
  period: DeliveryHistoryPeriod & { timeZone: 'America/Bogota' };
};

export function formatDeliveryHistoryMoney(value: string) {
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.');
  const grouped = new Intl.NumberFormat('es-CO').format(BigInt(whole));
  const cents = fraction.replace(/0+$/, '');
  return `COP\u00a0${negative ? '-' : ''}${grouped}${cents ? `,${cents}` : ''}`;
}

export function canReadDeliveryHistory(actor: DeliveryActor | null | undefined) {
  return canReadDeliveryWorkspace(actor) && actor.roles.some(role => ['delivery', 'admin', 'supervisor'].includes(role));
}

export function deliveryHistoryToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: DELIVERY_HISTORY_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function deliveryHistoryPeriodError(period: DeliveryHistoryPeriod) {
  const valid = (date: string) => {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return false;
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  };
  if (!valid(period.from) || !valid(period.to)) return 'Selecciona fechas válidas.';
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000;
  if (days < 0) return 'La fecha inicial debe ser anterior o igual a la final.';
  return days >= 366 ? 'Selecciona un período de hasta 366 días.' : null;
}

export function isDeliveryHistory(value: unknown): value is DeliveryHistory {
  if (!value || typeof value !== 'object') return false;
  const data = value as DeliveryHistory;
  const money = (amount: unknown) => typeof amount === 'string' && /^-?\d+(?:\.\d{1,2})?$/.test(amount);
  return Number.isSafeInteger(data.total) && data.total >= 0 && Number.isSafeInteger(data.page) && data.page >= 1 &&
    Number.isInteger(data.pageSize) && data.pageSize >= 1 && data.pageSize <= 50 &&
    data.summary?.deliveredCount === data.total && money(data.summary.deliveryFeeTotal) &&
    data.period?.timeZone === DELIVERY_HISTORY_TIME_ZONE && !deliveryHistoryPeriodError(data.period) &&
    Array.isArray(data.items) && data.items.length <= data.pageSize && data.items.length <= data.total &&
    data.items.every(item => typeof item?.id === 'string' && Boolean(item.id) && typeof item.number === 'string' &&
      typeof item.assignedRiderId === 'string' && Boolean(item.assignedRiderId) && money(item.deliveryFee) &&
      typeof item.deliveryDeliveredAt === 'string' && Number.isFinite(Date.parse(item.deliveryDeliveredAt))) &&
    new Set(data.items.map(item => item.id)).size === data.items.length;
}
