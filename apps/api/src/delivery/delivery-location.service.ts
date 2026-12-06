import { Injectable, Optional } from '@nestjs/common';
import type { ExternalCacheLookup } from './providers/external-cache.interface';
import { PrismaExternalCache } from './providers/prisma-external-cache';
import { DeliveryProviderUsageService } from './providers/delivery-provider-usage.service';
import { DeliveryProviderError, warningFromError } from './providers/provider-errors';
import { fetchJsonWithTimeout } from './providers/provider-http';
import { GoogleGeocodingProvider } from './providers/google-geocoding.provider';
import type { DeliveryLocationResolveResult, DeliveryLocationSuggestion } from './providers/provider-types';
import { matchLocalZone } from './providers/local-zone-match';
import { DeliveryOriginSettingsService } from './providers/delivery-origin-settings.service';
import { OpenRouteServiceGeocodingProvider } from './providers/openrouteservice-geocoding.provider';
import { readLocationCandidate, storeLocationCandidate } from './providers/delivery-location-candidate';
import { GoogleRequestBudgetService } from './providers/google-request-budget.service';
import type { GoogleBudgetAdmission } from './providers/google-request-policy';
import { canonicalGoogleCandidate, googlePlaceId, googlePlaceLookup, readGoogleCandidate } from './providers/google-place-candidate';

const PLACE_SEARCH_TTL_SECONDS = 7 * 24 * 60 * 60;
const PLACE_DETAILS_TTL_SECONDS = 30 * 24 * 60 * 60;

type GooglePlaceSearchResponse = {
  places?: GooglePlace[];
};

type GooglePlace = {
  id?: string;
  name?: string;
  formattedAddress?: string;
  shortFormattedAddress?: string;
  displayName?: { text?: string };
  location?: { latitude?: number; longitude?: number };
};

@Injectable()
export class DeliveryLocationService {
  constructor(
    @Optional() private readonly cache?: PrismaExternalCache,
    @Optional() private readonly providerUsage?: DeliveryProviderUsageService,
    @Optional() private readonly originSettings?: DeliveryOriginSettingsService,
    @Optional() private readonly googleBudget?: GoogleRequestBudgetService,
  ) {}

  private readonly reserveGoogleRequest: GoogleBudgetAdmission = async sku => {
    if (!this.googleBudget) throw new DeliveryProviderError('Google budget unavailable', 'PROVIDER_USAGE_UNAVAILABLE', 'google');
    await this.googleBudget.reserve(sku);
  };

  async search(input: {
    query: string;
    city?: string;
    state?: string;
    country?: string;
  }): Promise<{ suggestions: DeliveryLocationSuggestion[]; warnings: string[] }> {
    const warnings = new Set<string>();
    const query = input.query.trim();
    if (query.length < 3) {
      return { suggestions: [], warnings: [] };
    }

    const local = matchLocalZone({ addressText: query, neighborhood: query, reference: query });
    if (local.matched || local.ambiguous) {
      return { suggestions: [], warnings: local.ambiguous ? ['LOCAL_ZONE_AMBIGUOUS'] : [] };
    }

    // Places and routing/geocoding have independent provider selectors.
    // An enabled ORS geocoder must not override an explicitly selected Google search.
    if (process.env.DELIVERY_PLACES_PROVIDER !== 'google' && this.orsEnabled()) return this.searchOrs(input);

    if (process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED === 'true' &&
      process.env.DELIVERY_PLACES_PROVIDER !== 'google' &&
      process.env.DELIVERY_GEOCODING_PROVIDER === 'openrouteservice' && !process.env.OPENROUTESERVICE_API_KEY) {
      return { suggestions: [], warnings: ['PROVIDER_API_KEY_MISSING'] };
    }

    if (!this.googlePlacesEnabled()) {
      if (process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED === 'true' &&
        process.env.DELIVERY_PLACES_PROVIDER === 'google' &&
        process.env.DELIVERY_GOOGLE_PLACES_ENABLED === 'true' && !process.env.GOOGLE_MAPS_API_KEY?.trim()) {
        return { suggestions: [], warnings: ['PROVIDER_API_KEY_MISSING'] };
      }
      return { suggestions: [], warnings: ['EXTERNAL_PROVIDERS_DISABLED'] };
    }

    const origin = await this.originSettings?.resolve();

    const cacheEntry: ExternalCacheLookup = {
      provider: 'google',
      cacheType: 'PLACE_SEARCH',
      cacheKey: [
        'places-v1',
        normalizeCachePart(query),
        normalizeCachePart(input.city || 'Jamundí'),
        normalizeCachePart(input.state || 'Valle del Cauca'),
        normalizeCachePart(input.country || 'Colombia'),
        origin?.configured ? `origin:${origin.latitude!.toFixed(5)}:${origin.longitude!.toFixed(5)}` : 'origin:missing',
      ].join(':'),
    };
    const cached = await this.readCache<DeliveryLocationSuggestion[]>(cacheEntry, warnings);
    if (cached) {
      return { suggestions: cached, warnings: [...warnings] };
    }

    try {
      const quota = await this.beforeGoogleCall('places');
      quota.warnings.forEach((warning) => warnings.add(warning));
      if (!quota.allowed) {
        return { suggestions: [], warnings: [...warnings] };
      }

      const response = await fetchJsonWithTimeout<GooglePlaceSearchResponse>(
        'google',
        'https://places.googleapis.com/v1/places:searchText',
        this.timeoutMs(),
        'GEOCODING_UNAVAILABLE',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Goog-Api-Key': this.apiKeyOrThrow(),
            'X-Goog-FieldMask': 'places.id,places.name,places.formattedAddress,places.shortFormattedAddress,places.displayName',
          },
          body: JSON.stringify({
            textQuery: fullQuery(query, input),
            languageCode: 'es-CO',
            regionCode: 'CO',
            pageSize: 5,
            ...(origin?.configured ? {
              locationBias: {
                circle: {
                  center: { latitude: origin.latitude!, longitude: origin.longitude! },
                  radius: 12000,
                },
              },
            } : {}),
          }),
        },
        this.reserveGoogleRequest,
      );

      const suggestions = (response.places ?? [])
        .map(toSuggestion)
        .filter((suggestion): suggestion is DeliveryLocationSuggestion => Boolean(suggestion))
        .slice(0, 5);
      await this.providerUsage?.recordSuccess('google', 'places').catch(() => undefined);
      await this.writeCache(cacheEntry, suggestions, PLACE_SEARCH_TTL_SECONDS, warnings);
      return { suggestions, warnings: [...warnings] };
    } catch (error) {
      warnings.add(warningFromError(error, 'GEOCODING_UNAVAILABLE'));
      await this.providerUsage?.recordError('google', 'places', warningFromError(error, 'GEOCODING_UNAVAILABLE')).catch(() => undefined);
      return { suggestions: [], warnings: [...warnings] };
    }
  }

  async resolve(input: {
    provider?: string;
    placeId?: string;
    fallbackText?: string;
  }): Promise<DeliveryLocationResolveResult & { warnings: string[]; humanMessage?: string }> {
    const warnings = new Set<string>();
    if (input.provider === 'openrouteservice') {
      if (!this.orsEnabled()) return blockedResolve(['EXTERNAL_PROVIDERS_DISABLED']);
      try {
        const origin = await this.originSettings?.resolve();
        const candidate = await readLocationCandidate(this.cache, input.placeId, {
          latitude: origin?.latitude ?? null, longitude: origin?.longitude ?? null,
        });
        return candidate ? {
          provider: candidate.provider, placeId: candidate.placeId,
          formattedAddress: candidate.formattedAddress, latitude: candidate.latitude,
          longitude: candidate.longitude, confidence: candidate.confidence, warnings: [],
        } : blockedResolve(['DELIVERY_LOCATION_EXPIRED']);
      } catch {
        return blockedResolve(['CACHE_UNAVAILABLE']);
      }
    }
    if (!this.googleResolveEnabled()) {
      return blockedResolve(['EXTERNAL_PROVIDERS_DISABLED']);
    }

    if (input.placeId) {
      const cacheEntry = googlePlaceLookup(input.placeId);
      if (!this.cache) return blockedResolve(['CACHE_UNAVAILABLE']);
      try {
        const cached = await readGoogleCandidate(this.cache, input.placeId);
        if (cached) return { ...cached, warnings: [...warnings] };
      } catch { return blockedResolve(['CACHE_UNAVAILABLE']); }

      try {
        const quota = await this.beforeGoogleCall('place-details');
        quota.warnings.forEach((warning) => warnings.add(warning));
        if (!quota.allowed) return blockedResolve([...warnings]);

        const placeName = `places/${googlePlaceId(input.placeId)}`;
        const place = await fetchJsonWithTimeout<GooglePlace>(
          'google',
          `https://places.googleapis.com/v1/${encodeURIComponentPlaceName(placeName)}`,
          this.timeoutMs(),
          'GEOCODING_UNAVAILABLE',
          {
            headers: {
              'X-Goog-Api-Key': this.apiKeyOrThrow(),
              'X-Goog-FieldMask': 'id,name,formattedAddress,displayName,location',
            },
          },
          this.reserveGoogleRequest,
        );
        const resolved = canonicalGoogleCandidate(toResolvedLocation(place), input.placeId);
        if (!resolved) return blockedResolve(['GEOCODING_NOT_FOUND']);
        await this.providerUsage?.recordSuccess('google', 'place-details').catch(() => undefined);
        // The persisted JSON number may differ by an IEEE-754 ULP after a Prisma/PostgreSQL round trip.
        // The authoritative coordinates returned to the client must come from durable storage,
        // not the pre-write provider response. A failed write/read must never yield a usable selection.
        if (!this.cache) return blockedResolve(['CACHE_UNAVAILABLE']);
        try {
          await this.cache.set(cacheEntry, resolved, PLACE_DETAILS_TTL_SECONDS);
          const persisted = await this.cache.get<DeliveryLocationResolveResult>(cacheEntry);
          if (!persisted || !canonicalGoogleCandidate(persisted, input.placeId) ||
              persisted.formattedAddress !== resolved.formattedAddress ||
              persisted.latitude !== resolved.latitude || persisted.longitude !== resolved.longitude) {
            return blockedResolve(['CACHE_UNAVAILABLE']);
          }
          return { ...persisted, warnings: [...warnings] };
        } catch {
          return blockedResolve(['CACHE_UNAVAILABLE']);
        }
      } catch (error) {
        warnings.add(warningFromError(error, 'GEOCODING_UNAVAILABLE'));
        await this.providerUsage?.recordError('google', 'place-details', warningFromError(error, 'GEOCODING_UNAVAILABLE')).catch(() => undefined);
        return blockedResolve([...warnings]);
      }
    }

    if (input.fallbackText?.trim()) {
      const origin = await this.originSettings?.resolve();
      return this.resolveByFallbackText(input.fallbackText.trim(), warnings, origin?.configured
        ? { latitude: origin.latitude!, longitude: origin.longitude! }
        : null);
    }

    return blockedResolve(['DESTINATION_MISSING']);
  }

  private orsEnabled() {
    return process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED === 'true' &&
      process.env.DELIVERY_GEOCODING_PROVIDER === 'openrouteservice' && Boolean(process.env.OPENROUTESERVICE_API_KEY);
  }

  private async searchOrs(input: { query: string; city?: string; state?: string; country?: string }) {
    const warnings = new Set<string>();
    if (!this.cache) return { suggestions: [], warnings: ['CACHE_UNAVAILABLE'] };
    try {
      const origin = await this.originSettings?.resolve();
      const quota = this.providerUsage ? await this.providerUsage.beforeCall(
        'openrouteservice', 'geocoding', optionalPositiveNumber(process.env.DELIVERY_ORS_DAILY_LIMIT),
      ) : { allowed: true, warnings: [] as string[] };
      quota.warnings.forEach((warning) => warnings.add(warning));
      if (!quota.allowed) return { suggestions: [], warnings: [...warnings] };
      const provider = new OpenRouteServiceGeocodingProvider(
        this.timeoutMs(), process.env.OPENROUTESERVICE_API_KEY,
      );
      const candidates = await provider.searchCandidates({
        addressText: input.query.trim(), city: input.city || 'Jamundí',
        state: input.state || 'Valle del Cauca', country: input.country || 'Colombia',
        focus: origin?.configured ? { latitude: origin.latitude!, longitude: origin.longitude! } : null,
      });
      await this.providerUsage?.recordSuccess('openrouteservice', 'geocoding').catch(() => undefined);
      const suggestions: DeliveryLocationSuggestion[] = [];
      for (const result of candidates) {
        const stored = await storeLocationCandidate(this.cache, result, {
          latitude: origin?.latitude ?? null, longitude: origin?.longitude ?? null,
        });
        suggestions.push({ provider: stored.provider, placeId: stored.placeId!, label: stored.formattedAddress!,
          mainText: stored.formattedAddress!, secondaryText: '', confidence: stored.confidence });
      }
      return { suggestions, warnings: [...warnings] };
    } catch (error) {
      const warning = warningFromError(error, 'GEOCODING_UNAVAILABLE');
      await this.providerUsage?.recordError('openrouteservice', 'geocoding', warning).catch(() => undefined);
      return { suggestions: [], warnings: [...warnings, warning] };
    }
  }

  private async resolveByFallbackText(
    fallbackText: string,
    warnings: Set<string>,
    focus: { latitude: number; longitude: number } | null,
  ) {
    try {
      const quota = await this.beforeGoogleCall('geocoding');
      quota.warnings.forEach((warning) => warnings.add(warning));
      if (!quota.allowed) return blockedResolve([...warnings]);
      const geocoder = new GoogleGeocodingProvider(this.timeoutMs(), this.apiKeyOrThrow(), undefined, this.reserveGoogleRequest);
      const result = await geocoder.geocodeAddress({
        addressText: fallbackText,
        city: 'Jamundí',
        state: 'Valle del Cauca',
        country: 'Colombia',
        focus,
      });
      if (result.latitude == null || result.longitude == null || result.confidence === 'LOW') {
        return blockedResolve(['GEOCODING_NOT_FOUND']);
      }
      await this.providerUsage?.recordSuccess('google', 'geocoding').catch(() => undefined);
      return {
        provider: 'google',
        placeId: null,
        formattedAddress: result.formattedAddress ?? null,
        latitude: result.latitude,
        longitude: result.longitude,
        confidence: result.confidence,
        warnings: [...warnings],
      };
    } catch (error) {
      warnings.add(warningFromError(error, 'GEOCODING_UNAVAILABLE'));
      await this.providerUsage?.recordError('google', 'geocoding', warningFromError(error, 'GEOCODING_UNAVAILABLE')).catch(() => undefined);
      return blockedResolve([...warnings]);
    }
  }

  private googlePlacesEnabled() {
    return process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED === 'true' &&
      process.env.DELIVERY_PLACES_PROVIDER === 'google' &&
      process.env.DELIVERY_GOOGLE_PLACES_ENABLED === 'true' && Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim());
  }

  private googleResolveEnabled() {
    return process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED === 'true' &&
      process.env.DELIVERY_GOOGLE_GEOCODING_ENABLED === 'true' && Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim());
  }

  private apiKeyOrThrow() {
    const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
    if (!key) {
      throw new DeliveryProviderError('Google Maps API key missing', 'PROVIDER_API_KEY_MISSING', 'google');
    }
    return key;
  }

  private timeoutMs() {
    const value = Number(process.env.DELIVERY_GOOGLE_TIMEOUT_MS ?? process.env.DELIVERY_EXTERNAL_TIMEOUT_MS ?? 3000);
    return Number.isFinite(value) && value > 0 ? value : 3000;
  }

  private async beforeGoogleCall(endpoint: string) {
    if (!this.providerUsage) return { allowed: true, warnings: [] as string[] };
    return this.providerUsage.beforeCall('google', endpoint, optionalPositiveNumber(process.env.DELIVERY_GOOGLE_DAILY_LIMIT));
  }

  private async readCache<T>(entry: ExternalCacheLookup, warnings: Set<string>) {
    if (!this.cache) return null;
    try {
      return await this.cache.get<T>(entry);
    } catch {
      warnings.add('CACHE_UNAVAILABLE');
      return null;
    }
  }

  private async writeCache<T>(entry: ExternalCacheLookup, value: T, ttlSeconds: number, warnings: Set<string>) {
    if (!this.cache) return;
    try {
      await this.cache.set(entry, value, ttlSeconds);
    } catch {
      warnings.add('CACHE_UNAVAILABLE');
    }
  }
}

function fullQuery(query: string, input: { city?: string; state?: string; country?: string }) {
  return [query, input.city || 'Jamundí', input.state || 'Valle del Cauca', input.country || 'Colombia']
    .map((part) => part.trim())
    .filter(Boolean)
    .join(', ');
}

function toSuggestion(place: GooglePlace): DeliveryLocationSuggestion | null {
  const placeId = place.id ?? place.name?.replace(/^places\//, '');
  const label = place.formattedAddress ?? place.shortFormattedAddress ?? place.displayName?.text;
  if (!placeId || !label) return null;
  const mainText = place.displayName?.text ?? label.split(',')[0]?.trim() ?? label;
  const secondaryText = label.split(',').slice(1).join(',').trim() || 'Jamundí, Valle del Cauca';
  return {
    provider: 'google',
    placeId,
    label,
    mainText,
    secondaryText,
    confidence: 'HIGH',
  };
}

function toResolvedLocation(place: GooglePlace): DeliveryLocationResolveResult {
  const latitude = place.location?.latitude ?? null;
  const longitude = place.location?.longitude ?? null;
  return {
    provider: 'google',
    placeId: place.id ?? place.name?.replace(/^places\//, '') ?? null,
    formattedAddress: place.formattedAddress ?? place.shortFormattedAddress ?? place.displayName?.text ?? null,
    latitude,
    longitude,
    confidence: latitude != null && longitude != null ? 'HIGH' : 'LOW',
  };
}

function blockedResolve(warnings: string[]): DeliveryLocationResolveResult & { warnings: string[]; humanMessage: string } {
  return {
    provider: 'google',
    placeId: null,
    formattedAddress: null,
    latitude: null,
    longitude: null,
    confidence: 'LOW',
    warnings,
    humanMessage: 'Selecciona una dirección sugerida o agrega más detalle.',
  };
}

function normalizeCachePart(value: string | null | undefined) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function encodeURIComponentPlaceName(placeName: string) {
  return placeName.split('/').map(encodeURIComponent).join('/');
}

function optionalPositiveNumber(value: string | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
