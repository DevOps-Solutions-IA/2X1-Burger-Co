import { DELIVERY_NEIGHBORHOOD_CATALOG_VERSION, findDeliveryNeighborhood } from './delivery-neighborhood-catalog';
import { matchLocalZone } from '../providers/local-zone-match';
import type { DeliveryContextResult, LocalZoneMatchResult } from '../providers/provider-types';
import { deliveryPricingConfig } from './delivery-pricing.config';
import { defaultDeliveryTariffPolicy, engineConfig, type DeliveryTariffPolicy } from './delivery-tariff-policy';
import type {
  DeliveryPricingBreakdownItem,
  DeliveryPricingRequest,
  DeliveryPricingResult,
  DeliveryScheduleMode,
  DeliveryWeatherMode,
  DeliveryZoneType,
} from './delivery-pricing.types';

const VERSION = deliveryPricingConfig.calculationVersion;

export class DeliveryPricingEngine {
  constructor(private readonly policy: DeliveryTariffPolicy = defaultDeliveryTariffPolicy()) {}

  quote(request: DeliveryPricingRequest): DeliveryPricingResult {
    const config = engineConfig(this.policy);
    const context = request.context ?? null;
    const warnings = new Set<string>(context?.warnings ?? []);
    const orderSubtotal = normalizeNonNegative(request.orderSubtotal) ?? 0;
    const requestZoneMatch = matchLocalZone(request);
    // Ambiguity in the actual request takes precedence over precomputed context.
    // Preserve existing spatial and provider evidence for non-ambiguous inputs.
    const localZoneMatch = requestZoneMatch.ambiguous
      ? requestZoneMatch
      : context?.localZoneMatch ?? requestZoneMatch;
    const scheduleMode = resolveScheduleMode(request.scheduleMode, request.requestedAt);
    const weatherMode = resolveWeatherMode(request.weatherMode, context);

    const fieldZones = [request.neighborhood, request.addressText, request.reference]
      .map(addressText => matchLocalZone({ addressText }))
      .filter(m => m.matched).map(m => m.zoneLabel);
    const conflictingTariffZones = this.policy.localFees.condados !== this.policy.localFees.alborada &&
      new Set(fieldZones).size > 1;
    if (localZoneMatch.ambiguous || conflictingTariffZones) {
      warnings.add('LOCAL_ZONE_AMBIGUOUS');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'NEEDS_ADDRESS_CORRECTION',
        reasonCode: 'LOCAL_ZONE_AMBIGUOUS',
        humanMessage: 'La referencia a Condados / Alborada es ambigua. Corrige la dirección para calcular el domicilio.',
      });
    }

    const exactCatalog = findDeliveryNeighborhood(request.neighborhood) ?? findDeliveryNeighborhood(request.addressText);
    if (request.catalogNeighborhood != null || request.catalogManualFee != null || request.catalogManualReason != null || exactCatalog) {
      const row = request.catalogNeighborhood != null ? findDeliveryNeighborhood(request.catalogNeighborhood) : exactCatalog;
      const manual = request.catalogManualFee != null;
      const manualFee = request.catalogManualFee ?? null;
      const reason = request.catalogManualReason?.trim() ?? '';
      const conflicting = [request.addressText, request.reference, request.neighborhood]
        .map(findDeliveryNeighborhood).some(candidate => candidate && candidate.name !== row?.name);
      const outside = (context?.route.distanceKm ?? 0) > config.maxAutoDistanceKm ||
        (context?.route.durationMinutes ?? 0) > config.maxAutoDurationMinutes ||
        (context?.route.haversineReferenceKm ?? 0) > config.maxAutoDistanceKm;
      if (outside) return this.blockedResult({ request, warnings, context, localZoneMatch,
        status: 'OUT_OF_COVERAGE', reasonCode: 'OUT_OF_COVERAGE', humanMessage: 'La dirección está fuera de cobertura.' });
      if (!row || conflicting || !request.addressText?.trim() ||
          (manual && (!request.catalogNeighborhood || !Number.isSafeInteger(manualFee) || manualFee! < 0 || manualFee! > 1000000 || !reason || reason.length > 200)) ||
          (!manual && (row.fee === null || reason))) {
        return this.blockedResult({ request, warnings, context, localZoneMatch,
          status: 'NEEDS_ADDRESS_CORRECTION', reasonCode: !row || conflicting ? 'CATALOG_NEIGHBORHOOD_REQUIRED' : 'CATALOG_FEE_CONFIRMATION_REQUIRED',
          humanMessage: 'Selecciona un barrio válido, confirma la dirección y, si corresponde, indica el importe manual y motivo.' });
      }
      const finalFee = manual ? manualFee! : row.fee!;
      return baseResult({
        pricingStatus: 'AUTO_PRICED', suggestedFee: row.fee, finalFee, requiresManualQuote: false,
        confidence: 'HIGH', zoneType: 'NEAR', zoneLabel: row.name, localZoneMatch, context,
        weatherMode: 'NONE', weatherSurcharge: 0, scheduleMode: 'NORMAL', scheduleSurcharge: 0,
        logisticsSurcharge: 0, subtotalBenefit: 0, manualEdited: manual, manualEditReason: manual ? reason : null,
        breakdown: [{ code: 'OWNER_NEIGHBORHOOD_TARIFF', label: 'Zona ' + row.zone + ' · ' + row.name,
          amount: row.fee ?? 0, metadata: { catalogVersion: DELIVERY_NEIGHBORHOOD_CATALOG_VERSION,
            neighborhood: row.name, zone: row.zone, baseFee: row.fee } },
          ...(manual ? [{ code: 'OWNER_NEIGHBORHOOD_MANUAL_ADJUSTMENT', label: 'Ajuste manual de domicilio',
            amount: finalFee - (row.fee ?? 0), metadata: { finalFee, reason } }] : [])],
        warnings: [...warnings], reasonCode: 'OWNER_NEIGHBORHOOD_TARIFF',
        humanMessage: manual ? 'Tarifa de domicilio ajustada manualmente.' : 'Tarifa oficial del barrio.',
      });
    }

    if (localZoneMatch.matched) {
      // Hallazgo 4 fix (fix/delivery-local-free-reverification-20261007, independent-review
      // follow-up): a textual zone-alias match used to grant LOCAL_FREE unconditionally, even
      // when `context.route` already holds a REAL, independently-computed distance (now possible
      // because `delivery-external-data.service.ts` no longer short-circuits before computing the
      // route when real coordinates are present — see the matching fix there). If that real route
      // independently proves the destination is OUT_OF_COVERAGE, the alias text must NOT be able
      // to override it — TRUSTED_SPATIAL_DATA > TEXTUAL_ZONE_ALIAS. Deliberately narrow: this only
      // ever REMOVES a LOCAL_FREE grant that real coordinates actively disprove; it never charges
      // a new fee to a destination whose real coordinates are near/within normal coverage (no
      // geofence for the free zone exists in this codebase to re-price those independently without
      // risking the business's actual promise to that zone's customers — see the delivery report).
      //
      // H-2 fix (independent review, follow-up to e9d22da): the first version of this guard
      // required a real PROVIDER-computed `distanceKm`/`durationMinutes`, which only exist when
      // `DELIVERY_EXTERNAL_PROVIDERS_ENABLED=true`. That flag defaults to `false`
      // (`.env.example`, and canary/recovery/ephemeral) -- with providers OFF, `context.route`
      // is always empty, so the original 42km bypass stayed open under the DEFAULT config, not
      // just an edge case. `haversineReferenceKm` is computed purely from the submitted
      // coordinates (see `delivery-external-data.service.ts`'s `haversineDistanceKm`, pure
      // geometry, zero external calls) and is a mathematical LOWER BOUND on the real road
      // distance (straight-line distance can never exceed the real route). If the haversine
      // distance ALONE already exceeds the auto-coverage radius, the real road distance can only
      // be equal or larger, so this carries zero risk of wrongly blocking a genuinely near
      // destination (a near destination's haversine is also small). Added as an OR alongside the
      // real-route signal so Hallazgo 4 closes with providers on OR off.
      //
      // H-3 fix (independent review, follow-up to e9d22da): the first version required BOTH
      // `distanceKm != null && durationMinutes != null` (AND) before calling `resolveZoneType`,
      // but `resolveZoneType`'s own OUT_OF_COVERAGE condition is an OR of the two axes -- a
      // partial real route (e.g. only a routing provider that returns distance but not duration)
      // failed OPEN to the alias here, the opposite of the normal pipeline below (which delegates
      // to the SAME `resolveZoneType` and would correctly flag it). Fixed: evaluate each axis
      // against its own config threshold directly, with the same OR semantics, instead of forcing
      // both through `resolveZoneType` at once.
      const realDistanceKm = context?.route.distanceKm ?? null;
      const realDurationMinutes = context?.route.durationMinutes ?? null;
      const haversineKm = context?.route.haversineReferenceKm ?? null;
      const realRouteProvesOutOfCoverage =
        (realDistanceKm != null && realDistanceKm > deliveryPricingConfig.maxAutoDistanceKm) ||
        (realDurationMinutes != null && realDurationMinutes > deliveryPricingConfig.maxAutoDurationMinutes) ||
        (haversineKm != null && haversineKm > deliveryPricingConfig.maxAutoDistanceKm);

      if (!realRouteProvesOutOfCoverage) {
        // Match identity remains independent from monetary policy. A positive fixed
        // fare is never a LOCAL_FREE result, and the spatial guard above still applies.
        const zoneFee = localZoneMatch.zoneLabel === 'Condados de la Alborada'
          ? this.policy.localFees.condados : this.policy.localFees.alborada;
        if (zoneFee > 0) {
          return baseResult({
            pricingStatus: 'AUTO_PRICED', suggestedFee: zoneFee, finalFee: zoneFee,
            requiresManualQuote: false, confidence: localZoneMatch.confidence,
            zoneType: 'NEAR', zoneLabel: localZoneMatch.zoneLabel, localZoneMatch, context,
            weatherMode: 'NONE', weatherSurcharge: 0, scheduleMode: 'NORMAL',
            scheduleSurcharge: 0, logisticsSurcharge: 0, subtotalBenefit: 0,
            breakdown: [{ code: 'LOCAL_FIXED_ZONE', label: 'Tarifa fija de zona', amount: zoneFee,
              metadata: { zone: localZoneMatch.zoneLabel } }],
            warnings: [...warnings], reasonCode: 'LOCAL_FIXED_ZONE',
            humanMessage: 'Tarifa fija de domicilio configurada para la zona.',
          });
        }
        const freeLabel = this.policy.localFees.condados === 0 && this.policy.localFees.alborada === 0
          ? 'Condados / Alborada' : localZoneMatch.zoneLabel ?? 'Zona local';
        return baseResult({
          pricingStatus: 'LOCAL_FREE',
          suggestedFee: 0,
          finalFee: 0,
          requiresManualQuote: false,
          confidence: localZoneMatch.confidence,
          zoneType: 'LOCAL_FREE',
          zoneLabel: freeLabel,
          localZoneMatch,
          context,
          weatherMode: 'NONE',
          weatherSurcharge: 0,
          scheduleMode: 'NORMAL',
          scheduleSurcharge: 0,
          logisticsSurcharge: 0,
          subtotalBenefit: 0,
          breakdown: [
            {
              code: 'LOCAL_FREE_ZONE',
              label: 'Domicilio gratis - ' + freeLabel,
              amount: 0,
            },
          ],
          warnings: [...warnings],
          reasonCode: 'LOCAL_FREE_ZONE',
          humanMessage: 'Domicilio gratis - ' + freeLabel + '.',
        });
      }
      // Real coordinates (via a real route OR the provider-independent haversine lower bound)
      // independently prove this destination is out of coverage: return OUT_OF_COVERAGE directly
      // (not the alias path, and not a fall-through to the generic pipeline below, which could
      // otherwise report a less precise `PROVIDER_UNAVAILABLE`/`ROUTING_UNAVAILABLE` when
      // providers are disabled even though we already have independent proof here).
      warnings.add('LOCAL_ZONE_ALIAS_OVERRIDDEN_BY_REAL_COORDINATES');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'OUT_OF_COVERAGE',
        reasonCode: 'OUT_OF_COVERAGE',
        humanMessage: 'La dirección queda fuera de la cobertura automática de domicilios.',
      });
    }

    if (request.forceManual) {
      warnings.add('MANUAL_FLOW_LEGACY_DISABLED');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'NEEDS_ADDRESS_CORRECTION',
        reasonCode: 'MANUAL_FLOW_DISABLED',
        humanMessage: 'El flujo manual quedó deshabilitado. Corrige la dirección para calcular el domicilio desde backend.',
      });
    }

    const hasInput =
      hasAnyDestinationInput(request) ||
      (context?.destination.latitude != null && context.destination.longitude != null);
    if (!hasInput) {
      warnings.add('DESTINATION_MISSING');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'NEEDS_ADDRESS_CORRECTION',
        reasonCode: 'DESTINATION_MISSING',
        humanMessage: 'Completa una dirección de domicilio para calcular la tarifa.',
      });
    }

    if (!context?.origin.configured) {
      warnings.add('ORIGIN_COORDINATES_MISSING');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'PROVIDER_UNAVAILABLE',
        reasonCode: 'ORIGIN_COORDINATES_MISSING',
        humanMessage: 'La ubicación base del local está pendiente. No se puede calcular la ruta automática.',
      });
    }

    if (context.destination.latitude == null || context.destination.longitude == null) {
      // Missing coordinates are a consequence, not evidence that the customer omitted an address.
      const providerReason = ['EXTERNAL_PROVIDERS_DISABLED', 'PROVIDER_API_KEY_MISSING', 'PROVIDER_ACCESS_DENIED',
        'PROVIDER_QUOTA_HARD_LIMIT', 'PROVIDER_RATE_LIMITED', 'PROVIDER_CIRCUIT_OPEN',
        'PROVIDER_USAGE_UNAVAILABLE', 'PROVIDER_TIMEOUT', 'GEOCODING_UNAVAILABLE', 'CACHE_UNAVAILABLE']
        .find(reason => warnings.has(reason));
      const providerUnavailable = Boolean(providerReason);
      if (!providerUnavailable) warnings.add('DESTINATION_MISSING');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: providerUnavailable ? 'PROVIDER_UNAVAILABLE' : 'NEEDS_ADDRESS_CORRECTION',
        reasonCode: providerReason ?? 'DESTINATION_COORDINATES_MISSING',
        humanMessage: providerUnavailable
          ? 'El proveedor de geocodificación no está disponible. Intenta de nuevo o revisa configuración.'
          : 'La dirección no tiene coordenadas confiables. Corrige la dirección para calcular el domicilio.',
      });
    }

    if (context.route.attempted && (context.route.distanceKm == null || context.route.durationMinutes == null)) {
      const routeReason = ['PROVIDER_ACCESS_DENIED', 'PROVIDER_API_KEY_MISSING', 'PROVIDER_QUOTA_HARD_LIMIT',
        'PROVIDER_RATE_LIMITED', 'PROVIDER_CIRCUIT_OPEN', 'PROVIDER_USAGE_UNAVAILABLE', 'PROVIDER_TIMEOUT',
        'EXTERNAL_PROVIDERS_DISABLED'].find(reason => warnings.has(reason)) ?? 'ROUTING_UNAVAILABLE';
      warnings.add('ROUTING_UNAVAILABLE');
      return this.blockedResult({
        request, warnings, context, localZoneMatch,
        status: 'PROVIDER_UNAVAILABLE',
        reasonCode: routeReason,
        humanMessage: 'No fue posible calcular la ruta automática del domicilio.',
      });
    }

    if (context.requiresManualQuote || context.confidence === 'LOW') {
      const reasonCode = warnings.has('GEOCODING_AMBIGUOUS')
        ? 'GEOCODING_AMBIGUOUS'
        : warnings.has('GEOCODING_NOT_FOUND')
          ? 'GEOCODING_NOT_FOUND'
          : 'LOW_CONFIDENCE_ROUTE';
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: reasonCode === 'LOW_CONFIDENCE_ROUTE' ? 'NEEDS_ADDRESS_CORRECTION' : 'NEEDS_ADDRESS_CORRECTION',
        reasonCode,
        humanMessage: 'La dirección no tiene confianza suficiente. Corrige la dirección antes de cobrar el domicilio.',
      });
    }

    const distanceKm = context.route.distanceKm;
    const durationMinutes = context.route.durationMinutes;
    if (distanceKm == null || durationMinutes == null) {
      warnings.add('ROUTING_UNAVAILABLE');
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'PROVIDER_UNAVAILABLE',
        reasonCode: 'ROUTING_UNAVAILABLE',
        humanMessage: 'No fue posible calcular la ruta automática del domicilio.',
      });
    }

    const zoneType = resolveZoneType(distanceKm, durationMinutes);
    if (zoneType === 'OUT_OF_COVERAGE' || zoneType === 'DIFFICULT_ACCESS') {
      warnings.add(zoneType);
      return this.blockedResult({
        request,
        warnings,
        context,
        localZoneMatch,
        status: 'OUT_OF_COVERAGE',
        reasonCode: 'OUT_OF_COVERAGE',
        humanMessage: 'La dirección queda fuera de la cobertura automática de domicilios.',
      });
    }

    const extraKm = Math.max(0, distanceKm - config.includedKm);
    const distanceCharge = roundUp(extraKm * config.pricePerExtraKm, config.roundTo);
    const extraMinutes = Math.max(0, durationMinutes - config.includedMinutes);
    const timeBlocks = Math.ceil(extraMinutes / config.timeBlockMinutes);
    const timeCharge = timeBlocks * config.pricePerExtraTimeBlock;
    const weatherSurcharge = config.weatherSurcharge[weatherMode] ?? 0;
    const scheduleSurcharge = config.scheduleSurcharge[scheduleMode] ?? 0;
    const logisticsSurcharge = config.logisticsSurcharge[zoneType] ?? 0;
    const subtotalBenefit = resolveSubtotalBenefit(orderSubtotal, this.policy);

    const rawFee =
      config.baseFare +
      distanceCharge +
      timeCharge +
      weatherSurcharge +
      scheduleSurcharge +
      logisticsSurcharge -
      subtotalBenefit;
    const suggestedFee = Math.min(
      config.maxAutoFare,
      Math.max(config.minFare, roundUp(rawFee, config.roundTo)),
    );

    const breakdown: DeliveryPricingBreakdownItem[] = [
      { code: 'BASE_FARE', label: 'Tarifa base', amount: config.baseFare },
      { code: 'DISTANCE_CHARGE', label: 'Distancia adicional', amount: distanceCharge, metadata: { distanceKm, includedKm: config.includedKm } },
      { code: 'TIME_CHARGE', label: 'Tiempo adicional', amount: timeCharge, metadata: { durationMinutes, includedMinutes: config.includedMinutes } },
      { code: 'WEATHER_SURCHARGE', label: 'Clima', amount: weatherSurcharge, metadata: { rainIntensity: weatherMode } },
      { code: 'SCHEDULE_SURCHARGE', label: 'Horario', amount: scheduleSurcharge, metadata: { scheduleMode } },
      { code: 'LOGISTICS_SURCHARGE', label: 'Zona logística', amount: logisticsSurcharge, metadata: { zoneType } },
      { code: 'SUBTOTAL_BENEFIT', label: 'Beneficio por subtotal', amount: -subtotalBenefit, metadata: { orderSubtotal } },
    ];

    return baseResult({
      pricingStatus: 'AUTO_PRICED',
      suggestedFee,
      finalFee: suggestedFee,
      requiresManualQuote: false,
      confidence: context.confidence,
      zoneType,
      zoneLabel: zoneTypeLabel(zoneType),
      localZoneMatch,
      context,
      weatherMode,
      weatherSurcharge,
      scheduleMode,
      scheduleSurcharge,
      logisticsSurcharge,
      subtotalBenefit,
      breakdown,
      warnings: [...warnings],
      reasonCode: 'AUTO_PRICED',
      humanMessage: 'Tarifa de domicilio calculada automáticamente.',
    });
  }

  private blockedResult(input: {
    request: DeliveryPricingRequest;
    warnings: Set<string>;
    context: DeliveryContextResult | null;
    localZoneMatch: LocalZoneMatchResult;
    status: DeliveryPricingResult['pricingStatus'];
    reasonCode: string;
    humanMessage: string;
  }): DeliveryPricingResult {
    return baseResult({
      pricingStatus: input.status,
      suggestedFee: null,
      finalFee: null,
      requiresManualQuote: true,
      confidence: 'LOW',
      zoneType: 'UNKNOWN',
      zoneLabel: null,
      localZoneMatch: input.localZoneMatch,
      context: input.context,
      weatherMode: resolveWeatherMode(input.request.weatherMode, input.context),
      weatherSurcharge: 0,
      scheduleMode: resolveScheduleMode(input.request.scheduleMode, input.request.requestedAt),
      scheduleSurcharge: 0,
      logisticsSurcharge: 0,
      subtotalBenefit: 0,
      breakdown: [{ code: input.reasonCode, label: input.humanMessage, amount: 0 }],
      warnings: [...input.warnings],
      reasonCode: input.reasonCode,
      humanMessage: input.humanMessage,
    });
  }
}

function baseResult(input: {
  pricingStatus: DeliveryPricingResult['pricingStatus'];
  suggestedFee: number | null;
  finalFee: number | null;
  requiresManualQuote: boolean;
  confidence: DeliveryPricingResult['confidence'];
  zoneType: DeliveryZoneType;
  zoneLabel: string | null;
  localZoneMatch: LocalZoneMatchResult | null;
  context: DeliveryContextResult | null;
  weatherMode: DeliveryWeatherMode;
  weatherSurcharge: number;
  scheduleMode: DeliveryScheduleMode;
  scheduleSurcharge: number;
  logisticsSurcharge: number;
  subtotalBenefit: number;
  breakdown: DeliveryPricingBreakdownItem[];
  warnings: string[];
  manualEdited?: boolean;
  manualEditReason?: string | null;
  reasonCode: string;
  humanMessage: string;
}): DeliveryPricingResult {
  const canCheckout = input.pricingStatus === 'LOCAL_FREE' || input.pricingStatus === 'AUTO_PRICED';
  const weatherImpact = {
    rainIntensity: input.weatherMode,
    surcharge: input.weatherSurcharge,
    provider: input.context?.weather.result?.provider ?? null,
    unavailable: input.warnings.includes('WEATHER_UNAVAILABLE'),
  };
  const providerUsage = {
    weatherProvider: input.context?.weather.result?.provider ?? null,
    geocodingProvider: input.context?.geocoding.result?.provider ?? null,
    routingProvider: input.context?.route.result?.provider ?? null,
    cacheWarnings: input.warnings.filter((warning) => warning.includes('CACHE')),
    warnings: input.warnings,
  };

  return {
    status: input.pricingStatus,
    pricingStatus: input.pricingStatus,
    suggestedFee: input.suggestedFee,
    finalFee: input.finalFee,
    currency: 'COP',
    canCheckout,
    requiresAddressCorrection: input.pricingStatus === 'NEEDS_ADDRESS_CORRECTION' || input.pricingStatus === 'INVALID_INPUT',
    reasonCode: input.reasonCode,
    humanMessage: input.humanMessage,
    requiresManualQuote: input.requiresManualQuote,
    confidence: input.confidence,
    zoneType: input.zoneType,
    zoneLabel: input.zoneLabel,
    localZoneMatch: input.localZoneMatch,
    zoneMatch: input.localZoneMatch,
    distanceKm: input.context?.route.distanceKm ?? null,
    durationMinutes: input.context?.route.durationMinutes ?? null,
    estimatedMinutes: input.context?.route.durationMinutes ?? null,
    weather: weatherImpact,
    schedule: {
      mode: input.scheduleMode,
      surcharge: input.scheduleSurcharge,
    },
    logistics: {
      zoneType: input.zoneType,
      surcharge: input.logisticsSurcharge,
    },
    subtotalBenefit: input.subtotalBenefit,
    manualEdited: input.manualEdited ?? false,
    manualEditReason: input.manualEditReason ?? null,
    breakdown: input.breakdown,
    warnings: input.warnings,
    providerUsage,
    providersUsed: providerUsage,
    weatherImpact,
    calculationVersion: VERSION,
  };
}

function hasAnyDestinationInput(request: DeliveryPricingRequest) {
  return Boolean(
    request.addressText?.trim() ||
      request.reference?.trim() ||
      request.neighborhood?.trim() ||
      (request.latitude != null && request.longitude != null),
  );
}

function normalizeNonNegative(value: number | null | undefined) {
  if (value == null) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return Math.round(numeric);
}

function resolveWeatherMode(value: string | null | undefined, context: DeliveryContextResult | null): DeliveryWeatherMode {
  const candidate = (value ?? context?.weather.rainIntensity ?? 'UNKNOWN').toUpperCase();
  if (candidate === 'NONE' || candidate === 'LIGHT' || candidate === 'MODERATE' || candidate === 'HEAVY' || candidate === 'UNKNOWN') {
    return candidate;
  }
  return 'UNKNOWN';
}

function resolveScheduleMode(value: string | null | undefined, requestedAt: Date | string | null | undefined): DeliveryScheduleMode {
  const candidate = value?.toUpperCase();
  if (candidate === 'NORMAL' || candidate === 'PEAK' || candidate === 'NIGHT' || candidate === 'WEEKEND_PEAK') return candidate;
  if (!requestedAt) return 'NORMAL';
  const date = new Date(requestedAt);
  if (Number.isNaN(date.getTime())) return 'NORMAL';
  const day = date.getDay();
  const hour = date.getHours();
  const weekend = day === 0 || day === 6;
  if (hour >= 21 || hour < 6) return 'NIGHT';
  if (weekend && hour >= 18 && hour <= 21) return 'WEEKEND_PEAK';
  if ((hour >= 12 && hour <= 14) || (hour >= 18 && hour <= 20)) return 'PEAK';
  return 'NORMAL';
}

function resolveZoneType(distanceKm: number, durationMinutes: number): DeliveryZoneType {
  if (distanceKm > deliveryPricingConfig.maxAutoDistanceKm || durationMinutes > deliveryPricingConfig.maxAutoDurationMinutes) {
    return 'OUT_OF_COVERAGE';
  }
  if (distanceKm <= 3) return 'NEAR';
  if (distanceKm <= 6) return 'MEDIUM';
  return 'FAR';
}

function resolveSubtotalBenefit(orderSubtotal: number, policy: DeliveryTariffPolicy) {
  const rule = policy.subtotalBenefit.find((item) => orderSubtotal >= item.minSubtotal);
  return rule?.discount ?? 0;
}

function zoneTypeLabel(zoneType: DeliveryZoneType) {
  if (zoneType === 'NEAR') return 'Zona cercana';
  if (zoneType === 'MEDIUM') return 'Zona media';
  if (zoneType === 'FAR') return 'Zona lejana';
  if (zoneType === 'OUT_OF_COVERAGE') return 'Fuera de cobertura';
  if (zoneType === 'DIFFICULT_ACCESS') return 'Acceso difícil';
  if (zoneType === 'LOCAL_FREE') return 'Condados / Alborada';
  return 'Zona desconocida';
}

function roundUp(value: number, roundTo: number) {
  return Math.ceil(value / roundTo) * roundTo;
}
