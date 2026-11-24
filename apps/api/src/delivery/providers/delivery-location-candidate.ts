import { randomUUID } from 'node:crypto';
import type { ExternalCache, ExternalCacheLookup } from './external-cache.interface';
import type { DeliveryLocationResolveResult, GeocodeResult } from './provider-types';

type Origin = { latitude: number | null; longitude: number | null };
type Candidate = DeliveryLocationResolveResult & { expiresAt: number; precision: 'address' | 'venue' };
const TTL_SECONDS = 600;

function lookup(id: string, origin: Origin): ExternalCacheLookup {
  return {
    provider: 'openrouteservice', cacheType: 'PLACE_DETAILS',
    cacheKey: `ors-precise-v1:${origin.latitude}:${origin.longitude}:${id}`,
  };
}

export async function storeLocationCandidate(cache: ExternalCache, result: GeocodeResult, origin: Origin) {
  const precision = (result.rawSummary as { precisionLayer?: string } | undefined)?.precisionLayer;
  if (!['address', 'venue'].includes(precision ?? '') ||
      !['EXACT', 'STRONG'].includes(result.matchQuality) || !result.formattedAddress ||
      !validPoint(result.latitude, result.longitude)) throw new Error('LOCATION_PRECISION_REQUIRED');
  const placeId = `ors-${randomUUID()}`;
  const candidate: Candidate = {
    provider: 'openrouteservice', placeId, formattedAddress: result.formattedAddress,
    latitude: result.latitude, longitude: result.longitude, confidence: result.confidence,
    precision: precision as Candidate['precision'], expiresAt: Date.now() + TTL_SECONDS * 1000,
  };
  await cache.set(lookup(placeId, origin), candidate, TTL_SECONDS);
  return candidate;
}

export async function readLocationCandidate(cache: ExternalCache | undefined, id: string | undefined, origin: Origin) {
  if (!cache || !id || !/^ors-[a-f0-9-]{36}$/.test(id)) return null;
  const candidate = await cache.get<Candidate>(lookup(id, origin));
  if (!candidate || candidate.provider !== 'openrouteservice' || candidate.placeId !== id ||
      candidate.expiresAt <= Date.now() || !['address', 'venue'].includes(candidate.precision) ||
      !validPoint(candidate.latitude, candidate.longitude) || !candidate.formattedAddress) return null;
  return candidate;
}

function validPoint(latitude: number | null, longitude: number | null) {
  return latitude != null && longitude != null && Number.isFinite(latitude) && Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}
