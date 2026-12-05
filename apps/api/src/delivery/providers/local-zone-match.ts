import type { LocalZoneMatchResult } from './provider-types';

const strongAliases = [
  'condados',
  'alborada',
  'condados de la alborada',
  'la alborada',
  'barrio alborada',
  'condados alborada',
];

// Explicit alternatives do not identify a single destination. Keep the
// canonical compound name and the shared free-zone display label valid.
const explicitLocalAlternative = /\b(?:condados(?: de la alborada| alborada)?|(?:la )?alborada)\s+(?:o|u)\s+(?:condados(?: de la alborada| alborada)?|(?:la )?alborada)\b/u;

const ambiguousPrefixes = ['cerca de ', 'por ', 'cerca a ', 'al lado de ', 'via '];

// Recovered historical A52 / RULE 11. A structured address may split a
// proximity marker from the named zone. A marker with an actual landmark
// remains legitimate; a bare marker plus a zone does not establish coverage.
const ambiguousMarkerTokens = new Set(['cerca', 'por', 'via', 'al', 'lado']);
const markerConnectors = new Set(['de', 'a']);

function hasCrossFieldAmbiguousMarker(candidates: readonly string[]): boolean {
  return candidates.some(field => {
    const tokens = field.split(' ').filter(token => token && !markerConnectors.has(token));
    return tokens.length > 0 && tokens.every(token => ambiguousMarkerTokens.has(token));
  }) && candidates.some(field => strongAliases.some(alias => field.includes(alias)));
}


export function normalizeLocalZoneText(value: string | null | undefined) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchLocalZone(input: {
  addressText?: string | null;
  neighborhood?: string | null;
  reference?: string | null;
}): LocalZoneMatchResult {
  const candidates = [input.neighborhood, input.addressText, input.reference]
    .map(normalizeLocalZoneText)
    .filter(Boolean);

  for (const candidate of candidates) {
    if (explicitLocalAlternative.test(candidate) || ambiguousPrefixes.some((prefix) => candidate.includes(`${prefix}alborada`) || candidate.includes(`${prefix}condados`))) {
      return {
        matched: false,
        zoneLabel: null,
        confidence: 'LOW',
        ambiguous: true,
        reason: 'Referencia local ambigua, requiere confirmación manual.',
      };
    }
  }

  if (hasCrossFieldAmbiguousMarker(candidates)) {
    return {
      matched: false,
      zoneLabel: null,
      confidence: 'LOW',
      ambiguous: true,
      reason: 'Referencia local ambigua, requiere confirmación de la dirección.',
    };
  }

  for (const candidate of candidates) {
    if (strongAliases.includes(candidate)) {
      return {
        matched: true,
        zoneLabel: candidate.includes('condados') ? 'Condados de la Alborada' : 'Alborada',
        confidence: 'HIGH',
        ambiguous: false,
        reason: 'Alias local exacto.',
      };
    }
  }

  for (const candidate of candidates) {
    const matchedAlias = strongAliases.find((alias) => candidate.includes(alias));
    if (matchedAlias) {
      return {
        matched: true,
        zoneLabel: matchedAlias.includes('condados') ? 'Condados de la Alborada' : 'Alborada',
        confidence: 'MEDIUM',
        ambiguous: false,
        reason: 'Alias local fuerte dentro del texto.',
      };
    }
  }

  return {
    matched: false,
    zoneLabel: null,
    confidence: 'LOW',
    ambiguous: false,
    reason: 'Sin coincidencia local preparatoria.',
  };
}
