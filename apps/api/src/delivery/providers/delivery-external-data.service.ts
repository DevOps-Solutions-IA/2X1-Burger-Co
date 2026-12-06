import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import type { ExternalCache, ExternalCacheLookup } from './external-cache.interface';
import { InMemoryExternalCache } from './in-memory-external-cache';
import { matchLocalZone } from './local-zone-match';
import { DeliveryProviderError, warningFromError } from './provider-errors';
import type { GeocodingProvider } from './geocoding-provider.interface';
import type { RoutingProvider } from './routing-provider.interface';
import type {
  DeliveryContextRequest,
  DeliveryContextResult,
  DeliveryDestinationContext,
  DeliveryLocationResolveResult,
  DeliveryOriginContext,
  GeocodeResult,
  ProviderConfidence,
  RouteResult,
  WeatherResult,
} from './provider-types';
import type { WeatherProvider } from './weather-provider.interface';
import { NominatimGeocodingProvider } from './nominatim-geocoding.provider';
import { OpenMeteoWeatherProvider } from './open-meteo-weather.provider';
import { GoogleGeocodingProvider } from './google-geocoding.provider';
import { GoogleRoutesProvider } from './google-routes.provider';
import { OpenRouteServiceGeocodingProvider } from './openrouteservice-geocoding.provider';
import { OpenRouteServiceRoutingProvider } from './openrouteservice-routing.provider';
import { OsrmRoutingProvider } from './osrm-routing.provider';
import { PrismaExternalCache } from './prisma-external-cache';
import { DeliveryProviderUsageService } from './delivery-provider-usage.service';
import { DeliveryOriginSettingsService, type ResolvedDeliveryOrigin } from './delivery-origin-settings.service';
import { readLocationCandidate } from './delivery-location-candidate';
import { GoogleRequestBudgetService } from './google-request-budget.service';
import type { GoogleBudgetAdmission } from './google-request-policy';

const WEATHER_TTL_SECONDS = 15 * 60;
const GEOCODE_TTL_SECONDS = 90 * 24 * 60 * 60;
const ROUTE_TTL_SECONDS = 14 * 24 * 60 * 60;

type DeliveryExternalDataProviders = {
  weatherProvider?: WeatherProvider;
  geocodingProvider?: GeocodingProvider;
  routingProvider?: RoutingProvider;
};

type DeliveryExternalDataOptions = DeliveryExternalDataProviders & {
  cache?: ExternalCache;
  providersEnabled?: boolean;
  originSettings?: Pick<DeliveryOriginSettingsService, 'resolve'>;
  origin?: {
    latitude?: number | null;
    longitude?: number | null;
    label?: string | null;
    address?: string | null;
  };
};

@Injectable()
export class DeliveryExternalDataService {
  private cache: ExternalCache = new InMemoryExternalCache();
  private providersEnabled = false;
  private googleCredentialMissing = false;
  private weatherProvider?: WeatherProvider;
  private geocodingProvider?: GeocodingProvider;
  private routingProvider?: RoutingProvider;
  private originOverride?: DeliveryExternalDataOptions['origin'];
  private originSettings?: Pick<DeliveryOriginSettingsService, 'resolve'>;

  constructor(
    @Optional() private readonly prismaExternalCache?: PrismaExternalCache,
    @Optional() private readonly providerUsage?: DeliveryProviderUsageService,
    @Optional() originSettings?: DeliveryOriginSettingsService,
    @Optional() private readonly googleBudget?: GoogleRequestBudgetService,
  ) {
    this.originSettings = originSettings;
    this.configureFromEnvironment();
    if (process.env.DELIVERY_CACHE_ENABLED !== 'false' && this.prismaExternalCache) {
      this.cache = this.prismaExternalCache;
    }
  }

  private readonly reserveGoogleRequest: GoogleBudgetAdmission = async sku => {
    if (!this.googleBudget) throw new DeliveryProviderError('Google budget unavailable', 'PROVIDER_USAGE_UNAVAILABLE', 'google');
    await this.googleBudget.reserve(sku);
  };

  static createForTesting(options: DeliveryExternalDataOptions) {
    const service = new DeliveryExternalDataService();
    service.cache = options.cache ?? new InMemoryExternalCache();
    service.providersEnabled = options.providersEnabled ?? true;
    service.weatherProvider = options.weatherProvider;
    service.geocodingProvider = options.geocodingProvider;
    service.routingProvider = options.routingProvider;
    service.originOverride = options.origin;
    service.originSettings = options.originSettings;
    return service;
  }

  async resolveDeliveryContext(request: DeliveryContextRequest): Promise<DeliveryContextResult> {
    const warnings = new Set<string>();
    let verifiedSelection: DeliveryContextResult['verifiedSelection'];
    const configuredOrigin = await this.resolveOrigin();
    const origin = toDeliveryOriginContext(configuredOrigin);
    if (request.locationProvider === 'openrouteservice') {
      if (!this.providersEnabled || process.env.DELIVERY_GEOCODING_PROVIDER !== 'openrouteservice' || !process.env.OPENROUTESERVICE_API_KEY) {
        throw new BadRequestException({ code: 'EXTERNAL_PROVIDERS_DISABLED', message: 'El proveedor de direcciones no está habilitado.' });
      }
      const candidate = await readLocationCandidate(this.prismaExternalCache, request.locationPlaceId, origin);
      if (!candidate || candidate.formattedAddress !== request.addressText?.trim() ||
          candidate.formattedAddress !== request.locationFormattedAddress?.trim() ||
          candidate.latitude !== request.latitude || candidate.longitude !== request.longitude) {
        throw new BadRequestException({ code: 'DELIVERY_LOCATION_EXPIRED', message: 'Selecciona de nuevo la dirección sugerida para cotizar.' });
      }
      request = { ...request, latitude: candidate.latitude!, longitude: candidate.longitude!,
        locationConfidence: candidate.confidence };
      verifiedSelection = 'ORS_PLACE';
    }
    if (request.locationProvider === 'google') {
      if (!this.providersEnabled || process.env.DELIVERY_PLACES_PROVIDER !== 'google' ||
          process.env.DELIVERY_GOOGLE_PLACES_ENABLED !== 'true' ||
          process.env.DELIVERY_GOOGLE_GEOCODING_ENABLED !== 'true' || !process.env.GOOGLE_MAPS_API_KEY?.trim()) {
        throw new BadRequestException({ code: 'EXTERNAL_PROVIDERS_DISABLED', message: 'El proveedor de direcciones no está habilitado.' });
      }
      const placeId = request.locationPlaceId?.trim();
      let candidate: DeliveryLocationResolveResult | null;
      try {
        candidate = placeId ? await (this.prismaExternalCache ?? this.cache).get<DeliveryLocationResolveResult>({
          provider: 'google',
          cacheType: 'PLACE_DETAILS',
          cacheKey: `details-v1:${normalizeCachePart(placeId)}`,
        }) : null;
      } catch {
        throw new BadRequestException({ code: 'CACHE_UNAVAILABLE', message: 'No fue posible validar la dirección seleccionada.' });
      }

      if (!candidate || candidate.provider !== 'google' || candidate.placeId !== placeId ||
          !candidate.formattedAddress?.trim() ||
          candidate.formattedAddress.trim() !== request.locationFormattedAddress?.trim() ||
          candidate.formattedAddress.trim() !== request.addressText?.trim() ||
          !isValidCoordinate(candidate.latitude, candidate.longitude) ||
          !['HIGH', 'MEDIUM', 'LOW'].includes(candidate.confidence) ||
          candidate.latitude !== request.latitude || candidate.longitude !== request.longitude) {
        throw new BadRequestException({ code: 'DELIVERY_LOCATION_EXPIRED', message: 'Selecciona de nuevo la dirección sugerida para cotizar.' });
      }
      request = { ...request, latitude: candidate.latitude!, longitude: candidate.longitude!,
        locationConfidence: candidate.confidence };
      verifiedSelection = 'GOOGLE_PLACE';
    }
    const localZoneMatch = matchLocalZone(request);

    if (!origin.configured) {
      warnings.add('ORIGIN_COORDINATES_MISSING');
    }

    if (localZoneMatch.ambiguous) {
      warnings.add('LOCAL_ZONE_AMBIGUOUS');
    }

    const destination = this.initialDestination(request);
    let geocodingAttempted = false;
    let geocodingResult: GeocodeResult | null = this.locationGeocodingResult(request, destination);

    // Hallazgo 4 fix (fix/delivery-local-free-reverification-20261007, independent-review
    // follow-up): a bare textual zone-alias match used to short-circuit here UNCONDITIONALLY,
    // before ever looking at `destination` — so a `create()` (or any single turn, never edited)
    // that submitted REAL explicit coordinates proving the destination is 42km away, alongside
    // reference text that also happens to match "condados"/"alborada", still got LOCAL_FREE with
    // zero route/distance verification. That is the SAME "textual zone alias overrides trusted
    // spatial data" fraud the edit-flow fix in `orders.service.ts::resolveDeliverySnapshot`
    // closes, but reachable WITHOUT ever going through an edit (no RULE 3 coordinate discard
    // needed at all). An ambiguous match ("cerca de alborada") always short-circuits regardless of
    // coordinates — the TEXT itself is unreliable independent of any GPS, so correcting the
    // address is still required. A clean MATCH only short-circuits here when there is no real
    // destination coordinate to check it against; when one exists, fall through to the normal
    // geocoding-skip/route/weather pipeline below so `DeliveryPricingEngine.quote()` can compare
    // the alias claim against the REAL computed distance (see the matching fix there) instead of
    // trusting the alias blindly.
    if (localZoneMatch.ambiguous || (localZoneMatch.matched && !hasDestinationCoordinates(destination))) {
      return this.buildContextResult({
        origin,
        destination,
        geocodingAttempted,
        verifiedSelection,
        geocodingResult,
        routeAttempted: false,
        routeResult: null,
        haversineReferenceKm: null,
        weatherAttempted: false,
        weatherResult: null,
        localZoneMatch,
        warnings,
      });
    }

    if (!hasDestinationCoordinates(destination) && request.addressText?.trim()) {
      geocodingAttempted = true;
      geocodingResult = await this.resolveGeocoding(request, warnings, origin);
      if (geocodingResult?.matchQuality === 'EXACT' || geocodingResult?.matchQuality === 'STRONG') {
        destination.latitude = geocodingResult.latitude;
        destination.longitude = geocodingResult.longitude;
        destination.neighborhood = geocodingResult.neighborhood ?? destination.neighborhood;
        destination.confidence = geocodingResult.confidence;
      } else if (geocodingResult?.matchQuality === 'AMBIGUOUS') {
        warnings.add('GEOCODING_AMBIGUOUS');
      } else if (geocodingResult?.matchQuality === 'NOT_FOUND') {
        warnings.add('GEOCODING_NOT_FOUND');
      }
    }

    if (!hasDestinationCoordinates(destination) && !request.addressText?.trim()) {
      warnings.add('DESTINATION_MISSING');
    }

    let routeAttempted = false;
    let routeResult: RouteResult | null = null;
    let haversineReferenceKm: number | null = null;

    if (origin.configured && hasDestinationCoordinates(destination)) {
      routeAttempted = true;
      routeResult = await this.resolveRoute(origin, destination, warnings);
      haversineReferenceKm = haversineDistanceKm(
        origin.latitude!,
        origin.longitude!,
        destination.latitude!,
        destination.longitude!,
      );
    }

    let weatherAttempted = false;
    let weatherResult: WeatherResult | null = null;
    if (hasDestinationCoordinates(destination) && this.providersEnabled && this.weatherProvider) {
      weatherAttempted = true;
      weatherResult = await this.resolveWeather(destination, request, warnings);
    }

    const routeUnavailable = routeAttempted && (!routeResult || routeResult.distanceKm == null || routeResult.durationMinutes == null);
    if (routeUnavailable) {
      warnings.add('ROUTING_UNAVAILABLE');
    }

    const requiresManualQuote = this.requiresManualQuote({
      origin,
      destination,
      geocodingResult,
      routeAttempted,
      routeResult,
      warnings,
    });
    return this.buildContextResult({
      origin,
      destination,
      geocodingAttempted,
      verifiedSelection,
      geocodingResult,
      routeAttempted,
      routeResult,
      haversineReferenceKm,
      weatherAttempted,
      weatherResult,
      localZoneMatch,
      warnings,
      requiresManualQuote,
    });
  }

  async getConfiguration() {
    const origin = await this.resolveOrigin();
    const availableProvider = (provider: GeocodingProvider | RoutingProvider | undefined) =>
      provider?.providerName === 'google' && this.googleCredentialMissing ? null : provider?.providerName ?? null;
    const geocoding = availableProvider(this.geocodingProvider);
    const routing = availableProvider(this.routingProvider);
    const quoteReadiness = !origin.configured
      ? origin.source === 'unavailable' ? 'ORIGIN_CONFIGURATION_UNAVAILABLE' : 'ORIGIN_COORDINATES_MISSING'
      : !this.providersEnabled
        ? 'EXTERNAL_PROVIDERS_DISABLED'
        : this.googleCredentialMissing
          ? 'PROVIDER_API_KEY_MISSING'
          : !routing
            ? 'ROUTING_PROVIDER_UNAVAILABLE'
            : 'READY_FOR_DESTINATION';

    return {
      origin,
      providers: {
        enabled: this.providersEnabled,
        geocoding,
        routing,
        weather: this.weatherProvider?.providerName ?? null,
      },
      quoteReadiness,
    };
  }

  private configureFromEnvironment() {
    this.providersEnabled = process.env.DELIVERY_EXTERNAL_PROVIDERS_ENABLED === 'true';
    if (!this.providersEnabled) {
      return;
    }

    const timeoutMs = Number(process.env.DELIVERY_GOOGLE_TIMEOUT_MS ?? process.env.DELIVERY_EXTERNAL_TIMEOUT_MS ?? 3000);
    const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000;

    if ((process.env.DELIVERY_WEATHER_PROVIDER ?? 'openmeteo') === 'openmeteo') {
      this.weatherProvider = new OpenMeteoWeatherProvider(safeTimeoutMs);
    }
    const googleKey = process.env.GOOGLE_MAPS_API_KEY?.trim() || undefined;
    const geocodingProvider = process.env.DELIVERY_GEOCODING_PROVIDER ?? 'openrouteservice';
    const geocodingFallback = process.env.DELIVERY_GEOCODING_FALLBACK_PROVIDER ?? 'nominatim';
    if (geocodingProvider === 'google' && process.env.DELIVERY_GOOGLE_GEOCODING_ENABLED === 'true') {
      this.geocodingProvider = new GoogleGeocodingProvider(safeTimeoutMs, googleKey, undefined, this.reserveGoogleRequest);
      this.googleCredentialMissing ||= !googleKey;
    } else if (geocodingProvider === 'openrouteservice' && process.env.OPENROUTESERVICE_API_KEY) {
      this.geocodingProvider = new OpenRouteServiceGeocodingProvider(
        safeTimeoutMs,
        process.env.OPENROUTESERVICE_API_KEY,
        undefined,
        {
          latitude: parseOptionalNumber(process.env.DELIVERY_ORIGIN_LAT),
          longitude: parseOptionalNumber(process.env.DELIVERY_ORIGIN_LNG),
        },
      );
    } else if (geocodingProvider === 'nominatim' || geocodingFallback === 'nominatim') {
      this.geocodingProvider = new NominatimGeocodingProvider(
        safeTimeoutMs,
        process.env.DELIVERY_GEOCODING_USER_AGENT ?? '2x1burger-delivery-context/1.0',
      );
    }

    const routingProvider = process.env.DELIVERY_ROUTING_PROVIDER ?? 'openrouteservice';
    const routingFallback = process.env.DELIVERY_ROUTING_FALLBACK_PROVIDER ?? 'osrm';
    if (routingProvider === 'google' && process.env.DELIVERY_GOOGLE_ROUTES_ENABLED === 'true') {
      this.routingProvider = new GoogleRoutesProvider(safeTimeoutMs, googleKey, undefined, this.reserveGoogleRequest);
      this.googleCredentialMissing ||= !googleKey;
    } else if (routingProvider === 'openrouteservice' && process.env.OPENROUTESERVICE_API_KEY) {
      this.routingProvider = new OpenRouteServiceRoutingProvider(
        safeTimeoutMs,
        process.env.OPENROUTESERVICE_API_KEY,
      );
    } else if (routingProvider === 'osrm' || routingFallback === 'osrm') {
      this.routingProvider = new OsrmRoutingProvider(safeTimeoutMs);
    }
  }

  private async resolveOrigin(): Promise<ResolvedDeliveryOrigin> {
    if (this.originOverride) {
      const latitude = this.originOverride.latitude ?? null;
      const longitude = this.originOverride.longitude ?? null;
      return {
        latitude,
        longitude,
        label: this.originOverride.label?.trim() || '2X1 Burger Co',
        address: this.originOverride.address?.trim() || null,
        configured: isValidCoordinate(latitude, longitude),
        source: 'settings',
      };
    }
    if (this.originSettings) return this.originSettings.resolve();

    const latitude = parseOptionalNumber(process.env.DELIVERY_ORIGIN_LAT);
    const longitude = parseOptionalNumber(process.env.DELIVERY_ORIGIN_LNG);
    const hasAnyCoordinate = Boolean(process.env.DELIVERY_ORIGIN_LAT?.trim() || process.env.DELIVERY_ORIGIN_LNG?.trim());
    const configured = isValidCoordinate(latitude, longitude);
    return {
      latitude: configured ? latitude : null,
      longitude: configured ? longitude : null,
      label: process.env.DELIVERY_ORIGIN_LABEL?.trim() || '2X1 Burger Co',
      address: process.env.DELIVERY_ORIGIN_ADDRESS?.trim() || null,
      configured,
      source: configured ? 'environment' : hasAnyCoordinate ? 'invalid' : 'missing',
    };
  }

  private initialDestination(request: DeliveryContextRequest): DeliveryDestinationContext {
    const hasCoordinates = isValidCoordinate(request.latitude, request.longitude);
    return {
      latitude: hasCoordinates ? request.latitude! : null,
      longitude: hasCoordinates ? request.longitude! : null,
      addressText: request.addressText?.trim() || null,
      neighborhood: request.neighborhood?.trim() || null,
      confidence: hasCoordinates ? request.locationProvider === 'coordinates' ? 'MEDIUM' : request.locationConfidence ?? 'MEDIUM' : 'LOW',
    };
  }

  private locationGeocodingResult(
    request: DeliveryContextRequest,
    destination: DeliveryDestinationContext,
  ): GeocodeResult | null {
    if (!hasDestinationCoordinates(destination) || !request.locationProvider) {
      return null;
    }

    return {
      provider: request.locationProvider,
      latitude: destination.latitude,
      longitude: destination.longitude,
      formattedAddress: request.locationFormattedAddress ?? request.addressText ?? null,
      neighborhood: destination.neighborhood,
      matchQuality: request.locationProvider === 'coordinates' ? 'STRONG' : request.locationConfidence === 'LOW' ? 'PARTIAL' : 'EXACT',
      confidence: request.locationProvider === 'coordinates' ? 'MEDIUM' : request.locationConfidence ?? 'HIGH',
      warnings: [],
      rawSummary: request.locationPlaceId ? { placeId: 'set' } : { source: 'location' },
    };
  }

  private buildContextResult(input: {
    origin: DeliveryOriginContext;
    destination: DeliveryDestinationContext;
    geocodingAttempted: boolean;
    verifiedSelection?: DeliveryContextResult['verifiedSelection'];
    geocodingResult: GeocodeResult | null;
    routeAttempted: boolean;
    routeResult: RouteResult | null;
    haversineReferenceKm: number | null;
    weatherAttempted: boolean;
    weatherResult: WeatherResult | null;
    localZoneMatch: ReturnType<typeof matchLocalZone>;
    warnings: Set<string>;
    requiresManualQuote?: boolean;
  }): DeliveryContextResult {
    const requiresManualQuote = input.requiresManualQuote ?? this.requiresManualQuote({
      origin: input.origin,
      destination: input.destination,
      geocodingResult: input.geocodingResult,
      routeAttempted: input.routeAttempted,
      routeResult: input.routeResult,
      warnings: input.warnings,
    });
    const confidence = this.resolveOverallConfidence(input.origin, input.destination, input.geocodingResult, input.routeResult, input.warnings);

    return {
      origin: input.origin,
      destination: input.destination,
      ...(input.verifiedSelection && { verifiedSelection: input.verifiedSelection }),
      geocoding: {
        attempted: input.geocodingAttempted,
        result: input.geocodingResult,
      },
      route: {
        attempted: input.routeAttempted,
        distanceKm: input.routeResult?.distanceKm ?? null,
        durationMinutes: input.routeResult?.durationMinutes ?? null,
        result: input.routeResult,
        haversineReferenceKm: input.haversineReferenceKm,
      },
      weather: {
        attempted: input.weatherAttempted,
        isRaining: input.weatherResult?.isRaining ?? null,
        rainIntensity: input.weatherResult?.rainIntensity ?? 'UNKNOWN',
        result: input.weatherResult,
      },
      localZoneMatch: input.localZoneMatch,
      confidence,
      requiresManualQuote,
      warnings: [...input.warnings],
    };
  }

  private async resolveGeocoding(request: DeliveryContextRequest, warnings: Set<string>, origin: DeliveryOriginContext) {
    if (!this.providersEnabled || !this.geocodingProvider) {
      warnings.add('EXTERNAL_PROVIDERS_DISABLED');
      return null;
    }

    const city = request.city?.trim() || process.env.DELIVERY_DEFAULT_CITY?.trim() || 'Jamundí';
    const state = request.state?.trim() || process.env.DELIVERY_DEFAULT_STATE?.trim() || 'Valle del Cauca';
    const country = request.country?.trim() || process.env.DELIVERY_DEFAULT_COUNTRY?.trim() || 'Colombia';
    const cacheEntry: ExternalCacheLookup = {
      provider: this.geocodingProvider.providerName,
      cacheType: 'GEOCODE_ADDRESS',
      cacheKey: [
        'address-v4-precise',
        normalizeCachePart(request.addressText),
        normalizeCachePart(request.neighborhood),
        normalizeCachePart(request.reference),
        normalizeCachePart(city),
        normalizeCachePart(state),
        normalizeCachePart(country),
        'boundary-country:COL',
        origin.configured ? roundCoordinate(origin.latitude!) : 'origin-missing',
        origin.configured ? roundCoordinate(origin.longitude!) : 'origin-missing',
      ].join(':'),
    };
    const cached = await this.readCache<GeocodeResult>(cacheEntry, warnings);
    if (cached) {
      return cached;
    }

    try {
      const quota = await this.beforeProviderCall(this.geocodingProvider.providerName, 'geocoding');
      quota.warnings.forEach((warning) => warnings.add(warning));
      if (!quota.allowed) {
        return null;
      }
      const result = await this.geocodingProvider.geocodeAddress({
        addressText: request.addressText ?? '',
        city,
        state,
        country,
        neighborhood: request.neighborhood,
        reference: request.reference,
        focus: origin.configured
          ? { latitude: origin.latitude!, longitude: origin.longitude! }
          : null,
      });
      await this.providerUsage?.recordSuccess(this.geocodingProvider.providerName, 'geocoding').catch(() => undefined);
      await this.writeCache(cacheEntry, result, GEOCODE_TTL_SECONDS, warnings);
      return result;
    } catch (error) {
      warnings.add(warningFromError(error, 'GEOCODING_UNAVAILABLE'));
      await this.providerUsage?.recordError(this.geocodingProvider.providerName, 'geocoding', warningFromError(error, 'GEOCODING_UNAVAILABLE')).catch(() => undefined);
      return null;
    }
  }

  private async resolveRoute(
    origin: DeliveryOriginContext,
    destination: DeliveryDestinationContext,
    warnings: Set<string>,
  ) {
    if (!this.providersEnabled || !this.routingProvider) {
      warnings.add('EXTERNAL_PROVIDERS_DISABLED');
      return null;
    }

    const cacheEntry: ExternalCacheLookup = {
      provider: this.routingProvider.providerName,
      cacheType: 'ROUTE_DISTANCE',
      cacheKey: [
        'route',
        roundCoordinate(origin.latitude!),
        roundCoordinate(origin.longitude!),
        roundCoordinate(destination.latitude!),
        roundCoordinate(destination.longitude!),
        'MOTORCYCLE',
      ].join(':'),
    };
    const cached = await this.readCache<RouteResult>(cacheEntry, warnings);
    if (cached) {
      return cached;
    }

    try {
      const quota = await this.beforeProviderCall(this.routingProvider.providerName, 'routing');
      quota.warnings.forEach((warning) => warnings.add(warning));
      if (!quota.allowed) {
        return null;
      }
      const result = await this.routingProvider.getRoute({
        originLatitude: origin.latitude!,
        originLongitude: origin.longitude!,
        destinationLatitude: destination.latitude!,
        destinationLongitude: destination.longitude!,
        profile: 'MOTORCYCLE',
      });
      await this.providerUsage?.recordSuccess(this.routingProvider.providerName, 'routing').catch(() => undefined);
      await this.writeCache(cacheEntry, result, ROUTE_TTL_SECONDS, warnings);
      return result;
    } catch (error) {
      warnings.add(warningFromError(error, 'ROUTING_UNAVAILABLE'));
      await this.providerUsage?.recordError(this.routingProvider.providerName, 'routing', warningFromError(error, 'ROUTING_UNAVAILABLE')).catch(() => undefined);
      return null;
    }
  }

  private async resolveWeather(
    destination: DeliveryDestinationContext,
    request: DeliveryContextRequest,
    warnings: Set<string>,
  ) {
    if (!this.providersEnabled || !this.weatherProvider) {
      warnings.add('EXTERNAL_PROVIDERS_DISABLED');
      return null;
    }

    const cacheEntry: ExternalCacheLookup = {
      provider: this.weatherProvider.providerName,
      cacheType: 'WEATHER_CURRENT',
      cacheKey: `current:${roundCoordinate(destination.latitude!)}:${roundCoordinate(destination.longitude!)}`,
    };
    const cached = await this.readCache<WeatherResult>(cacheEntry, warnings);
    if (cached) {
      return cached;
    }

    try {
      const quota = await this.beforeProviderCall(this.weatherProvider.providerName, 'weather');
      quota.warnings.forEach((warning) => warnings.add(warning));
      if (!quota.allowed) {
        return null;
      }
      const result = await this.weatherProvider.getCurrentWeather({
        latitude: destination.latitude!,
        longitude: destination.longitude!,
        requestedAt: request.requestedAt,
        timezone: 'America/Bogota',
      });
      await this.providerUsage?.recordSuccess(this.weatherProvider.providerName, 'weather').catch(() => undefined);
      await this.writeCache(cacheEntry, result, WEATHER_TTL_SECONDS, warnings);
      return result;
    } catch (error) {
      warnings.add(warningFromError(error, 'WEATHER_UNAVAILABLE'));
      await this.providerUsage?.recordError(this.weatherProvider.providerName, 'weather', warningFromError(error, 'WEATHER_UNAVAILABLE')).catch(() => undefined);
      return null;
    }
  }

  private async beforeProviderCall(provider: string, endpoint: 'weather' | 'geocoding' | 'routing') {
    const limit = providerDailyLimit(provider, endpoint);
    if (!this.providerUsage) {
      return { allowed: true, warnings: [] as string[] };
    }

    try {
      return await this.providerUsage.beforeCall(provider, endpoint, limit);
    } catch {
      return { allowed: true, warnings: ['PROVIDER_USAGE_UNAVAILABLE'] };
    }
  }

  private requiresManualQuote(input: {
    origin: DeliveryOriginContext;
    destination: DeliveryDestinationContext;
    geocodingResult: GeocodeResult | null;
    routeAttempted: boolean;
    routeResult: RouteResult | null;
    warnings: Set<string>;
  }) {
    if (!input.origin.configured) return true;
    if (!hasDestinationCoordinates(input.destination)) return true;
    if (input.geocodingResult?.matchQuality === 'AMBIGUOUS' || input.geocodingResult?.matchQuality === 'NOT_FOUND') return true;
    if (input.routeAttempted && (!input.routeResult || input.routeResult.distanceKm == null)) return true;
    if (input.warnings.has('DESTINATION_MISSING')) return true;
    return false;
  }

  private resolveOverallConfidence(
    origin: DeliveryOriginContext,
    destination: DeliveryDestinationContext,
    geocodingResult: GeocodeResult | null,
    routeResult: RouteResult | null,
    warnings: Set<string>,
  ): ProviderConfidence {
    if (!origin.configured || !hasDestinationCoordinates(destination)) return 'LOW';
    if (warnings.has('GEOCODING_AMBIGUOUS') || warnings.has('GEOCODING_NOT_FOUND')) return 'LOW';
    if (routeResult?.routeConfidence === 'HIGH' && (geocodingResult?.confidence === 'HIGH' || destination.confidence === 'MEDIUM')) {
      return 'HIGH';
    }
    if (routeResult?.routeConfidence === 'MEDIUM' || geocodingResult?.confidence === 'MEDIUM') return 'MEDIUM';
    return 'LOW';
  }

  private async readCache<T>(entry: ExternalCacheLookup, warnings: Set<string>) {
    try {
      return await this.cache.get<T>(entry);
    } catch {
      warnings.add('CACHE_UNAVAILABLE');
      return null;
    }
  }

  private async writeCache<T>(entry: ExternalCacheLookup, value: T, ttlSeconds: number, warnings: Set<string>) {
    try {
      await this.cache.set(entry, value, ttlSeconds);
    } catch {
      warnings.add('CACHE_UNAVAILABLE');
    }
  }
}

function parseOptionalNumber(value: string | number | null | undefined) {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function toDeliveryOriginContext(origin: ResolvedDeliveryOrigin): DeliveryOriginContext {
  return {
    latitude: origin.latitude,
    longitude: origin.longitude,
    label: origin.label,
    address: origin.address,
    configured: origin.configured,
  };
}

function isValidCoordinate(latitude: number | null | undefined, longitude: number | null | undefined) {
  return (
    latitude != null &&
    longitude != null &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function hasDestinationCoordinates(destination: DeliveryDestinationContext) {
  return isValidCoordinate(destination.latitude, destination.longitude);
}

function normalizeCachePart(value: string | null | undefined) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function roundCoordinate(value: number) {
  return value.toFixed(5);
}

function haversineDistanceKm(originLat: number, originLng: number, destinationLat: number, destinationLng: number) {
  const earthRadiusKm = 6371;
  const dLat = toRadians(destinationLat - originLat);
  const dLng = toRadians(destinationLng - originLng);
  const lat1 = toRadians(originLat);
  const lat2 = toRadians(destinationLat);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((earthRadiusKm * c).toFixed(2));
}

function toRadians(value: number) {
  return (value * Math.PI) / 180;
}

function providerDailyLimit(provider: string, endpoint: 'weather' | 'geocoding' | 'routing') {
  if (provider === 'google') {
    return optionalPositiveNumber(process.env.DELIVERY_GOOGLE_DAILY_LIMIT);
  }
  if (provider === 'openmeteo') {
    return optionalPositiveNumber(process.env.DELIVERY_OPENMETEO_DAILY_LIMIT);
  }
  if (provider === 'openrouteservice' && endpoint === 'geocoding') {
    return optionalPositiveNumber(process.env.DELIVERY_OPENROUTESERVICE_GEOCODING_DAILY_LIMIT);
  }
  if (provider === 'openrouteservice' && endpoint === 'routing') {
    return optionalPositiveNumber(process.env.DELIVERY_OPENROUTESERVICE_DIRECTIONS_DAILY_LIMIT);
  }
  return null;
}

function optionalPositiveNumber(value: string | undefined) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
