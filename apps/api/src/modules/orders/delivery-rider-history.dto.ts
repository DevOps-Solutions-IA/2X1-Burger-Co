import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { BadRequestException } from '@nestjs/common';

export const DELIVERY_HISTORY_TIME_ZONE = 'America/Bogota' as const;
const DAY_MS = 86_400_000;

function bogotaMidnight(calendarDay: number) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: DELIVERY_HISTORY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  let instant = calendarDay + 5 * 3_600_000;
  const visited = new Set<number>();
  for (let attempt = 0; attempt < 4; attempt++) {
    visited.add(instant);
    const parts = formatter.formatToParts(new Date(instant));
    const part = (type: string) => Number(parts.find(p => p.type === type)!.value);
    const wallClock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
    const next = instant + calendarDay - wallClock;
    if (next === instant) return new Date(instant);
    // A historical clock jump may skip midnight; use the first valid time after the gap.
    if (visited.has(next)) return new Date(Math.max(instant, next));
    instant = next;
  }
  throw new BadRequestException('No pudimos resolver el periodo en America/Bogota.');
}

// Keep numeric query strings intact so scientific notation and duplicate keys fail closed.
export class DeliveryRiderHistoryQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d{0,9}$/)
  page?: string | number;

  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d?$/)
  pageSize?: string | number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_-]+$/)
  riderId?: string;
}

export function deliveryHistoryToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DELIVERY_HISTORY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function normalizeDeliveryHistoryQuery(query: DeliveryRiderHistoryQueryDto) {
  const invalid = () => new BadRequestException('Consulta de historial no valida. Usa fechas YYYY-MM-DD, hasta 366 dias y paginas de hasta 50.');
  const today = deliveryHistoryToday();
  const from = query.from === undefined ? today : query.from;
  const to = query.to === undefined ? today : query.to;
  const day = (value: unknown) => {
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) throw invalid();
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw invalid();
    return date.getTime();
  };
  const start = day(from), end = day(to);
  if (end < start || (end - start) / DAY_MS >= 366) throw invalid();
  const integer = (value: unknown, fallback: number, maximum: number) => {
    if (value === undefined) return fallback;
    if ((typeof value !== 'number' && typeof value !== 'string') || !/^[1-9]\d*$/.test(String(value))) throw invalid();
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number > maximum) throw invalid();
    return number;
  };
  const page = integer(query.page, 1, 2_147_483_647);
  const pageSize = integer(query.pageSize, 20, 50);
  const skip = (page - 1) * pageSize;
  if (skip > 2_147_483_647) throw invalid();
  if (query.riderId !== undefined && (typeof query.riderId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(query.riderId))) throw invalid();
  return { from, to, page, pageSize, skip, riderId: query.riderId,
    start: bogotaMidnight(start), endExclusive: bogotaMidnight(end + DAY_MS) };
}
