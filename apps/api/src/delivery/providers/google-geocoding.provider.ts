import type { GeocodingProvider } from './geocoding-provider.interface';
import { DeliveryProviderError } from './provider-errors';
import { fetchJsonWithTimeout } from './provider-http';
import type { GeocodeRequest, GeocodeResult, ReverseGeocodeRequest, ReverseGeocodeResult } from './provider-types';
import { geocodingFocusBounds } from './geocoding-focus';
import type { GoogleBudgetAdmission } from './google-request-policy';

type GoogleGeocodeResponse = {
  status?: string;
  results?: Array<{
    formatted_address?: string;
    geometry?: {
      location?: {
        lat?: number;
        lng?: number;
      };
      location_type?: string;
    };
    address_components?: Array<{
      long_name?: string;
      short_name?: string;
      types?: string[];
    }>;
  }>;
};

type GoogleAddressComponent = NonNullable<NonNullable<GoogleGeocodeResponse['results']>[number]['address_components']>[number];

export class GoogleGeocodingProvider implements GeocodingProvider {
  readonly providerName = 'google';

  constructor(
    private readonly timeoutMs: number,
    private readonly apiKey: string | undefined,
    private readonly baseUrl = 'https://maps.googleapis.com/maps/api/geocode/json',
    private readonly admission?: GoogleBudgetAdmission,
  ) {}

  async geocodeAddress(request: GeocodeRequest): Promise<GeocodeResult> {
    if (!this.apiKey) {
      throw new DeliveryProviderError('Google Maps API key missing', 'PROVIDER_API_KEY_MISSING', this.providerName);
    }

    const query = buildGeocodeText(request);
    const url = new URL(this.baseUrl);
    url.searchParams.set('address', query);
    url.searchParams.set('components', 'country:CO');
    url.searchParams.set('language', 'es');
    url.searchParams.set('region', 'co');
    const bounds = geocodingFocusBounds(request.focus);
    if (bounds) {
      url.searchParams.set('bounds', `${bounds.south},${bounds.west}|${bounds.north},${bounds.east}`);
    }
    url.searchParams.set('key', this.apiKey);

    const response = await fetchJsonWithTimeout<GoogleGeocodeResponse>(
      this.providerName,
      url.toString(),
      this.timeoutMs,
      'GEOCODING_UNAVAILABLE',
      undefined,
      this.admission,
    );

    return mapGoogleGeocodeResponse(response, this.providerName);
  }

  async reverseGeocode(request: ReverseGeocodeRequest): Promise<ReverseGeocodeResult> {
    if (!this.apiKey) {
      throw new DeliveryProviderError('Google Maps API key missing', 'PROVIDER_API_KEY_MISSING', this.providerName);
    }

    const url = new URL(this.baseUrl);
    url.searchParams.set('latlng', `${request.latitude},${request.longitude}`);
    url.searchParams.set('language', 'es');
    url.searchParams.set('key', this.apiKey);

    const response = await fetchJsonWithTimeout<GoogleGeocodeResponse>(
      this.providerName,
      url.toString(),
      this.timeoutMs,
      'GEOCODING_UNAVAILABLE',
      undefined,
      this.admission,
    );
    const result = response.results?.[0];

    return {
      provider: this.providerName,
      formattedAddress: result?.formatted_address ?? null,
      neighborhood: extractNeighborhood(result?.address_components),
      confidence: result ? 'MEDIUM' : 'LOW',
      warnings: result ? [] : ['GEOCODING_NOT_FOUND'],
      rawSummary: result ? { locationType: result.geometry?.location_type } : null,
    };
  }
}

function buildGeocodeText(request: GeocodeRequest) {
  const city = request.city?.trim() || 'Jamundí';
  const state = request.state?.trim() || 'Valle del Cauca';
  const country = request.country?.trim() || 'Colombia';
  return [request.addressText, request.neighborhood, city, state, country]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(', ');
}

export function mapGoogleGeocodeResponse(response: GoogleGeocodeResponse, provider = 'google'): GeocodeResult {
  if (response.status && response.status !== 'OK' && response.status !== 'ZERO_RESULTS') {
    throw new DeliveryProviderError('Google geocoding unavailable', 'GEOCODING_UNAVAILABLE', provider);
  }

  const result = response.results?.[0];
  const location = result?.geometry?.location;
  if (!result || location?.lat == null || location.lng == null) {
    return {
      provider,
      latitude: null,
      longitude: null,
      formattedAddress: null,
      neighborhood: null,
      matchQuality: 'NOT_FOUND',
      confidence: 'LOW',
      warnings: ['GEOCODING_NOT_FOUND'],
      rawSummary: { status: response.status ?? 'EMPTY' },
    };
  }

  const locationType = result.geometry?.location_type;
  if (!isJamundiAddress(result.address_components)) {
    return {
      provider,
      latitude: null,
      longitude: null,
      formattedAddress: result.formatted_address ?? null,
      neighborhood: extractNeighborhood(result.address_components),
      matchQuality: 'AMBIGUOUS',
      confidence: 'LOW',
      warnings: ['GEOCODING_AMBIGUOUS', 'GEOCODING_OUTSIDE_SERVICE_AREA'],
      rawSummary: { locationType, components: result.address_components?.length ?? 0 },
    };
  }

  const matchQuality = locationType === 'ROOFTOP' ? 'EXACT'
    : locationType === 'RANGE_INTERPOLATED' ? 'STRONG' : 'PARTIAL';
  const confidence = locationType === 'ROOFTOP' ? 'HIGH'
    : locationType === 'RANGE_INTERPOLATED' ? 'MEDIUM' : 'LOW';
  return {
    provider,
    latitude: location.lat,
    longitude: location.lng,
    formattedAddress: result.formatted_address ?? null,
    neighborhood: extractNeighborhood(result.address_components),
    matchQuality,
    confidence,
    warnings: matchQuality === 'PARTIAL' ? ['GEOCODING_AMBIGUOUS'] : [],
    rawSummary: {
      locationType,
      components: result.address_components?.length ?? 0,
    },
  };
}

function isJamundiAddress(components: GoogleAddressComponent[] | undefined) {
  if (!Array.isArray(components)) return false;
  const country = components.find((component) => component.types?.includes('country'));
  const department = components.find((component) => component.types?.includes('administrative_area_level_1'));
  const municipality = components.filter((component) =>
    component.types?.some((type) => ['administrative_area_level_2', 'administrative_area_level_3', 'locality'].includes(type)),
  );
  const normalize = (value?: string) => (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  return country?.short_name?.toUpperCase() === 'CO' && normalize(department?.long_name) === 'valle del cauca' &&
    municipality.some((component) => normalize(component.long_name).includes('jamundi'));
}

function extractNeighborhood(components: GoogleAddressComponent[] | undefined) {
  if (!Array.isArray(components)) return null;
  const candidate = components.find((component) =>
    component.types?.some((type) => ['neighborhood', 'sublocality', 'locality'].includes(type)),
  );
  return candidate?.long_name ?? null;
}
