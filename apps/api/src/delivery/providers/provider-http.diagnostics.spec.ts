import { fetchJsonWithTimeout } from './provider-http';

describe('Non-Google provider failure classification', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it.each([[401, 'PROVIDER_ACCESS_DENIED'], [403, 'PROVIDER_ACCESS_DENIED'],
    [429, 'PROVIDER_RATE_LIMITED'], [503, 'GEOCODING_UNAVAILABLE']])('classifies status %s without exposing provider response bodies', async (status, warning) => {
    global.fetch = jest.fn().mockResolvedValue(new Response('synthetic-private-body', { status: Number(status) }));
    await expect(fetchJsonWithTimeout('openrouteservice', 'https://api.openrouteservice.org/test', 100,
      'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning });
  });
  it('distinguishes a provider timeout from an ordinary connection failure', async () => {
    global.fetch = jest.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('synthetic abort')), { once: true });
    }));
    await expect(fetchJsonWithTimeout('openrouteservice', 'https://api.openrouteservice.org/test', 5,
      'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning: 'PROVIDER_TIMEOUT' });
    global.fetch = jest.fn().mockRejectedValue(new Error('synthetic connection failure'));
    await expect(fetchJsonWithTimeout('openrouteservice', 'https://api.openrouteservice.org/test', 100,
      'GEOCODING_UNAVAILABLE')).rejects.toMatchObject({ warning: 'GEOCODING_UNAVAILABLE' });
  });
});
