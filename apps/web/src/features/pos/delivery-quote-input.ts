import type { ActiveOrder, DeliveryPricingEstimate } from './pos.types';
import { toPosMoneyCents } from './pos.helpers';

/** Existing orders persist metadata before replacing items; price that same canonical snapshot. */
export function deliveryQuoteSubtotal(draftSubtotal: number, savedOrder?: Pick<ActiveOrder, 'items'> | null) {
  return savedOrder ? savedOrder.items.reduce((sum, line) => sum + toPosMoneyCents(Number(line.totalPrice)), 0) / 100 : draftSubtotal;
}

export function deliveryQuoteNeedsRefresh(error: unknown) {
  return error instanceof Error && (error.message.startsWith('La tarifa cambió.') ||
    error.message.startsWith('Selecciona de nuevo la dirección sugerida'));
}

export function savedDeliveryQuote(order: ActiveOrder): DeliveryPricingEstimate | null {
  if (!order.deliveryPricingStatus) return null;
  return {
    pricingStatus: order.deliveryPricingStatus,
    suggestedFee: order.deliveryFeeSuggested != null ? Number(order.deliveryFeeSuggested) : null,
    finalFee: Number(order.deliveryFee ?? 0),
    canCheckout: order.deliveryPricingStatus === 'LOCAL_FREE' || order.deliveryPricingStatus === 'AUTO_PRICED',
    requiresAddressCorrection: order.deliveryPricingStatus === 'NEEDS_ADDRESS_CORRECTION',
    reasonCode: order.deliveryPricingStatus,
    humanMessage: order.deliveryPricingStatus === 'LOCAL_FREE' ? 'Domicilio gratuito según la tarifa guardada.'
      : order.deliveryPricingStatus === 'AUTO_PRICED' ? 'Tarifa de domicilio guardada en la comanda.'
      : 'Corrige la dirección para calcular el domicilio.',
    requiresManualQuote: Boolean(order.deliveryRequiresManualQuote),
    confidence: (order.deliveryPricingConfidence as DeliveryPricingEstimate['confidence']) ?? 'LOW',
    zoneType: '', zoneLabel: order.deliveryZoneLabel,
    distanceKm: order.deliveryDistanceKm != null ? Number(order.deliveryDistanceKm) : null,
    durationMinutes: null, weather: { rainIntensity: 'UNKNOWN', surcharge: 0, unavailable: false },
    schedule: { mode: 'NORMAL', surcharge: 0 }, subtotalBenefit: 0,
    manualEdited: Boolean(order.deliveryFeeEdited), manualEditReason: order.deliveryFeeEditReason ?? null,
    breakdown: order.deliveryPricingBreakdown ?? [], warnings: [], calculationVersion: order.deliveryCalculationVersion ?? '',
  };
}
