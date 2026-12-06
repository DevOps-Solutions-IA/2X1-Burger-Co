import { createHash } from 'node:crypto';
import type { ExternalCache, ExternalCacheLookup } from './external-cache.interface';
import type { DeliveryLocationResolveResult } from './provider-types';

// Place IDs are opaque and case-sensitive. Coordinates use the same precision as OrderTicket Decimal(10,7).
export const googlePlaceId = (id: string) => id.trim().replace(/^places\//, '');
export function googlePlaceLookup(id: string): ExternalCacheLookup {
  return { provider: 'google', cacheType: 'PLACE_DETAILS', cacheKey: `details-v2:${createHash('sha256').update(googlePlaceId(id)).digest('hex')}` };
}
export function canonicalGoogleCandidate(value: DeliveryLocationResolveResult | null, id: string): DeliveryLocationResolveResult | null {
  if (!value || value.provider !== 'google' || value.placeId !== googlePlaceId(id) ||
      typeof value.formattedAddress !== 'string' || !value.formattedAddress.trim() ||
      typeof value.latitude !== 'number' || !Number.isFinite(value.latitude) || Math.abs(value.latitude) > 90 ||
      typeof value.longitude !== 'number' || !Number.isFinite(value.longitude) || Math.abs(value.longitude) > 180 ||
      !['HIGH', 'MEDIUM'].includes(value.confidence)) return null;
  return { ...value, latitude: Number(value.latitude.toFixed(7)), longitude: Number(value.longitude.toFixed(7)) };
}
export async function readGoogleCandidate(cache: ExternalCache | undefined, id: string) {
  if (!cache || !googlePlaceId(id)) return null;
  const current = await cache.get<DeliveryLocationResolveResult>(googlePlaceLookup(id));
  // Existing records remain readable only when their opaque identity matches exactly. No TTL extension.
  if (current) return canonicalGoogleCandidate(current, id);
  const legacyKey = googlePlaceId(id).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return canonicalGoogleCandidate(await cache.get<DeliveryLocationResolveResult>({ provider: 'google', cacheType: 'PLACE_DETAILS', cacheKey: `details-v1:${legacyKey}` }), id);
}
