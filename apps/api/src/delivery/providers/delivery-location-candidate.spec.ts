import { InMemoryExternalCache } from './in-memory-external-cache';
import { readLocationCandidate, storeLocationCandidate } from './delivery-location-candidate';
import type { GeocodeResult } from './provider-types';

describe('server-held delivery location evidence', () => {
  const origin = { latitude: 3.2546323, longitude: -76.5565635 };
  const result: GeocodeResult = {
    provider: 'openrouteservice', latitude: 3.258, longitude: -76.542,
    formattedAddress: 'Carrera 22 # 8-04, Jamundí', confidence: 'HIGH', matchQuality: 'EXACT',
    warnings: [], rawSummary: { precisionLayer: 'address' },
  };
  afterEach(() => jest.restoreAllMocks());

  it('resolves only a stored precise candidate for the same origin', async () => {
    const cache = new InMemoryExternalCache();
    const stored = await storeLocationCandidate(cache, result, origin);
    expect(await readLocationCandidate(cache, stored.placeId!, origin)).toMatchObject({ latitude: result.latitude });
    expect(await readLocationCandidate(cache, stored.placeId!, { ...origin, latitude: 3.3 })).toBeNull();
    expect(await readLocationCandidate(cache, 'ors-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', origin)).toBeNull();
    expect(await readLocationCandidate(undefined, stored.placeId!, origin)).toBeNull();
  });

  it('expires even when a cache incorrectly retains an old entry', async () => {
    const cache = new InMemoryExternalCache();
    const stored = await storeLocationCandidate(cache, result, origin);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
    expect(await readLocationCandidate(cache, stored.placeId!, origin)).toBeNull();
  });

  it('never stores a city centroid or malformed coordinates as selection evidence', async () => {
    const cache = new InMemoryExternalCache();
    await expect(storeLocationCandidate(cache, { ...result, rawSummary: { precisionLayer: 'locality' } }, origin)).rejects.toThrow('LOCATION_PRECISION_REQUIRED');
    await expect(storeLocationCandidate(cache, { ...result, latitude: 999 }, origin)).rejects.toThrow('LOCATION_PRECISION_REQUIRED');
  });
});
