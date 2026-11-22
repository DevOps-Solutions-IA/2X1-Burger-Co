import { googleBudgetDispatchWindowAllowed, googleBudgetSkuForRequest } from './google-request-policy';

describe('Google request billing shape allowlist', () => {
  const search = { method: 'POST', headers: { 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress' } };
  it('classifies existing Places search and details separately', () => {
    expect(googleBudgetSkuForRequest('https://places.googleapis.com/v1/places:searchText', search)).toBe('PLACES_SEARCH');
    expect(googleBudgetSkuForRequest('https://places.googleapis.com/v1/places/test-id', {
      headers: { 'X-Goog-FieldMask': 'id,name,formattedAddress,displayName,location' },
    })).toBe('PLACES_DETAILS');
  });
  it('puts direct and reverse geocoding in the same budget', () => {
    expect(googleBudgetSkuForRequest('https://maps.googleapis.com/maps/api/geocode/json?address=test')).toBe('GEOCODING');
    expect(googleBudgetSkuForRequest('https://maps.googleapis.com/maps/api/geocode/json?latlng=3,-76')).toBe('GEOCODING');
  });
  it('rejects unknown endpoints, hosts, credentials, ports and methods', () => {
    for (const url of ['https://example.org/v1/places:searchText', 'http://places.googleapis.com/v1/places:searchText',
      'https://places.googleapis.com:8443/v1/places:searchText', 'https://user:pass@places.googleapis.com/v1/places:searchText',
      'https://places.googleapis.com/v1/places:searchNearby', 'https://places.googleapis.com/v1/places/id/photos']) {
      expect(googleBudgetSkuForRequest(url, search)).toBeNull();
    }
    expect(googleBudgetSkuForRequest('https://places.googleapis.com/v1/places:searchText', { ...search, method: 'GET' })).toBeNull();
  });
  it('rejects missing, wildcard and higher-tier masks', () => {
    for (const fields of ['', '*', 'places.id,places.rating', 'places.id,places.regularOpeningHours', 'places.displayName,*']) {
      expect(googleBudgetSkuForRequest('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST', headers: { 'X-Goog-FieldMask': fields },
      })).toBeNull();
    }
  });
  it('permits only the existing non-traffic single-route request', () => {
    const body = { origin: { location: { latLng: { latitude: 3, longitude: -76 } } },
      destination: { location: { latLng: { latitude: 3.1, longitude: -76.1 } } },
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', languageCode: 'es-CO', units: 'METRIC' };
    const request = (data: unknown) => ({ method: 'POST', headers: { 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration' }, body: JSON.stringify(data) });
    const url = 'https://routes.googleapis.com/directions/v2:computeRoutes';
    expect(googleBudgetSkuForRequest(url, request(body))).toBe('ROUTING');
    for (const other of [{ ...body, routingPreference: 'TRAFFIC_AWARE' }, { ...body, computeAlternativeRoutes: true },
      { ...body, intermediates: [] }, { ...body, extraComputations: ['TOLLS'] }, { ...body, travelMode: 'TWO_WHEELER' }]) {
      expect(googleBudgetSkuForRequest(url, request(other))).toBeNull();
    }
  });
});

describe('Pacific billing-month rollover safety', () => {
  it('blocks the five minutes on either side of winter/summer/year rollover', () => {
    for (const text of ['2026-12-01T07:55:00Z', '2026-12-01T08:04:59Z',
      '2026-07-01T06:59:59Z', '2026-07-01T07:00:01Z', '2027-01-01T07:59:59Z', '2027-01-01T08:00:00Z']) {
      expect(googleBudgetDispatchWindowAllowed(new Date(text))).toBe(false);
    }
    for (const text of ['2026-12-01T07:54:59Z', '2026-12-01T08:05:00Z', '2026-07-01T07:05:00Z', '2026-11-09T12:00:00Z']) {
      expect(googleBudgetDispatchWindowAllowed(new Date(text))).toBe(true);
    }
    expect(googleBudgetDispatchWindowAllowed(new Date('invalid'))).toBe(false);
  });
});
