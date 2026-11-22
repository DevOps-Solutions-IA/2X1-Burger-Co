import { DeliveryLocationService } from './delivery-location.service';

const testBudget = () => ({ reserve: jest.fn().mockResolvedValue(undefined) }) as never;

describe('DeliveryLocationService base-location integration', () => {
  const originalFetch = global.fetch;
  const keys = [
    'DELIVERY_EXTERNAL_PROVIDERS_ENABLED', 'DELIVERY_PLACES_PROVIDER', 'DELIVERY_GOOGLE_PLACES_ENABLED',
    'DELIVERY_GOOGLE_GEOCODING_ENABLED', 'GOOGLE_MAPS_API_KEY',
  ] as const;
  const originalEnvironment = Object.fromEntries(keys.map((key) => [key, process.env[key]]));

  afterEach(() => {
    global.fetch = originalFetch;
    for (const key of keys) {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('uses the same persisted business origin for the Google Places bias', async () => {
    for (const [key, value] of Object.entries({
      DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'true',
      DELIVERY_PLACES_PROVIDER: 'google',
      DELIVERY_GOOGLE_PLACES_ENABLED: 'true',
      GOOGLE_MAPS_API_KEY: 'synthetic-test-key',
    })) process.env[key] = value;

    const fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ places: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    global.fetch = fetch;
    const originSettings = { resolve: jest.fn().mockResolvedValue({
      latitude: 3.2546323, longitude: -76.5565635, label: '2X1 Burger Co', address: null,
      configured: true, source: 'settings',
    }) };
    const service = new DeliveryLocationService(undefined, undefined, originSettings as never, testBudget());

    await service.search({ query: 'Avenida sin coincidencia' });

    const request = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(request.locationBias.circle.center).toEqual({ latitude: 3.2546323, longitude: -76.5565635 });
    expect(originSettings.resolve).toHaveBeenCalledTimes(1);
  });

  it('uses a distinct Places cache key when the configured origin changes', async () => {
    for (const [key, value] of Object.entries({
      DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'true',
      DELIVERY_PLACES_PROVIDER: 'google',
      DELIVERY_GOOGLE_PLACES_ENABLED: 'true',
      GOOGLE_MAPS_API_KEY: 'synthetic-test-key',
    })) process.env[key] = value;

    global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ places: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    const origins = [
      { latitude: 3.2546323, longitude: -76.5565635, configured: true },
      { latitude: 3.26, longitude: -76.54, configured: true },
    ];
    const originSettings = { resolve: jest.fn().mockImplementation(async () => origins.shift()) };
    const cache = { get: jest.fn().mockResolvedValue(null), set: jest.fn(), delete: jest.fn() };
    const service = new DeliveryLocationService(cache as never, undefined, originSettings as never, testBudget());

    await service.search({ query: 'Avenida sin coincidencia' });
    await service.search({ query: 'Avenida sin coincidencia' });

    const firstKey = cache.get.mock.calls[0]?.[0].cacheKey;
    const secondKey = cache.get.mock.calls[1]?.[0].cacheKey;
    expect(firstKey).not.toBe(secondKey);
  });

  it('passes the saved origin to Google fallback geocoding and does not use stale focus after clearing it', async () => {
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'true';
    process.env.DELIVERY_GOOGLE_GEOCODING_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'synthetic-test-key';
    const fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK',
      results: [{
        formatted_address: 'Dirección, Jamundí, Colombia',
        geometry: { location: { lat: 3.25, lng: -76.55 }, location_type: 'ROOFTOP' },
        address_components: [
          { long_name: 'Jamundí', short_name: 'Jamundí', types: ['locality', 'political'] },
          { long_name: 'Valle del Cauca', short_name: 'VAC', types: ['administrative_area_level_1', 'political'] },
          { long_name: 'Colombia', short_name: 'CO', types: ['country', 'political'] },
        ],
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    global.fetch = fetch;
    const originSettings = { resolve: jest.fn()
      .mockResolvedValueOnce({ latitude: 3.2546323, longitude: -76.5565635, configured: true })
      .mockResolvedValueOnce({ latitude: null, longitude: null, configured: false }) };
    const service = new DeliveryLocationService(undefined, undefined, originSettings as never, testBudget());

    await service.resolve({ fallbackText: 'Dirección de prueba' });
    await service.resolve({ fallbackText: 'Otra dirección de prueba' });

    const firstUrl = new URL(fetch.mock.calls[0]?.[0] as string);
    const secondUrl = new URL(fetch.mock.calls[1]?.[0] as string);
    const [southWest, northEast] = firstUrl.searchParams.get('bounds')!.split('|').map((point) => point.split(',').map(Number));
    expect((southWest![0]! + northEast![0]!) / 2).toBeCloseTo(3.2546323, 5);
    expect((southWest![1]! + northEast![1]!) / 2).toBeCloseTo(-76.5565635, 5);
    expect(secondUrl.searchParams.has('bounds')).toBe(false);
  });

  it('does not call Google Places when the master external-provider gate is off', async () => {
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'false';
    process.env.DELIVERY_PLACES_PROVIDER = 'google';
    process.env.DELIVERY_GOOGLE_PLACES_ENABLED = 'true';
    process.env.GOOGLE_MAPS_API_KEY = 'synthetic-test-key';
    const fetch = jest.fn();
    global.fetch = fetch;

    const result = await new DeliveryLocationService().search({ query: 'Avenida sin coincidencia' });

    expect(result.warnings).toContain('EXTERNAL_PROVIDERS_DISABLED');
    expect(fetch).not.toHaveBeenCalled();
  });
});
