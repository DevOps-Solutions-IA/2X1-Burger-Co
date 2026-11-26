import { DeliveryLocationService } from './delivery-location.service';
import { InMemoryExternalCache } from './providers/in-memory-external-cache';

describe('ORS suggestion to verified selection', () => {
  const originalFetch = global.fetch;
  const keys = ['DELIVERY_EXTERNAL_PROVIDERS_ENABLED', 'DELIVERY_GEOCODING_PROVIDER', 'OPENROUTESERVICE_API_KEY'] as const;
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const address = 'Carrera 22 # 8-04, Jamundí';
  beforeEach(() => {
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'true';
    process.env.DELIVERY_GEOCODING_PROVIDER = 'openrouteservice';
    process.env.OPENROUTESERVICE_API_KEY = 'synthetic-test-key';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  function service() {
    return new DeliveryLocationService(new InMemoryExternalCache() as never, undefined, {
      resolve: async () => ({ latitude: 3.2546323, longitude: -76.5565635, configured: true }),
    } as never);
  }
  function mockFeature(layer: string) {
    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ features: [{
      properties: { layer, label: address, street: 'Carrera 22', housenumber: '8-04', confidence: 0.95 },
      geometry: { coordinates: [-76.542, 3.258] },
    }] }), { status: 200 }));
  }
  it('uses the active provider for search and resolves a persisted point without a guessed place API', async () => {
    mockFeature('address');
    const locations = service();
    const search = await locations.search({ query: address });
    expect(search.suggestions).toHaveLength(1);
    const resolved = await locations.resolve(search.suggestions[0]!);
    expect(resolved).toMatchObject({ provider: 'openrouteservice', formattedAddress: address, latitude: 3.258, longitude: -76.542 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const url = new URL((global.fetch as jest.Mock).mock.calls[0][0]);
    expect(url.searchParams.get('layers')).toBe('address,venue');
    expect(url.searchParams.get('focus.point.lat')).toBe('3.2546323');
  });
  it('does not suggest city centroids and does not resolve invented selection IDs', async () => {
    mockFeature('locality');
    const locations = service();
    expect((await locations.search({ query: address })).suggestions).toEqual([]);
    expect(await locations.resolve({ provider: 'openrouteservice', placeId: 'invented' })).toMatchObject({
      latitude: null, warnings: ['DELIVERY_LOCATION_EXPIRED'],
    });
  });
  it('fails closed when provider access or durable selection storage is unavailable', async () => {
    global.fetch = jest.fn();
    expect((await new DeliveryLocationService().search({ query: address })).warnings).toContain('CACHE_UNAVAILABLE');
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'false';
    expect((await service().search({ query: address })).warnings).toContain('EXTERNAL_PROVIDERS_DISABLED');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('reports a missing ORS credential without issuing HTTP', async () => {
    delete process.env.OPENROUTESERVICE_API_KEY;
    global.fetch = jest.fn();
    expect((await service().search({ query: address })).warnings).toContain('PROVIDER_API_KEY_MISSING');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it.each([[403, 'PROVIDER_ACCESS_DENIED'], [429, 'PROVIDER_RATE_LIMITED'], [503, 'GEOCODING_UNAVAILABLE']])(
    'reports the specific provider outage category for HTTP %s', async (status, warning) => {
      global.fetch = jest.fn().mockResolvedValue(new Response('{}', { status: Number(status) }));
      expect(await service().search({ query: address })).toEqual({ suggestions: [], warnings: [warning] });
    });

});
