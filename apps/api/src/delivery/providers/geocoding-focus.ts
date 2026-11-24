import type { GeocodeRequest } from './provider-types';

const BIAS_RADIUS_KM = 12;
const KM_PER_LATITUDE_DEGREE = 111.32;

export type GeocodingFocusBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export function geocodingFocusBounds(focus: GeocodeRequest['focus']): GeocodingFocusBounds | null {
  if (!focus || !isCoordinate(focus.latitude, -90, 90) || !isCoordinate(focus.longitude, -180, 180)) {
    return null;
  }

  const latitudeDelta = BIAS_RADIUS_KM / KM_PER_LATITUDE_DEGREE;
  const longitudeScale = Math.max(0.01, Math.cos((focus.latitude * Math.PI) / 180));
  const longitudeDelta = Math.min(180, BIAS_RADIUS_KM / (KM_PER_LATITUDE_DEGREE * longitudeScale));

  return {
    south: Math.max(-90, focus.latitude - latitudeDelta),
    west: Math.max(-180, focus.longitude - longitudeDelta),
    north: Math.min(90, focus.latitude + latitudeDelta),
    east: Math.min(180, focus.longitude + longitudeDelta),
  };
}

function isCoordinate(value: number, min: number, max: number) {
  return Number.isFinite(value) && value >= min && value <= max;
}
