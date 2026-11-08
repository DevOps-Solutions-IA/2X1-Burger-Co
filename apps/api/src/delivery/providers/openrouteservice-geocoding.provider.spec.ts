import { OpenRouteServiceGeocodingProvider } from './openrouteservice-geocoding.provider';

describe('OpenRouteServiceGeocodingProvider', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('maps strong geocoding response', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [-76.542, 3.258] },
            properties: { label: 'Condados de la Alborada', layer: 'venue', confidence: 0.9, neighbourhood: 'Condados de la Alborada' },
          },
        ],
      }),
    } as Response);

    const result = await new OpenRouteServiceGeocodingProvider(3000, 'test-key').geocodeAddress({
      addressText: 'Condados de la Alborada',
      city: 'Jamundí',
      country: 'Colombia',
    });

    expect(result.provider).toBe('openrouteservice');
    expect(result.latitude).toBe(3.258);
    expect(result.longitude).toBe(-76.542);
    expect(result.matchQuality).toBe('EXACT');
  });

  it('uses the current settings focus and suppresses a stale constructor focus', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        features: [{ geometry: { coordinates: [-76.542, 3.258] }, properties: { label: 'Destino', layer: 'venue', confidence: 0.9 } }],
      }),
    } as Response);
    global.fetch = fetchMock;
    const provider = new OpenRouteServiceGeocodingProvider(3000, 'test-key', undefined, {
      latitude: 3.2606,
      longitude: -76.5397,
    });

    await provider.geocodeAddress({
      addressText: 'Destino, Jamundí',
      focus: { latitude: 3.2546323, longitude: -76.5565635 },
    });

    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.get('focus.point.lat')).toBe('3.2546323');
    expect(url.searchParams.get('focus.point.lon')).toBe('-76.5565635');
  });

  it('does not resurrect the constructor focus when settings explicitly clear the origin', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ features: [] }),
    } as Response);
    global.fetch = fetchMock;
    const provider = new OpenRouteServiceGeocodingProvider(3000, 'test-key', undefined, {
      latitude: 3.2606,
      longitude: -76.5397,
    });

    await provider.geocodeAddress({ addressText: 'Destino, Jamundí', focus: null });

    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.has('focus.point.lat')).toBe(false);
    expect(url.searchParams.has('focus.point.lon')).toBe(false);
  });

  it('marks close results as ambiguous', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        features: [
          { geometry: { coordinates: [-76.542, 3.258] }, properties: { confidence: 0.90, layer: 'venue', label: 'Alborada A' } },
          { geometry: { coordinates: [-76.543, 3.259] }, properties: { confidence: 0.88, layer: 'venue', label: 'Alborada B' } },
        ],
      }),
    } as Response);

    const result = await new OpenRouteServiceGeocodingProvider(3000, 'test-key').geocodeAddress({
      addressText: 'Alborada',
    });

    expect(result.matchQuality).toBe('AMBIGUOUS');
    expect(result.warnings).toContain('GEOCODING_AMBIGUOUS');
  });

  it('fails safely when API key is missing', async () => {
    await expect(new OpenRouteServiceGeocodingProvider(3000, undefined).geocodeAddress({ addressText: 'X' })).rejects.toMatchObject({
      warning: 'PROVIDER_API_KEY_MISSING',
    });
  });
});
