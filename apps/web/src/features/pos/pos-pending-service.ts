import { z } from 'zod';
import type { PosPendingServiceOrder } from './pos.types';

const staff = z.object({ fullName: z.string() }).nullable();
const date = z.string().refine(value => Number.isFinite(Date.parse(value)));
const quantity = z.union([z.number(), z.string().regex(/^\d+(?:\.\d{1,3})?$/)])
  .transform(Number).pipe(z.number().finite().positive());
const schema = z.array(z.object({
  id: z.string().min(1), number: z.string(), type: z.enum(['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY']),
  status: z.literal('PAID'), revision: z.number().int().nonnegative(), servedAt: z.null(),
  openedAt: date, updatedAt: date, customerName: z.string().nullable(), waiterNameSnapshot: z.string().nullable(),
  table: z.object({ label: z.string() }).nullable(), createdBy: staff, assignedWaiter: staff,
  items: z.array(z.object({ quantity, product: z.object({ name: z.string() }) })),
})).max(10000).refine(orders => new Set(orders.map(order => order.id)).size === orders.length);

export function parsePosPendingServiceOrders(value: unknown): PosPendingServiceOrder[] {
  return schema.parse(value);
}
