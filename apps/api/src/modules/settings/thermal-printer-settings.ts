import { BadRequestException } from '@nestjs/common';

export type ThermalPrinterSettings = {
  enabled: boolean;
  paperWidthMm: 58 | 80;
  mode: 'browser';
  printerName?: string;
};

const ALLOWED_KEYS = new Set(['enabled', 'paperWidthMm', 'mode', 'printerName']);

/** Missing settings preserve existing browser printing; explicit invalid values are never coerced. */
export function resolveThermalPrinterSettings(raw?: unknown): ThermalPrinterSettings {
  if (raw === undefined) return { enabled: true, paperWidthMm: 80, mode: 'browser' };
  const invalid = () => new BadRequestException('INVALID_THERMAL_PRINTER_SETTINGS');
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(raw) as object | null)) throw invalid();
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some(key => !ALLOWED_KEYS.has(key))) throw invalid();
  const has = (key: string) => Object.prototype.hasOwnProperty.call(value, key);
  if (has('enabled') && typeof value.enabled !== 'boolean') throw invalid();
  if (has('paperWidthMm') && value.paperWidthMm !== 58 && value.paperWidthMm !== 80) throw invalid();
  if (has('mode') && value.mode !== 'browser') throw invalid();
  if (has('printerName') && (typeof value.printerName !== 'string' || value.printerName.length > 120
    || Array.from(value.printerName).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))) throw invalid();
  const printerName = typeof value.printerName === 'string' ? value.printerName.trim() : '';
  return {
    enabled: has('enabled') ? value.enabled as boolean : true,
    paperWidthMm: has('paperWidthMm') ? value.paperWidthMm as 58 | 80 : 80,
    mode: 'browser',
    ...(printerName ? { printerName } : {}),
  };
}
