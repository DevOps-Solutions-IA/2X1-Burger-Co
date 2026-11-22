import { fetchJsonWithTimeout } from './provider-http';

describe('Google HTTP admission barrier', () => {
  const originalFetch = global.fetch;
  const url = 'https://maps.googleapis.com/maps/api/geocode/json?address=synthetic';
  beforeEach(() => { jest.useFakeTimers({ now: new Date('2026-11-09T12:00:00Z') }); });
  afterEach(() => { global.fetch = originalFetch; jest.useRealTimers(); });
  it('does not send Google traffic without a budget guard', async () => {
    global.fetch = jest.fn();
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('cannot bypass the barrier by changing the provider label', async () => {
    global.fetch = jest.fn();
    await expect(fetchJsonWithTimeout('other-provider', url, 100, 'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('rejects trailing-dot Google hosts even with a different provider label', async () => {
    global.fetch = jest.fn();
    await expect(fetchJsonWithTimeout('other-provider', 'https://maps.googleapis.com./maps/api/geocode/json?address=synthetic',
      100, 'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('sends the immutable classified snapshot even if the caller changes headers/body during admission', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const headers = new Headers({ 'X-Goog-FieldMask': 'places.id,places.displayName' });
    const init = { method: 'POST', headers, body: JSON.stringify({ textQuery: 'Synthetic address' }) };
    const body = init.body;
    const admission = async () => { headers.set('X-Goog-FieldMask', 'places.rating,places.reviews'); init.body = 'changed after admission'; };
    await fetchJsonWithTimeout('google', 'https://places.googleapis.com/v1/places:searchText', 100, 'GEOCODING_UNAVAILABLE', init, admission);
    const sent = (global.fetch as jest.Mock).mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(sent.headers).get('X-Goog-FieldMask')).toBe('places.id,places.displayName');
    expect(sent.body).toBe(body);
  });
  it('does not allow unbudgeted redirect following through non-Google providers', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: url } }));
    await expect(fetchJsonWithTimeout('other-provider', 'https://example.org/redirect', 100, 'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning: 'GEOCODING_UNAVAILABLE' });
    expect((global.fetch as jest.Mock).mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
  it('preserves typed quota-denied errors without sending', async () => {
    const { DeliveryProviderError } = await import('./provider-errors');
    global.fetch = jest.fn();
    const admission = jest.fn().mockRejectedValue(new DeliveryProviderError('exhausted', 'PROVIDER_QUOTA_HARD_LIMIT', 'google'));
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE', undefined, admission)).rejects.toMatchObject({ warning: 'PROVIDER_QUOTA_HARD_LIMIT' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('blocks month rollover and a reservation whose dispatch window expired', async () => {
    global.fetch = jest.fn(); const admission = jest.fn().mockResolvedValue(undefined);
    jest.setSystemTime(new Date('2026-12-01T07:59:00Z'));
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE', undefined, admission)).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(admission).not.toHaveBeenCalled();
    jest.setSystemTime(new Date('2026-11-09T12:00:00Z'));
    admission.mockImplementation(async () => { jest.setSystemTime(new Date('2026-11-09T12:00:16Z')); });
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE', undefined, admission)).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('reserves before fetch and rejects quota exhaustion without a request', async () => {
    global.fetch = jest.fn();
    const admission = jest.fn().mockRejectedValue(new Error('budget denied'));
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE', undefined, admission)).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(admission).toHaveBeenCalledWith('GEOCODING');
    expect(global.fetch).not.toHaveBeenCalled();
  });
  it('counts every attempted HTTP call, including failures, and never releases reservations', async () => {
    const admission = jest.fn().mockResolvedValue(undefined);
    const fetch = jest.fn().mockRejectedValueOnce(new Error('network failure'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'OK' }), { status: 200 }));
    global.fetch = fetch;
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE', undefined, admission)).rejects.toMatchObject({ warning: 'GEOCODING_UNAVAILABLE' });
    await expect(fetchJsonWithTimeout('google', url, 100, 'GEOCODING_UNAVAILABLE', undefined, admission)).resolves.toEqual({ status: 'OK' });
    expect(admission).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(admission.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]!);
    expect(fetch.mock.calls[1]?.[1]?.redirect).toBe('error');
  });
  it('rejects a request with an unknown billing shape before admission', async () => {
    global.fetch = jest.fn(); const admission = jest.fn();
    await expect(fetchJsonWithTimeout('google', 'https://places.googleapis.com/v1/places:searchNearby', 100,
      'GEOCODING_UNAVAILABLE', { method: 'POST' }, admission)).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(global.fetch).not.toHaveBeenCalled(); expect(admission).not.toHaveBeenCalled();
  });
  it('does not change the non-Google provider path', async () => {
    global.fetch = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(fetchJsonWithTimeout('openrouteservice', 'https://api.openrouteservice.org/test', 100, 'GEOCODING_UNAVAILABLE')).resolves.toEqual({});
  });
});
