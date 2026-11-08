import { NominatimGeocodingProvider } from './nominatim-geocoding.provider';

describe('NominatimGeocodingProvider location bias', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('uses the configured origin as a search viewbox bias', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('[]', {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    global.fetch = fetchMock;

    await new NominatimGeocodingProvider(3000, 'inventario-tests').geocodeAddress({
      addressText: 'Dirección de prueba',
      focus: { latitude: 3.2546323, longitude: -76.5565635 },
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    const viewbox = url.searchParams.get('viewbox')?.split(',').map(Number);
    expect(viewbox).toHaveLength(4);
    expect(viewbox?.[0]).toBeLessThan(-76.5565635);
    expect(viewbox?.[1]).toBeLessThan(3.2546323);
    expect(viewbox?.[2]).toBeGreaterThan(-76.5565635);
    expect(viewbox?.[3]).toBeGreaterThan(3.2546323);
    expect(url.searchParams.get('bounded')).toBe('0');
  });

  it('does not apply a fallback viewbox when the current origin is explicitly missing', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('[]', {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    global.fetch = fetchMock;

    await new NominatimGeocodingProvider(3000, 'inventario-tests').geocodeAddress({
      addressText: 'Dirección de prueba',
      focus: null,
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.has('viewbox')).toBe(false);
  });
});
