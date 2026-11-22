import type { GoogleBudgetSku } from './google-request-budget.service';

export type GoogleBudgetAdmission = (sku: GoogleBudgetSku) => Promise<void>;

function maskAllowed(init: RequestInit | undefined, allowed: readonly string[]) {
  const mask = new Headers(init?.headers).get('X-Goog-FieldMask');
  const fields = mask?.split(',').map(value => value.trim());
  return Boolean(fields?.length && fields.every(field => field.length > 0 && allowed.includes(field)));
}

function simplePoint(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const point = value as Record<string, unknown>;
  if (Object.keys(point).join() !== 'location' || !point.location || typeof point.location !== 'object') return false;
  const location = point.location as Record<string, unknown>;
  if (Object.keys(location).join() !== 'latLng' || !location.latLng || typeof location.latLng !== 'object') return false;
  const coordinates = location.latLng as Record<string, unknown>;
  return Object.keys(coordinates).sort().join() === 'latitude,longitude'
    && typeof coordinates.latitude === 'number' && Number.isFinite(coordinates.latitude) && Math.abs(coordinates.latitude) <= 90
    && typeof coordinates.longitude === 'number' && Number.isFinite(coordinates.longitude) && Math.abs(coordinates.longitude) <= 180;
}

export function googleBudgetSkuForRequest(rawUrl: string, init?: RequestInit): GoogleBudgetSku | null {
  try {
    const url = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return null;
    if (url.hostname === 'maps.googleapis.com' && url.pathname === '/maps/api/geocode/json' && method === 'GET') {
      const allowed = ['address', 'latlng', 'components', 'language', 'region', 'bounds', 'key'];
      if ([...url.searchParams.keys()].some(key => !allowed.includes(key) || url.searchParams.getAll(key).length !== 1)) return null;
      if (url.searchParams.has('address') === url.searchParams.has('latlng')) return null;
      return 'GEOCODING';
    }
    if (url.hostname === 'places.googleapis.com' && !url.search) {
      if (url.pathname === '/v1/places:searchText' && method === 'POST' && maskAllowed(init,
        ['places.id', 'places.name', 'places.formattedAddress', 'places.shortFormattedAddress', 'places.displayName'])) {
        return 'PLACES_SEARCH';
      }
      if (/^\/v1\/places\/[A-Za-z0-9_-]+$/.test(url.pathname) && method === 'GET' && maskAllowed(init,
        ['id', 'name', 'formattedAddress', 'displayName', 'location'])) return 'PLACES_DETAILS';
    }
    if (url.hostname === 'routes.googleapis.com' && url.pathname === '/directions/v2:computeRoutes' && !url.search
      && method === 'POST' && maskAllowed(init, ['routes.distanceMeters', 'routes.duration'])
      && typeof init?.body === 'string' && init.body.length <= 4096) {
      const body: unknown = JSON.parse(init.body);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
      const route = body as Record<string, unknown>;
      const fields = ['origin', 'destination', 'travelMode', 'routingPreference', 'languageCode', 'units'];
      if (Object.keys(route).every(field => fields.includes(field)) && route.travelMode === 'DRIVE'
        && route.routingPreference === 'TRAFFIC_UNAWARE' && simplePoint(route.origin) && simplePoint(route.destination)) return 'ROUTING';
    }
    return null;
  } catch {
    return null;
  }
}

// Keep requests away from billing-month rollover, including Pacific DST offsets.
export function googleBudgetDispatchWindowAllowed(now: Date): boolean {
  if (!Number.isFinite(now.getTime())) return false;
  const values = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric',
    day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(now);
  const parts = Object.fromEntries(values.map(part => [part.type, Number(part.value)]));
  const lastDay = new Date(Date.UTC(parts.year!, parts.month!, 0)).getUTCDate();
  return !(parts.day === 1 && parts.hour === 0 && parts.minute! < 5)
    && !(parts.day === lastDay && parts.hour === 23 && parts.minute! >= 55);
}
