import { BadRequestException } from '@nestjs/common';
export const DEFAULT_KITCHEN_TIMING = { attention: 20, delayed: 25 };
export function normalizeKitchenTiming(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('KITCHEN_TIMING_INVALID');
  const v = value as Record<string, unknown>;
  const { attention, delayed } = v;
  if (Object.keys(v).length !== 2 || typeof attention !== 'number' || typeof delayed !== 'number' ||
      !Number.isInteger(attention) || !Number.isInteger(delayed) ||
      attention < 1 || delayed > 180 || attention >= delayed) throw new BadRequestException('KITCHEN_TIMING_INVALID');
  return { attention, delayed };
}
export function resolveKitchenTiming(value: unknown) {
  if (value == null) return { ...DEFAULT_KITCHEN_TIMING, source: 'default' as const };
  return { ...normalizeKitchenTiming(value), source: 'settings' as const };
}
