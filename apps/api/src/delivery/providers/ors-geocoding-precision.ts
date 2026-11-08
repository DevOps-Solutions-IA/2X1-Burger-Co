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

  // An exact match to a city/street is not evidence of the requested building.
  const houseText = request.addressText.split('#')[1]?.trim();
  const house = houseText?.match(/^\d+[a-z]?(?:\s+(?:sur|norte|este|oeste))?\s*-\s*\d+[a-z]?/i)?.[0];
  if (houseText && !house) return null;
  if (house && (!p.housenumber || normalizeHouse(house) !== normalizeHouse(p.housenumber))) return null;
  const street = request.addressText.split('#')[0]!.split(',')[0]!;
  const streetWords = streetTokens(street);
  if (/\d/.test(street) && (!p.street || streetWords.join(' ') !== streetTokens(p.street).join(' '))) return null;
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

function normalizeHouse(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '');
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
