import { z } from 'zod';
import { deliveryPricingConfig } from './delivery-pricing.config';

export const DELIVERY_TARIFF_KEY = 'delivery.tariff-policy';
const money = z.number().int().min(0).max(1000000);
const policySchema = z.object({
  baseFare: money, minFare: money, maxAutoFare: money,
  includedKm: z.number().min(0).max(deliveryPricingConfig.maxAutoDistanceKm),
  pricePerExtraKm: money,
  includedMinutes: z.number().int().min(0).max(deliveryPricingConfig.maxAutoDurationMinutes),
  timeBlockMinutes: z.number().int().min(1).max(60),
  pricePerExtraTimeBlock: money,
  roundTo: z.number().int().min(1).max(10000),
  localFees: z.object({ condados: money, alborada: money }).strict(),
  weatherSurcharge: z.object({ NONE: money, LIGHT: money, MODERATE: money, HEAVY: money, UNKNOWN: money }).strict(),
  scheduleSurcharge: z.object({ NORMAL: money, PEAK: money, NIGHT: money, WEEKEND_PEAK: money }).strict(),
  logisticsSurcharge: z.object({ NEAR: money, MEDIUM: money, FAR: money }).strict(),
  subtotalBenefit: z.array(z.object({ minSubtotal: money, discount: money }).strict()).length(2),
}).strict().superRefine((v, ctx) => {
  if (v.minFare > v.maxAutoFare || v.baseFare > v.maxAutoFare ||
      v.localFees.condados > v.maxAutoFare || v.localFees.alborada > v.maxAutoFare ||
      (v.subtotalBenefit.length === 2 && v.subtotalBenefit[0]!.minSubtotal <= v.subtotalBenefit[1]!.minSubtotal) ||
      v.subtotalBenefit.some(x => x.discount > x.minSubtotal)) {
    ctx.addIssue({ code: 'custom', message: 'Tarifas y descuentos incoherentes' });
  }
});
const revision = z.number().int().min(0).max(1000000000);
const storedSchema = z.object({ revision: revision.min(1), policy: policySchema }).strict();
export const tariffUpdateSchema = z.object({ expectedRevision: revision, policy: policySchema }).strict();
export type DeliveryTariffPolicy = z.infer<typeof policySchema>;
export type DeliveryTariffSnapshot = { revision: number; policy: DeliveryTariffPolicy };
export function defaultDeliveryTariffPolicy(): DeliveryTariffPolicy {
  const c = deliveryPricingConfig;
  return policySchema.parse({
    baseFare: c.baseFare, minFare: c.minFare, maxAutoFare: c.maxAutoFare,
    includedKm: c.includedKm, pricePerExtraKm: c.pricePerExtraKm,
    includedMinutes: c.includedMinutes, timeBlockMinutes: c.timeBlockMinutes,
    pricePerExtraTimeBlock: c.pricePerExtraTimeBlock, roundTo: c.roundTo,
    localFees: { condados: 0, alborada: 0 },
    weatherSurcharge: c.weatherSurcharge, scheduleSurcharge: c.scheduleSurcharge,
    logisticsSurcharge: { NEAR: c.logisticsSurcharge.NEAR, MEDIUM: c.logisticsSurcharge.MEDIUM, FAR: c.logisticsSurcharge.FAR },
    subtotalBenefit: c.subtotalBenefit,
  });
}
// Absence is the historical default; an existing invalid record is never silently reset.
export function resolveDeliveryTariffSnapshot(row: { value: unknown } | null): DeliveryTariffSnapshot {
  return row === null ? { revision: 0, policy: defaultDeliveryTariffPolicy() } : storedSchema.parse(row.value);
}
export function engineConfig(policy: DeliveryTariffPolicy) {
  return { ...deliveryPricingConfig, ...policy,
    logisticsSurcharge: { ...deliveryPricingConfig.logisticsSurcharge, ...policy.logisticsSurcharge } };
}
