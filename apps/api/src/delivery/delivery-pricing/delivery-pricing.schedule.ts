import type { DeliveryScheduleMode } from './delivery-pricing.types';

const bogotaClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Bogota', weekday: 'short', hour: '2-digit', hourCycle: 'h23',
});

/** Preserve the tariff's whole-hour boundaries, independently of the server's host timezone. */
export function resolveBogotaScheduleMode(instant: Date): DeliveryScheduleMode {
  const parts = bogotaClock.formatToParts(instant);
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  const day = parts.find(part => part.type === 'weekday')?.value;
  if (!day || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error('Cannot resolve the Bogota delivery schedule.');
  }
  if (hour >= 21 || hour < 6) return 'NIGHT';
  if ((day === 'Sat' || day === 'Sun') && hour >= 18 && hour <= 21) return 'WEEKEND_PEAK';
  if ((hour >= 12 && hour <= 14) || (hour >= 18 && hour <= 20)) return 'PEAK';
  return 'NORMAL';
}
