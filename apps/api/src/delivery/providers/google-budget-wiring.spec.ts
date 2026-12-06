import { DeliveryLocationService } from '../delivery-location.service';
import { GoogleGeocodingProvider } from './google-geocoding.provider';
import { GoogleRoutesProvider } from './google-routes.provider';
import { DeliveryExternalDataService } from './delivery-external-data.service';
import { DeliveryProviderError } from './provider-errors';

describe('Existing Google adapters all require budget admission', () => {
  const originalFetch = global.fetch;
  const keys = ['DELIVERY_EXTERNAL_PROVIDERS_ENABLED', 'DELIVERY_PLACES_PROVIDER', 'DELIVERY_GEOCODING_PROVIDER',
    'DELIVERY_ROUTING_PROVIDER', 'DELIVERY_GOOGLE_PLACES_ENABLED', 'DELIVERY_GOOGLE_GEOCODING_ENABLED',
    'DELIVERY_GOOGLE_ROUTES_ENABLED', 'DELIVERY_WEATHER_PROVIDER', 'GOOGLE_MAPS_API_KEY'] as const;
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-09T12:00:00Z') });
    Object.assign(process.env, { DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'true', DELIVERY_PLACES_PROVIDER: 'google',
      DELIVERY_GEOCODING_PROVIDER: 'google', DELIVERY_ROUTING_PROVIDER: 'google', DELIVERY_GOOGLE_PLACES_ENABLED: 'true',
      DELIVERY_GOOGLE_GEOCODING_ENABLED: 'true', DELIVERY_GOOGLE_ROUTES_ENABLED: 'true', DELIVERY_WEATHER_PROVIDER: 'none',
      GOOGLE_MAPS_API_KEY: 'synthetic-budget-unit-key' });
  });
  afterEach(() => {
    global.fetch = originalFetch; jest.useRealTimers();
    for (const key of keys) { if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key]; }
  });
  const origin = { resolve: async () => ({ latitude: 3.25, longitude: -76.55, configured: true, source: 'settings' }) };
  const geoResponse = () => new Response(JSON.stringify({ status: 'OK', results: [{
    formatted_address: 'Synthetic test address, Jamundí',
    geometry: { location_type: 'ROOFTOP', location: { lat: 3.26, lng: -76.54 } },
    address_components: [
      { long_name: 'Jamundí', short_name: 'Jamundí', types: ['locality', 'political'] },
      { long_name: 'Valle del Cauca', short_name: 'VAC', types: ['administrative_area_level_1', 'political'] },
      { long_name: 'Colombia', short_name: 'CO', types: ['country', 'political'] },
    ],
  }] }), { status: 200 });

  it('blocks both direct and reverse geocoding when constructed without a guard', async () => {
    global.fetch = jest.fn();
    const provider = new GoogleGeocodingProvider(100, 'synthetic');
    await expect(provider.geocodeAddress({ addressText: 'Synthetic address' })).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    await expect(provider.reverseGeocode({ latitude: 3.26, longitude: -76.54 })).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('uses a shared geocoding budget for direct and reverse requests', async () => {
    global.fetch = jest.fn().mockImplementation(async () => geoResponse());
    const reserve = jest.fn().mockResolvedValue(undefined);
    const provider = new GoogleGeocodingProvider(100, 'synthetic', undefined, reserve);
    await provider.geocodeAddress({ addressText: 'Synthetic address' });
    await provider.reverseGeocode({ latitude: 3.26, longitude: -76.54 });
    expect(reserve.mock.calls).toEqual([['GEOCODING'], ['GEOCODING']]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
  it('keeps routing fail-closed without a guard and counts one request with admission', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ routes: [{ distanceMeters: 2000, duration: '300s' }] }), { status: 200 }));
    const request = { originLatitude: 3.25, originLongitude: -76.55, destinationLatitude: 3.26, destinationLongitude: -76.54, profile: 'MOTORCYCLE' as const };
    await expect(new GoogleRoutesProvider(100, 'synthetic').getRoute(request)).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
    const reserve = jest.fn().mockResolvedValue(undefined);
    expect(await new GoogleRoutesProvider(100, 'synthetic', undefined, reserve).getRoute(request)).toMatchObject({ distanceKm: 2 });
    expect(reserve.mock.calls).toEqual([['ROUTING']]);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
  it('blocks Places search/details on budget denial and missing admission without issuing HTTP', async () => {
    global.fetch = jest.fn();
    const budget = { reserve: jest.fn().mockRejectedValue(new DeliveryProviderError('exhausted', 'PROVIDER_QUOTA_HARD_LIMIT', 'google')) };
    const cache = { get: jest.fn().mockResolvedValue(null), set: jest.fn(), delete: jest.fn() };
    const service = new DeliveryLocationService(cache as never, undefined, origin as never, budget as never);
    expect((await service.search({ query: 'Synthetic address' })).warnings).toContain('PROVIDER_QUOTA_HARD_LIMIT');
    expect((await service.resolve({ provider: 'google', placeId: 'synthetic-id' })).warnings).toContain('PROVIDER_QUOTA_HARD_LIMIT');
    expect(budget.reserve.mock.calls).toEqual([['PLACES_SEARCH'], ['PLACES_DETAILS']]);
    expect((await new DeliveryLocationService().search({ query: 'Synthetic address' })).warnings).toContain('PROVIDER_USAGE_UNAVAILABLE');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('rejects Place Details before reserving budget when durable storage is absent or unavailable', async () => {
    global.fetch = jest.fn();
    const reserve = jest.fn();
    const budget = { reserve } as never;
    const broken = { get: jest.fn().mockRejectedValue(new Error('cache unavailable')) } as never;
    for (const cache of [undefined, broken]) {
      const result = await new DeliveryLocationService(cache, undefined, origin as never, budget).resolve({ provider: 'google', placeId: 'synthetic-id' });
      expect(result).toMatchObject({ latitude: null, placeId: null, warnings: ['CACHE_UNAVAILABLE'] });
    }
    expect(reserve).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('does not reserve or send on existing Places cache hits', async () => {
    global.fetch = jest.fn(); const reserve = jest.fn();
    const suggestions = [{ provider: 'google', placeId: 'synthetic-id', label: 'Synthetic address', mainText: 'Synthetic', secondaryText: 'Jamundí', confidence: 'HIGH' }];
    const cache = { get: jest.fn().mockResolvedValue(suggestions) };
    const result = await new DeliveryLocationService(cache as never, undefined, origin as never, { reserve } as never).search({ query: 'Synthetic address' });
    expect(result.suggestions).toEqual(suggestions); expect(reserve).not.toHaveBeenCalled(); expect(global.fetch).not.toHaveBeenCalled();
  });
  it('wires admission through the real existing geocoding/routing factory', async () => {
    const fetch = jest.fn().mockImplementation(async (url: string) => url.startsWith('https://maps.googleapis.com')
      ? geoResponse() : new Response(JSON.stringify({ routes: [{ distanceMeters: 2000, duration: '300s' }] }), { status: 200 }));
    global.fetch = fetch;
    const reserve = jest.fn().mockResolvedValue(undefined);
    const service = new DeliveryExternalDataService(undefined, undefined, origin as never, { reserve } as never);
    const context = await service.resolveDeliveryContext({ addressText: 'Synthetic address' });
    expect(context.route.distanceKm).toBe(2);
    expect(reserve.mock.calls).toEqual([['GEOCODING'], ['ROUTING']]);
    expect(fetch).toHaveBeenCalledTimes(2);
    await service.resolveDeliveryContext({ addressText: 'Synthetic address' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenCalledTimes(2);
  });
});
