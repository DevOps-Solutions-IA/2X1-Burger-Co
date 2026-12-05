import { DeliveryPricingEngine } from './delivery-pricing.engine';
import type { DeliveryContextResult } from '../providers/provider-types';

const engine = new DeliveryPricingEngine();

function context(overrides: Partial<DeliveryContextResult> = {}): DeliveryContextResult {
  return {
    origin: {
      latitude: 3.2601,
      longitude: -76.5405,
      label: '2X1 Burger Co',
      address: 'Local',
      configured: true,
    },
    destination: {
      latitude: 3.258,
      longitude: -76.542,
      addressText: 'Cliente',
      neighborhood: 'Jamundí',
      confidence: 'HIGH',
    },
    geocoding: {
      attempted: true,
      result: {
        provider: 'mock-geocode',
        latitude: 3.258,
        longitude: -76.542,
        formattedAddress: 'Cliente',
        neighborhood: 'Jamundí',
        matchQuality: 'EXACT',
        confidence: 'HIGH',
        warnings: [],
      },
    },
    route: {
      attempted: true,
      distanceKm: 3.5,
      durationMinutes: 15,
      result: {
        provider: 'mock-route',
        distanceKm: 3.5,
        durationMinutes: 15,
        routeConfidence: 'HIGH',
        warnings: [],
      },
      haversineReferenceKm: 1.2,
    },
    weather: {
      attempted: true,
      isRaining: false,
      rainIntensity: 'NONE',
      result: {
        provider: 'mock-weather',
        isRaining: false,
        precipitationMm: 0,
        rainIntensity: 'NONE',
        confidence: 'HIGH',
        fetchedAt: new Date('2026-06-20T12:00:00.000Z'),
        warnings: [],
      },
    },
    localZoneMatch: {
      matched: false,
      zoneLabel: null,
      confidence: 'LOW',
      ambiguous: false,
      reason: 'NO_MATCH',
    },
    confidence: 'HIGH',
    requiresManualQuote: false,
    warnings: [],
    ...overrides,
  };
}

describe('DeliveryPricingEngine enterprise pricing', () => {
  it.each(['Condados', 'La Alborada', 'Condados de la Alborada', '  CÓNDADOS   de la   ALBORADA  '])(
    'prices local free exact alias as 0: %s',
    (addressText) => {
      const result = engine.quote({ addressText });

      expect(result.pricingStatus).toBe('LOCAL_FREE');
      expect(result.suggestedFee).toBe(0);
      expect(result.finalFee).toBe(0);
      expect(result.canCheckout).toBe(true);
      expect(result.requiresManualQuote).toBe(false);
      expect(result.zoneType).toBe('LOCAL_FREE');
      expect(result.zoneLabel).toBe('Condados / Alborada');
    },
  );

  // Hallazgo 4 (independent review, 2026-10-07, fix/delivery-local-free-reverification-20261007):
  // a matched textual zone-alias used to grant LOCAL_FREE unconditionally, even on a brand-new
  // `create()` never edited, when REAL explicit coordinates were submitted alongside alias text
  // that independently prove the destination is out of coverage (e.g. 42km away). Coordinates
  // must outrank a textual alias claim they actively disprove (TRUSTED_SPATIAL_DATA >
  // TEXTUAL_ZONE_ALIAS) -- see the matching fix in `delivery-external-data.service.ts` (it now
  // computes the real route instead of short-circuiting before ever looking at coordinates).
  it('Hallazgo 4 fix: a real route that independently proves OUT_OF_COVERAGE overrides a matched zone-alias claim', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        destination: {
          latitude: 3.62,
          longitude: -76.15,
          addressText: 'Condados de la Alborada',
          neighborhood: null,
          confidence: 'HIGH',
        },
        route: {
          attempted: true,
          distanceKm: 42,
          durationMinutes: 60,
          result: {
            provider: 'mock-route',
            distanceKm: 42,
            durationMinutes: 60,
            routeConfidence: 'HIGH',
            warnings: [],
          },
          haversineReferenceKm: 40,
        },
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'Alias local exacto.',
        },
      }),
    });

    expect(result.pricingStatus).toBe('OUT_OF_COVERAGE');
    expect(result.canCheckout).toBe(false);
    expect(result.warnings).toContain('LOCAL_ZONE_ALIAS_OVERRIDDEN_BY_REAL_COORDINATES');
  });

  it('Hallazgo 4 fix does not charge a new fee to a legitimate customer whose real coordinates are genuinely near, even with zone-alias text present', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        route: {
          attempted: true,
          distanceKm: 1,
          durationMinutes: 6,
          result: {
            provider: 'mock-route',
            distanceKm: 1,
            durationMinutes: 6,
            routeConfidence: 'HIGH',
            warnings: [],
          },
          haversineReferenceKm: 0.9,
        },
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'Alias local exacto.',
        },
      }),
    });

    // Unchanged from before this fix: real coordinates that do NOT disprove the alias leave the
    // existing free-zone promise untouched -- no geofence exists in this codebase to re-price
    // this independently, and this fix must never invent a new fee for an already-legitimate case.
    expect(result.pricingStatus).toBe('LOCAL_FREE');
    expect(result.finalFee).toBe(0);
    expect(result.canCheckout).toBe(true);
  });

  it('Hallazgo 4 fix: a matched alias with NO route computed at all (no coordinates this turn) still grants LOCAL_FREE from text alone, unchanged', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        route: {
          attempted: false,
          distanceKm: null,
          durationMinutes: null,
          result: null,
          haversineReferenceKm: null,
        },
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'Alias local exacto.',
        },
      }),
    });

    expect(result.pricingStatus).toBe('LOCAL_FREE');
    expect(result.finalFee).toBe(0);
    expect(result.canCheckout).toBe(true);
  });

  it('H-2 fix (independent review): with NO real route (providers disabled, the DEFAULT config) but a haversine distance alone proving far, the alias is still overridden', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        destination: {
          latitude: 3.62,
          longitude: -76.15,
          addressText: 'Condados de la Alborada',
          neighborhood: null,
          confidence: 'HIGH',
        },
        route: {
          // No routing PROVIDER call happened at all -- exactly the `DELIVERY_EXTERNAL_PROVIDERS_ENABLED=false`
          // default (.env.example / canary / recovery / ephemeral). `distanceKm`/`durationMinutes`
          // are null, but `haversineReferenceKm` (pure geometry, zero provider calls) alone proves
          // this destination is far beyond `maxAutoDistanceKm`.
          attempted: false,
          distanceKm: null,
          durationMinutes: null,
          result: null,
          haversineReferenceKm: 40,
        },
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'Alias local exacto.',
        },
      }),
    });

    expect(result.pricingStatus).toBe('OUT_OF_COVERAGE');
    expect(result.canCheckout).toBe(false);
    expect(result.warnings).toContain('LOCAL_ZONE_ALIAS_OVERRIDDEN_BY_REAL_COORDINATES');
  });

  it('H-2 fix regression guard: a small haversine distance (genuinely near, providers disabled) never invents a new fee -- stays LOCAL_FREE', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        route: {
          attempted: false,
          distanceKm: null,
          durationMinutes: null,
          result: null,
          haversineReferenceKm: 0.9, // genuinely near -- real road distance can only be >= this
        },
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'Alias local exacto.',
        },
      }),
    });

    expect(result.pricingStatus).toBe('LOCAL_FREE');
    expect(result.finalFee).toBe(0);
    expect(result.canCheckout).toBe(true);
  });

  it('H-3 fix (independent review): a PARTIAL real route (distance known, duration unknown) still overrides the alias via OR semantics, matching resolveZoneType', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        destination: {
          latitude: 3.62,
          longitude: -76.15,
          addressText: 'Condados de la Alborada',
          neighborhood: null,
          confidence: 'HIGH',
        },
        route: {
          // Only `distanceKm` came back from the routing provider (e.g. a provider that reports
          // distance but failed to compute duration) -- `durationMinutes` is null. The original
          // version required BOTH non-null (AND) before calling `resolveZoneType`, so this partial
          // result failed OPEN to the alias. `resolveZoneType` itself uses OR (either axis alone
          // can prove OUT_OF_COVERAGE), so this guard must match that semantics.
          attempted: true,
          distanceKm: 42,
          durationMinutes: null,
          result: {
            provider: 'mock-route',
            distanceKm: 42,
            durationMinutes: null as unknown as number,
            routeConfidence: 'HIGH',
            warnings: [],
          },
          // Deliberately NOT far enough to independently prove anything via the H-2 haversine
          // signal -- isolates the H-3 per-axis assertion to the partial real-route distance alone.
          haversineReferenceKm: 2,
        },
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'Alias local exacto.',
        },
      }),
    });

    expect(result.pricingStatus).toBe('OUT_OF_COVERAGE');
    expect(result.canCheckout).toBe(false);
  });

  it.each(['cerca de alborada', 'por alborada', 'vía alborada'])('requires address correction for ambiguous local text: %s', (addressText) => {
    const result = engine.quote({ addressText });

    expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.canCheckout).toBe(false);
    expect(result.requiresAddressCorrection).toBe(true);
    expect(result.finalFee).toBeNull();
    expect(result.warnings).toContain('LOCAL_ZONE_AMBIGUOUS');
  });

  it.each(['Condados o Alborada', 'Alborada o Condados', 'CÓNDADOS  Ó  ALBORADA', 'Condados de la Alborada o Alborada', 'Condados u Alborada'])(
    'requires clarification for explicit local alternatives: %s', addressText => {
      const result = engine.quote({ addressText, neighborhood: 'Condados / Alborada',
        context: context({ localZoneMatch: { matched: true, zoneLabel: 'Alborada',
          confidence: 'HIGH', ambiguous: false, reason: 'Previous exact match' } }) });
      expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
      expect(result.canCheckout).toBe(false);
      expect(result.finalFee).toBeNull();
      expect(result.reasonCode).toBe('LOCAL_ZONE_AMBIGUOUS');
    },
  );

  it.each(['Condados', 'Alborada', 'Alborada, casa 20', 'Condados de la Alborada', 'Condados, casa 15'])(
    'preserves legitimate free-zone addresses without GPS: %s', addressText => {
      const result = engine.quote({ addressText });
      expect(result.finalFee).toBe(0);
      expect(result.canCheckout).toBe(true);
    },
  );

  it('A52: ambiguous structured input takes precedence over a precomputed free-zone match', () => {
    const result = engine.quote({
      neighborhood: 'Alborada', reference: 'cerca de',
      context: context({ localZoneMatch: { matched: true, zoneLabel: 'Alborada',
        confidence: 'HIGH', ambiguous: false, reason: 'Previous exact match' } }),
    });
    expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.finalFee).toBeNull();
    expect(result.canCheckout).toBe(false);
    expect(result.status).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.reasonCode).toBe('LOCAL_ZONE_AMBIGUOUS');
  });

  it('does not apply min fare, rain or peak surcharges to LOCAL_FREE', () => {
    const result = engine.quote({
      addressText: 'Alborada',
      weatherMode: 'HEAVY',
      scheduleMode: 'PEAK',
      orderSubtotal: 200000,
    });

    expect(result.finalFee).toBe(0);
    expect(result.weather.surcharge).toBe(0);
    expect(result.schedule.surcharge).toBe(0);
    expect(result.subtotalBenefit).toBe(0);
  });

  it.each([
    [0.6, 5000],
    [1.5, 5000],
    [3.5, 8000],
  ])('charges only extra km after included km for %s km', (distanceKm, expected) => {
    const result = engine.quote({
      context: context({ route: { ...context().route, distanceKm, durationMinutes: 15 } }),
    });

    expect(result.pricingStatus).toBe('AUTO_PRICED');
    expect(result.finalFee).toBe(expected);
  });

  it('charges time by configured blocks', () => {
    const result = engine.quote({
      context: context({ route: { ...context().route, distanceKm: 1.5, durationMinutes: 27 } }),
    });

    expect(result.breakdown.find((item) => item.code === 'TIME_CHARGE')?.amount).toBe(1500);
    expect(result.finalFee).toBe(6500);
  });

  it.each([
    ['LIGHT', 1000],
    ['HEAVY', 2500],
    ['UNKNOWN', 0],
  ] as const)('applies weather policy %s', (weatherMode, expectedSurcharge) => {
    const result = engine.quote({
      weatherMode,
      context: context({ route: { ...context().route, distanceKm: 1.5, durationMinutes: 15 } }),
    });

    expect(result.weather.surcharge).toBe(expectedSurcharge);
    expect(result.finalFee).toBe(Math.max(5000, 5000 + expectedSurcharge));
  });

  it('keeps Google route pricing unchanged when Open-Meteo reports no rain', () => {
    const result = engine.quote({
      context: context({
        geocoding: {
          ...context().geocoding,
          result: {
            ...context().geocoding.result!,
            provider: 'google',
          },
        },
        route: {
          ...context().route,
          distanceKm: 3.5,
          durationMinutes: 15,
          result: {
            provider: 'google',
            distanceKm: 3.5,
            durationMinutes: 15,
            routeConfidence: 'HIGH',
            warnings: [],
          },
        },
        weather: {
          attempted: true,
          isRaining: false,
          rainIntensity: 'NONE',
          result: {
            provider: 'openmeteo',
            isRaining: false,
            precipitationMm: 0,
            rainIntensity: 'NONE',
            confidence: 'HIGH',
            fetchedAt: new Date('2026-06-20T12:00:00.000Z'),
            warnings: [],
          },
        },
      }),
    });

    expect(result.pricingStatus).toBe('AUTO_PRICED');
    expect(result.canCheckout).toBe(true);
    expect(result.providersUsed.routingProvider).toBe('google');
    expect(result.providersUsed.weatherProvider).toBe('openmeteo');
    expect(result.weather.rainIntensity).toBe('NONE');
    expect(result.weather.surcharge).toBe(0);
    expect(result.breakdown.find((item) => item.code === 'WEATHER_SURCHARGE')).toMatchObject({
      amount: 0,
      metadata: { rainIntensity: 'NONE' },
    });
    expect(result.finalFee).toBe(8000);
  });

  it('applies rain surcharge when Google route is priced and Open-Meteo reports moderate rain', () => {
    const result = engine.quote({
      context: context({
        geocoding: {
          ...context().geocoding,
          result: {
            ...context().geocoding.result!,
            provider: 'google',
          },
        },
        route: {
          ...context().route,
          distanceKm: 3.5,
          durationMinutes: 15,
          result: {
            provider: 'google',
            distanceKm: 3.5,
            durationMinutes: 15,
            routeConfidence: 'HIGH',
            warnings: [],
          },
        },
        weather: {
          attempted: true,
          isRaining: true,
          rainIntensity: 'MODERATE',
          result: {
            provider: 'openmeteo',
            isRaining: true,
            precipitationMm: 4.2,
            rainIntensity: 'MODERATE',
            confidence: 'HIGH',
            fetchedAt: new Date('2026-06-20T12:00:00.000Z'),
            warnings: [],
          },
        },
      }),
    });

    expect(result.pricingStatus).toBe('AUTO_PRICED');
    expect(result.canCheckout).toBe(true);
    expect(result.providersUsed.routingProvider).toBe('google');
    expect(result.providersUsed.weatherProvider).toBe('openmeteo');
    expect(result.weather.rainIntensity).toBe('MODERATE');
    expect(result.weather.surcharge).toBe(1500);
    expect(result.breakdown.find((item) => item.code === 'WEATHER_SURCHARGE')).toMatchObject({
      amount: 1500,
      metadata: { rainIntensity: 'MODERATE' },
    });
    expect(result.finalFee).toBe(9500);
  });

  it('does not call Google-priced route or apply rain surcharge for LOCAL_FREE even when weather context says rain', () => {
    const result = engine.quote({
      addressText: 'Condados de la Alborada',
      context: context({
        localZoneMatch: {
          matched: true,
          zoneLabel: 'Condados de la Alborada',
          confidence: 'HIGH',
          ambiguous: false,
          reason: 'EXACT_ALIAS',
        },
        geocoding: {
          attempted: false,
          result: null,
        },
        route: {
          attempted: false,
          distanceKm: null,
          durationMinutes: null,
          result: null,
          haversineReferenceKm: null,
        },
        weather: {
          attempted: false,
          isRaining: true,
          rainIntensity: 'HEAVY',
          result: {
            provider: 'openmeteo',
            isRaining: true,
            precipitationMm: 10,
            rainIntensity: 'HEAVY',
            confidence: 'HIGH',
            fetchedAt: new Date('2026-06-20T12:00:00.000Z'),
            warnings: [],
          },
        },
      }),
    });

    expect(result.pricingStatus).toBe('LOCAL_FREE');
    expect(result.finalFee).toBe(0);
    expect(result.canCheckout).toBe(true);
    expect(result.weather.rainIntensity).toBe('NONE');
    expect(result.weather.surcharge).toBe(0);
    expect(result.providersUsed.routingProvider).toBeNull();
    expect(result.breakdown).toEqual([
      { code: 'LOCAL_FREE_ZONE', label: 'Domicilio gratis - Condados / Alborada', amount: 0 },
    ]);
  });

  it('applies peak schedule surcharge', () => {
    const result = engine.quote({
      scheduleMode: 'PEAK',
      context: context({ route: { ...context().route, distanceKm: 1.5, durationMinutes: 15 } }),
    });

    expect(result.schedule.surcharge).toBe(1000);
    expect(result.finalFee).toBe(6000);
  });

  it.each([
    [80000, 1000],
    [120000, 2000],
  ])('applies subtotal benefit for %s without going under min fare', (orderSubtotal, benefit) => {
    const result = engine.quote({
      orderSubtotal,
      context: context({ route: { ...context().route, distanceKm: 3.5, durationMinutes: 15 } }),
    });

    expect(result.subtotalBenefit).toBe(benefit);
    expect(result.finalFee).toBeGreaterThanOrEqual(5000);
  });

  it('blocks checkout over max auto distance', () => {
    const result = engine.quote({ context: context({ route: { ...context().route, distanceKm: 9, durationMinutes: 20 } }) });

    expect(result.pricingStatus).toBe('OUT_OF_COVERAGE');
    expect(result.canCheckout).toBe(false);
    expect(result.finalFee).toBeNull();
  });

  it('blocks checkout over max auto duration', () => {
    const result = engine.quote({ context: context({ route: { ...context().route, distanceKm: 5, durationMinutes: 50 } }) });

    expect(result.pricingStatus).toBe('OUT_OF_COVERAGE');
    expect(result.canCheckout).toBe(false);
    expect(result.finalFee).toBeNull();
  });

  it('requires address correction for low confidence', () => {
    const result = engine.quote({ context: context({ confidence: 'LOW' }) });

    expect(result.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(result.canCheckout).toBe(false);
    expect(result.finalFee).toBeNull();
  });

  it('returns provider unavailable without invented fee when route is unavailable', () => {
    const result = engine.quote({
      context: context({
        route: { ...context().route, distanceKm: null, durationMinutes: null, result: null },
        warnings: ['ROUTING_UNAVAILABLE'],
      }),
    });

    expect(result.pricingStatus).toBe('PROVIDER_UNAVAILABLE');
    expect(result.canCheckout).toBe(false);
    expect(result.finalFee).toBeNull();
  });

  it.each(['GEOCODING_UNAVAILABLE', 'PROVIDER_ACCESS_DENIED', 'PROVIDER_RATE_LIMITED', 'PROVIDER_TIMEOUT',
    'PROVIDER_CIRCUIT_OPEN', 'PROVIDER_QUOTA_HARD_LIMIT', 'PROVIDER_USAGE_UNAVAILABLE'])(
    'reports %s instead of an incomplete destination when input is present', warning => {
      const result = engine.quote({ addressText: 'Calle de prueba', context: context({
        destination: { ...context().destination, latitude: null, longitude: null, confidence: 'LOW' },
        geocoding: { attempted: true, result: null },
        route: { attempted: false, distanceKm: null, durationMinutes: null, result: null, haversineReferenceKm: null },
        requiresManualQuote: true, confidence: 'LOW', warnings: [warning],
      }) });
      expect(result).toMatchObject({ pricingStatus: 'PROVIDER_UNAVAILABLE', reasonCode: warning, finalFee: null, canCheckout: false });
      expect(result.warnings).not.toContain('DESTINATION_MISSING');
    });
  it('reports a real route outage even when the context requires manual review', () => {
    const result = engine.quote({ context: context({
      route: { ...context().route, distanceKm: null, durationMinutes: null, result: null },
      requiresManualQuote: true, confidence: 'LOW', warnings: ['PROVIDER_RATE_LIMITED', 'ROUTING_UNAVAILABLE'],
    }) });
    expect(result).toMatchObject({ pricingStatus: 'PROVIDER_UNAVAILABLE', reasonCode: 'PROVIDER_RATE_LIMITED', finalFee: null, canCheckout: false });
  });

  it('blocks automated checkout without origin or destination', () => {
    expect(engine.quote({ context: context({ origin: { ...context().origin, configured: false } }) }).pricingStatus).toBe('PROVIDER_UNAVAILABLE');
    expect(engine.quote({ addressText: '' }).pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
  });

  it('ignores legacy manual fee as an operational pricing source', () => {
    const accepted = engine.quote({ manualFee: 7000, manualReason: 'Barrio confirmado por llamada' });
    const rejected = engine.quote({ manualFee: 7000 });

    expect(accepted.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(accepted.finalFee).toBeNull();
    expect(accepted.manualEdited).toBe(false);
    expect(rejected.pricingStatus).toBe('NEEDS_ADDRESS_CORRECTION');
    expect(rejected.finalFee).toBeNull();
    expect(rejected.manualEdited).toBe(false);
  });

  it('does not use silent 5000 fallback or haversine for unknown address', () => {
    const result = engine.quote({ addressText: 'Destino desconocido' });

    expect(result.finalFee).toBeNull();
    expect(result.finalFee).not.toBe(5000);
    expect(result.breakdown.some((item) => item.code.includes('HAVERSINE'))).toBe(false);
  });
});
