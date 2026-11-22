import 'reflect-metadata';
import { OrdersService } from './orders.service';

it('loads only paid unserved POS context without changing the private kitchen projection or leaking credentials/costs', async () => {
  const prisma = { orderTicket: { findMany: jest.fn().mockResolvedValue([]) } };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  await (service as unknown as { findPosPendingService(): Promise<unknown> }).findPosPendingService();
  const query = prisma.orderTicket.findMany.mock.calls[0]?.[0];
  expect(query.where).toEqual({ status: 'PAID', servedAt: null });
  expect(query.select.customerName).toBe(true);
  expect(query.select.createdBy).toEqual({ select: { fullName: true } });
  expect(query.select.assignedWaiter).toEqual({ select: { fullName: true } });
  expect(query.select).not.toHaveProperty('customerPhone');
  expect(JSON.stringify(query.select)).not.toMatch(/passwordHash|accessCodeHash|costPrice|phone|email/);
});
