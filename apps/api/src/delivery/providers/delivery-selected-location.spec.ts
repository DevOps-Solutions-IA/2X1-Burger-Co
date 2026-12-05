import { DeliveryExternalDataService } from './delivery-external-data.service';
import { InMemoryExternalCache } from './in-memory-external-cache';
import { storeLocationCandidate } from './delivery-location-candidate';
import type { PrismaExternalCache } from './prisma-external-cache';
import type { DeliveryOriginSettingsService } from './delivery-origin-settings.service';

describe('selected ORS location authority', () => {
  const originalFetch = global.fetch;
  const keys = [
    'DELIVERY_EXTERNAL_PROVIDERS_ENABLED', 'DELIVERY_GEOCODING_PROVIDER', 'OPENROUTESERVICE_API_KEY',
    'DELIVERY_PLACES_PROVIDER', 'DELIVERY_GOOGLE_PLACES_ENABLED', 'DELIVERY_GOOGLE_GEOCODING_ENABLED',
    'GOOGLE_MAPS_API_KEY', 'DELIVERY_CACHE_ENABLED',
  ] as const;
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  beforeEach(() => {
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'true';
    process.env.DELIVERY_GEOCODING_PROVIDER = 'openrouteservice';
    process.env.OPENROUTESERVICE_API_KEY = 'synthetic-test-key';
    global.fetch = jest.fn().mockRejectedValue(new Error('No network in this test'));
  });
  afterEach(() => {
    global.fetch = originalFetch;
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  const origin = { latitude: 3.2546323, longitude: -76.5565635, configured: true, label: 'Local', address: null };
  const address = 'Carrera 22 # 8-04, Jamundí';

  function setup() {
    const cache = new InMemoryExternalCache();
    const service = new DeliveryExternalDataService(cache as unknown as PrismaExternalCache, undefined, {
      resolve: async () => origin,
    } as unknown as DeliveryOriginSettingsService);
    return { cache, service };
  }

  it('uses server confidence and rejects forged client coordinates', async () => {
    const { cache, service } = setup();
    const stored = await storeLocationCandidate(cache, {
      provider: 'openrouteservice', latitude: 3.258, longitude: -76.542,
      formattedAddress: address, confidence: 'MEDIUM', matchQuality: 'STRONG', warnings: [],
      rawSummary: { precisionLayer: 'address' },
    }, origin);
    const context = await service.resolveDeliveryContext({
      addressText: address, locationFormattedAddress: address, locationProvider: 'openrouteservice',
      locationPlaceId: stored.placeId!, latitude: 3.258, longitude: -76.542, locationConfidence: 'HIGH',
    });
    expect(context.destination).toMatchObject({ latitude: 3.258, longitude: -76.542, confidence: 'MEDIUM' });
    await expect(service.resolveDeliveryContext({
      addressText: address, locationFormattedAddress: address, locationProvider: 'openrouteservice',
      locationPlaceId: stored.placeId!, latitude: 50, longitude: 70,
    })).rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });
  });

  it('blocks missing or mismatched evidence before any routing call', async () => {
    const { cache, service } = setup();
    const input = { addressText: address, locationFormattedAddress: address, locationProvider: 'openrouteservice', latitude: 3.258, longitude: -76.542 };
    await expect(service.resolveDeliveryContext(input)).rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });
    const stored = await storeLocationCandidate(cache, {
      provider: 'openrouteservice', latitude: 3.258, longitude: -76.542,
      formattedAddress: address, confidence: 'HIGH', matchQuality: 'EXACT', warnings: [],
      rawSummary: { precisionLayer: 'address' },
    }, origin);
    await expect(service.resolveDeliveryContext({ ...input, addressText: 'Otro destino', locationPlaceId: stored.placeId! })).rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });
  });
  it('blocks a selected provider that is no longer enabled', async () => {
    process.env.DELIVERY_GEOCODING_PROVIDER = 'google';
    await expect(setup().service.resolveDeliveryContext({ locationProvider: 'openrouteservice' })).rejects.toMatchObject({
      response: { code: 'EXTERNAL_PROVIDERS_DISABLED' },
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('never upgrades an operator-confirmed coordinate to provider-verified HIGH precision', async () => {
    const context = await setup().service.resolveDeliveryContext({
      addressText: address, locationProvider: 'coordinates', latitude: 3.258, longitude: -76.542,
      locationConfidence: 'HIGH',
    });
    expect(context.destination.confidence).toBe('MEDIUM');
    expect(context.geocoding.result).toMatchObject({ matchQuality: 'STRONG', confidence: 'MEDIUM' });
  });

  it.each(['true', 'false'])('verifies Google selection in durable candidate storage when general caching is %s', async cacheEnabled => {
    process.env.DELIVERY_CACHE_ENABLED = cacheEnabled;
    process.env.DELIVERY_PLACES_PROVIDER = 'google';
    process.env.DELIVERY_GOOGLE_PLACES_ENABLED = 'true';
    process.env.DELIVERY_GOOGLE_GEOCODING_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'synthetic-test-key';
    const { cache, service } = setup();
    const placeId = 'ChIJJamundiTest';
    const selected = {
      provider: 'google', placeId, formattedAddress: 'Carrera 22 # 8-04, Jamundí, Colombia',
      latitude: 3.258, longitude: -76.542, confidence: 'HIGH' as const,
    };
    await cache.set({ provider: 'google', cacheType: 'PLACE_DETAILS', cacheKey: 'details-v1:chijjamunditest' }, selected, 1800);

    const request = {
      addressText: selected.formattedAddress, locationFormattedAddress: selected.formattedAddress,
      locationProvider: 'google', locationPlaceId: placeId, latitude: selected.latitude,
      longitude: selected.longitude, locationConfidence: 'LOW' as const,
    };
    const context = await service.resolveDeliveryContext(request);
    expect(context.destination).toMatchObject({ latitude: selected.latitude, longitude: selected.longitude, confidence: 'HIGH' });
    expect(context.verifiedSelection).toBe('GOOGLE_PLACE');
    await expect(service.resolveDeliveryContext({ ...request, addressText: 'Otra dirección con el mismo Place ID' }))
      .rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });

    await expect(service.resolveDeliveryContext({ ...request, latitude: 40, longitude: -74 }))
      .rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });
  });

  it('rejects unverified Google places and blocks a selection after the provider is disabled', async () => {
    process.env.DELIVERY_PLACES_PROVIDER = 'google';
    process.env.DELIVERY_GOOGLE_PLACES_ENABLED = 'true';
    process.env.DELIVERY_GOOGLE_GEOCODING_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'synthetic-test-key';
    const { service } = setup();
    const request = {
      addressText: address, locationFormattedAddress: address, locationProvider: 'google',
      locationPlaceId: 'ChIJUncached', latitude: 3.258, longitude: -76.542,
    };
    await expect(service.resolveDeliveryContext(request))
      .rejects.toMatchObject({ response: { code: 'DELIVERY_LOCATION_EXPIRED' } });

    process.env.DELIVERY_GOOGLE_PLACES_ENABLED = 'false';
    await expect(service.resolveDeliveryContext(request))
      .rejects.toMatchObject({ response: { code: 'EXTERNAL_PROVIDERS_DISABLED' } });
  });
});
