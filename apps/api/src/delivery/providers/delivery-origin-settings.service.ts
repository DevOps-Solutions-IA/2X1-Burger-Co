import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export type DeliveryOriginSetting = {
  latitude: number | null;
  longitude: number | null;
  label: string;
  address: string | null;
};

export type ResolvedDeliveryOrigin = DeliveryOriginSetting & {
  configured: boolean;
  source: 'settings' | 'environment' | 'missing' | 'invalid' | 'unavailable';
};

const DEFAULT_LABEL = '2X1 Burger Co';

@Injectable()
export class DeliveryOriginSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(): Promise<ResolvedDeliveryOrigin> {
    let record: { value: unknown } | null;
    try {
      record = await this.prisma.setting.findUnique({
        where: { key: 'delivery.origin' },
        select: { value: true },
      });
    } catch {
      return emptyOrigin('unavailable');
    }

    if (record) {
      try {
        const setting = normalizeDeliveryOriginSetting(record.value);
        return {
          ...setting,
          configured: setting.latitude !== null && setting.longitude !== null,
          source: 'settings',
        };
      } catch {
        return emptyOrigin('invalid');
      }
    }

    const latitude = parseEnvironmentCoordinate(process.env.DELIVERY_ORIGIN_LAT, -90, 90);
    const longitude = parseEnvironmentCoordinate(process.env.DELIVERY_ORIGIN_LNG, -180, 180);
    const hasAnyCoordinate = Boolean(process.env.DELIVERY_ORIGIN_LAT?.trim() || process.env.DELIVERY_ORIGIN_LNG?.trim());
    if (latitude === null || longitude === null) {
      return {
        ...emptyOrigin(hasAnyCoordinate ? 'invalid' : 'missing'),
        label: process.env.DELIVERY_ORIGIN_LABEL?.trim() || DEFAULT_LABEL,
        address: process.env.DELIVERY_ORIGIN_ADDRESS?.trim() || null,
      };
    }

    return {
      latitude,
      longitude,
      label: process.env.DELIVERY_ORIGIN_LABEL?.trim() || DEFAULT_LABEL,
      address: process.env.DELIVERY_ORIGIN_ADDRESS?.trim() || null,
      configured: true,
      source: 'environment',
    };
  }
}

export function normalizeDeliveryOriginSetting(value: unknown): DeliveryOriginSetting {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('La ubicación base debe ser un objeto válido.');
  }
  const record = value as Record<string, unknown>;
  const emptyLatitude = record.latitude === null || record.latitude === '';
  const emptyLongitude = record.longitude === null || record.longitude === '';
  let latitude: number | null = null;
  let longitude: number | null = null;

  if (!(emptyLatitude && emptyLongitude)) {
    if (typeof record.latitude !== 'number' || typeof record.longitude !== 'number' ||
        !isCoordinate(record.latitude, -90, 90) || !isCoordinate(record.longitude, -180, 180)) {
      throw new BadRequestException('Ingresa latitud y longitud válidas como un par completo.');
    }
    latitude = record.latitude;
    longitude = record.longitude;
  }

  const label = typeof record.label === 'string' ? record.label.trim() : DEFAULT_LABEL;
  const address = typeof record.address === 'string' ? record.address.trim() : '';
  if (label.length < 1 || label.length > 120 || address.length > 300) {
    throw new BadRequestException('El nombre o la dirección de la ubicación superan el límite permitido.');
  }

  return { latitude, longitude, label, address: address || null };
}

function emptyOrigin(source: ResolvedDeliveryOrigin['source']): ResolvedDeliveryOrigin {
  return {
    latitude: null,
    longitude: null,
    label: DEFAULT_LABEL,
    address: null,
    configured: false,
    source,
  };
}

function parseEnvironmentCoordinate(value: string | undefined, minimum: number, maximum: number) {
  if (!value?.trim()) return null;
  const parsed = Number(value);
  return isCoordinate(parsed, minimum, maximum) ? parsed : null;
}

function isCoordinate(value: number, minimum: number, maximum: number) {
  return Number.isFinite(value) && value >= minimum && value <= maximum;
}
