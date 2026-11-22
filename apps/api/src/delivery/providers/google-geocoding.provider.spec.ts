import { GoogleGeocodingProvider, mapGoogleGeocodeResponse } from './google-geocoding.provider';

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

    const admission = jest.fn().mockResolvedValue(undefined);
    await new GoogleGeocodingProvider(3000, 'synthetic-test-key', undefined, admission).geocodeAddress({
      addressText: 'Dirección de prueba',
      focus: { latitude: 3.2546323, longitude: -76.5565635 },
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(admission).toHaveBeenCalledTimes(1);
    expect(admission).toHaveBeenCalledWith('GEOCODING');
    const [southWest, northEast] = url.searchParams.get('bounds')!.split('|').map((point) => point.split(',').map(Number));
    expect((southWest![0]! + northEast![0]!) / 2).toBeCloseTo(3.2546323, 5);
    expect((southWest![1]! + northEast![1]!) / 2).toBeCloseTo(-76.5565635, 5);
  });

  it('does not add a stale location bias when the current origin is explicitly missing', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ZERO_RESULTS', results: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    global.fetch = fetchMock;

    const admission = jest.fn().mockResolvedValue(undefined);
    await new GoogleGeocodingProvider(3000, 'synthetic-test-key', undefined, admission).geocodeAddress({
      addressText: 'Dirección de prueba',
      focus: null,
    });

    const url = new URL(fetchMock.mock.calls[0]?.[0] as string);
    expect(url.searchParams.has('bounds')).toBe(false);
  });

  it('accepts only in-area precise Google geocodes for address pricing', () => {
    const components = [
      { long_name: 'Jamundí', short_name: 'Jamundí', types: ['locality', 'political'] },
      { long_name: 'Valle del Cauca', short_name: 'VAC', types: ['administrative_area_level_1', 'political'] },
      { long_name: 'Colombia', short_name: 'CO', types: ['country', 'political'] },
    ];
    const rooftop = mapGoogleGeocodeResponse({ results: [{
      formatted_address: 'Carrera 22, Jamundí, Valle del Cauca, Colombia',
      geometry: { location: { lat: 3.25, lng: -76.55 }, location_type: 'ROOFTOP' },
      address_components: components,
    }] });
    expect(rooftop).toMatchObject({ matchQuality: 'EXACT', confidence: 'HIGH', latitude: 3.25, longitude: -76.55 });

    const approximate = mapGoogleGeocodeResponse({ results: [{
      formatted_address: 'Jamundí, Valle del Cauca, Colombia',
      geometry: { location: { lat: 3.25, lng: -76.55 }, location_type: 'GEOMETRIC_CENTER' },
      address_components: components,
    }] });
    expect(approximate).toMatchObject({ matchQuality: 'PARTIAL', confidence: 'LOW', latitude: 3.25, longitude: -76.55 });
    expect(approximate.warnings).toContain('GEOCODING_AMBIGUOUS');

    const outsideArea = mapGoogleGeocodeResponse({ results: [{
      formatted_address: 'Cali, Valle del Cauca, Colombia',
      geometry: { location: { lat: 3.45, lng: -76.52 }, location_type: 'ROOFTOP' },
      address_components: [
        { long_name: 'Cali', short_name: 'Cali', types: ['locality', 'political'] },
        ...components.slice(1),
      ],
    }] });
    expect(outsideArea).toMatchObject({ matchQuality: 'AMBIGUOUS', confidence: 'LOW', latitude: null, longitude: null });
    expect(outsideArea.warnings).toContain('GEOCODING_OUTSIDE_SERVICE_AREA');
  });
});
