import { DeliveryLocationService } from './delivery-location.service';

const withBudget = () => new DeliveryLocationService(undefined, undefined, undefined,
  { reserve: jest.fn().mockResolvedValue(undefined) } as never);

describe('Delivery location preserves the explicitly selected Places provider', () => {
  const originalFetch = global.fetch;
  const keys = ['DELIVERY_EXTERNAL_PROVIDERS_ENABLED', 'DELIVERY_PLACES_PROVIDER',
    'DELIVERY_GOOGLE_PLACES_ENABLED', 'DELIVERY_GOOGLE_GEOCODING_ENABLED',
    'GOOGLE_MAPS_API_KEY', 'DELIVERY_GEOCODING_PROVIDER', 'OPENROUTESERVICE_API_KEY'] as const;
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));

  beforeEach(() => {
    Object.assign(process.env, {
      DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'true', DELIVERY_PLACES_PROVIDER: 'google',
      DELIVERY_GOOGLE_PLACES_ENABLED: 'true', DELIVERY_GOOGLE_GEOCODING_ENABLED: 'true',
      GOOGLE_MAPS_API_KEY: 'synthetic-google-unit-test-key',
      DELIVERY_GEOCODING_PROVIDER: 'openrouteservice', OPENROUTESERVICE_API_KEY: 'synthetic-ors-unit-test-key',
    });
  });
  afterEach(() => {
    global.fetch = originalFetch;
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });

  it('uses the existing Google Places implementation even when ORS geocoding is available', async () => {
    const fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({ places: [{
      id: 'synthetic-place', displayName: { text: 'Synthetic test address' },
      formattedAddress: 'Synthetic test address, Jamundí, Colombia',
    }] }), { status: 200 }));
    global.fetch = fetch;
    const result = await withBudget().search({ query: 'Synthetic test address' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('https://places.googleapis.com/v1/places:searchText');
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0]?.provider).toBe('google');
  });

  it('does not bypass disabled Google Places by silently substituting ORS', async () => {
    process.env.DELIVERY_GOOGLE_PLACES_ENABLED = 'false';
    global.fetch = jest.fn();
    const result = await new DeliveryLocationService().search({ query: 'Synthetic test address' });
    expect(result).toEqual({ suggestions: [], warnings: ['EXTERNAL_PROVIDERS_DISABLED'] });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not bypass a missing Google credential by silently substituting ORS', async () => {
    delete process.env.GOOGLE_MAPS_API_KEY;
    global.fetch = jest.fn();
    const result = await new DeliveryLocationService().search({ query: 'Synthetic test address' });
    expect(result.suggestions).toEqual([]);
    expect(result.warnings).toContain('PROVIDER_API_KEY_MISSING');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('preserves the master gate even with both providers configured', async () => {
    process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED = 'false';
    global.fetch = jest.fn();
    const result = await new DeliveryLocationService().search({ query: 'Synthetic test address' });
    expect(result.warnings).toContain('EXTERNAL_PROVIDERS_DISABLED');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('reports a denied Google request without pretending an empty successful search or switching providers', async () => {
    const fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { status: 'PERMISSION_DENIED', message: 'Synthetic provider denial' },
    }), { status: 403 }));
    global.fetch = fetch;
    const result = await withBudget().search({ query: 'Synthetic test address' });
    expect(result.suggestions).toEqual([]);
    expect(result.warnings).toContain('GEOCODING_UNAVAILABLE');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
