import type { GeocodeRequest, GeocodeResult } from './provider-types';

export type OrsGeocodeFeature = {
  geometry?: { coordinates?: number[] };
  properties?: {
    gid?: string; label?: string; confidence?: number; neighbourhood?: string;
    locality?: string; layer?: string; match_type?: string; housenumber?: string; street?: string;
  };
};

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

export function unresolvedOrsResult(): GeocodeResult {
  return { provider:'openrouteservice',latitude:null,longitude:null,formattedAddress:null,
    neighborhood:null,matchQuality:'NOT_FOUND',confidence:'LOW',warnings:['GEOCODING_NOT_FOUND'] };
}

export function preciseOrsResult(feature: OrsGeocodeFeature, request: GeocodeRequest): GeocodeResult | null {
  const p = feature.properties;
  const pair = feature.geometry?.coordinates;
  if (!p || !pair || pair.length < 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) ||
      Math.abs(pair[0]!) > 180 || Math.abs(pair[1]!) > 90 || !['address','venue'].includes(p.layer ?? '') ||
      p.match_type === 'fallback' || !p.label?.trim() || p.label.length > 500 ||
      !Number.isFinite(p.confidence) || p.confidence! < 0.65) return null;

  // A precise street/house match is required; formatting is not a confidence signal.
  const parsed = parseNumberedAddress(request.addressText);
  if (parsed) {
    if (!p.housenumber || normalizeHouse(parsed.house) !== normalizeHouse(p.housenumber) ||
        !p.street || streetTokens(parsed.street).join(' ') !== streetTokens(p.street).join(' ')) return null;
  } else {
    const firstPart = request.addressText.split(',')[0]!.trim();
    const isGeneric = [request.city || 'Jamundí', request.state || 'Valle del Cauca', request.country || 'Colombia']
      .some(part => normalize(part) === normalize(firstPart));
    // A city, malformed numbered address or street without a house cannot select an arbitrary building.
    if (isGeneric || firstPart.includes('#') || /\d/.test(firstPart) || p.layer !== 'venue') return null;
  }
  const words = request.addressText.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .match(/[a-z0-9]+/g)?.filter(word => word.length >= 3 || /^\d+$/.test(word)) ?? [];
  const label = normalize(p.label);
  if (!words.length || words.filter(word => label.includes(word)).length < Math.ceil(words.length / 2)) return null;

  return {
    provider:'openrouteservice',latitude:pair[1]!,longitude:pair[0]!,formattedAddress:p.label.trim(),
    neighborhood:p.neighbourhood ?? p.locality ?? null,
    matchQuality:p.confidence! >= 0.85 ? 'EXACT':'STRONG',confidence:p.confidence! >= 0.85 ? 'HIGH':'MEDIUM',warnings:[],
    rawSummary:{precisionLayer:p.layer,confidence:p.confidence,matchType:p.match_type ?? null},
  };
}

function streetTokens(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\b(?:carrera|cra|kr)\b/g, 'cra').replace(/\b(?:calle|cl)\b/g, 'cl')
    .replace(/\b(?:avenida|av)\b/g, 'av').replace(/\b(?:transversal|tv)\b/g, 'tv')
    .replace(/\b(?:diagonal|dg)\b/g, 'dg').match(/[a-z0-9]+/g) ?? [];
}

// Accept two explicit number components, with or without the Colombian # separator.
const numberedStreet = /^(?:calle|cl|carrera|cra|kr|avenida|av|transversal|tv|diagonal|dg)\s+\d+[a-z]{0,2}(?:\s+(?:bis|sur|norte|este|oeste))*$/i;
const housePattern = /^(\d+[a-z]{0,2}(?:\s+(?:sur|norte|este|oeste))?)(?:\s*-\s*|\s+)(\d+[a-z]{0,2})(?=\s|$)/i;
function parseNumberedAddress(text: string): { street: string; house: string; trailing: string } | null {
  const firstPart = text.split(',')[0]!.trim();
  const parse = (street: string, rawHouse: string) => {
    const house = rawHouse.match(housePattern);
    if (!street || !house) return null;
    const trailing = rawHouse.slice(house[0].length);
    if (/\d|#/.test(trailing)) return null;
    return { street, house: house[1]! + '-' + house[2]!, trailing };
  };
  if (firstPart.includes('#')) {
    const [street, rawHouse, extra] = firstPart.split('#');
    if (extra !== undefined) return null;
    return parse(street?.trim() ?? '', rawHouse?.trim() ?? '');
  }
  // Do not guess how to split an unseparated number such as 804.
  const words = firstPart.split(/\s+/);
  for (let i = 2; i < words.length; i++) {
    const street = words.slice(0, i).join(' ');
    if (!numberedStreet.test(street)) continue;
    const parsed = parse(street, words.slice(i).join(' '));
    if (parsed) return parsed;
  }
  return null;
}

export function normalizeOrsAddress(text: string): string {
  const parsed = parseNumberedAddress(text);
  if (!parsed) return text;
  const firstPart = text.split(',')[0]!;
  return parsed.street + ' # ' + parsed.house + parsed.trailing + text.slice(firstPart.length);
}

function normalizeHouse(text: string) {
  const match = text.trim().match(housePattern);
  if (!match || match[0].length !== text.trim().length) return '';
  return match[1]!.toLowerCase().replace(/\s+/g, '') + '-' + match[2]!.toLowerCase();
}

export function chooseOrsResult(features: OrsGeocodeFeature[], request: GeocodeRequest): GeocodeResult {
  const precise = features.map(feature => ({feature,result:preciseOrsResult(feature,request)}))
    .filter((entry): entry is {feature:OrsGeocodeFeature;result:GeocodeResult} => entry.result !== null);
  if (!precise.length) return unresolvedOrsResult();
  const first = precise[0]!;
  const second = precise.find(entry => entry.result.latitude !== first.result.latitude || entry.result.longitude !== first.result.longitude);
  if (second && Math.abs((first.feature.properties?.confidence ?? 0) - (second.feature.properties?.confidence ?? 0)) < 0.08) {
    return {...first.result,matchQuality:'AMBIGUOUS',confidence:'LOW',warnings:['GEOCODING_AMBIGUOUS']};
  }
  return first.result;
}
