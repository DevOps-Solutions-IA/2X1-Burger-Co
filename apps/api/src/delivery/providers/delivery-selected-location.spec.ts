import { DeliveryExternalDataService } from './delivery-external-data.service';
import { InMemoryExternalCache } from './in-memory-external-cache';
import { storeLocationCandidate } from './delivery-location-candidate';
import type { PrismaExternalCache } from './prisma-external-cache';
import type { DeliveryOriginSettingsService } from './delivery-origin-settings.service';

describe('selected ORS location authority', () => {
  const originalFetch = global.fetch;
  const keys = ['DELIVERY_EXTERNAL_PROVIDERS_ENABLED', 'DELIVERY_GEOCODING_PROVIDER', 'OPENROUTESERVICE_API_KEY'] as const;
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
});
