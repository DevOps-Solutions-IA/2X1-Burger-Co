import { ConflictException } from '@nestjs/common';
import { OrderTicketStatus, type Prisma } from '@prisma/client';

/** Optional explicit launch boundary, never inferred from payment or the current clock. */
export function kitchenTvPaidScope(value: unknown): Prisma.OrderTicketWhereInput {
  if (value === undefined) return {};
  const invalid = () => new ConflictException({ code: 'KITCHEN_TV_SCOPE_INVALID' });
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !['startedAt', 'initialPendingOrderIds'].includes(key)) ||
    typeof data.startedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.startedAt)) throw invalid();
  const startedAt = new Date(data.startedAt);
  if (!Number.isFinite(startedAt.getTime()) || startedAt.toISOString() !== data.startedAt) throw invalid();
  const ids = data.initialPendingOrderIds;
  if (!Array.isArray(ids) || ids.length > 10000 || ids.some(id =>
    typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id))) throw invalid();
  return { OR: [{ status: { not: OrderTicketStatus.PAID } }, { openedAt: { gte: startedAt } }, { id: { in: [...new Set(ids)] } }] };
}
