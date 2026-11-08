import { GoogleGeocodingProvider } from './google-geocoding.provider';

describe('GoogleGeocodingProvider location bias', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('biases address lookup around the current configured origin', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ZERO_RESULTS', results: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    global.fetch = fetchMock;

    await new GoogleGeocodingProvider(3000, 'synthetic-test-key').geocodeAddress({
      addressText: 'Dirección de prueba',
      focus: { latitude: 3.2546323, longitude: -76.5565635 },
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    const [southWest, northEast] = url.searchParams.get('bounds')!.split('|').map((point) => point.split(',').map(Number));
    expect((southWest![0]! + northEast![0]!) / 2).toBeCloseTo(3.2546323, 5);
    expect((southWest![1]! + northEast![1]!) / 2).toBeCloseTo(-76.5565635, 5);
  });

  it('does not add a stale location bias when the current origin is explicitly missing', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ZERO_RESULTS', results: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    global.fetch = fetchMock;

    await new GoogleGeocodingProvider(3000, 'synthetic-test-key').geocodeAddress({
      addressText: 'Dirección de prueba',
      focus: null,
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.has('bounds')).toBe(false);
  });
});
