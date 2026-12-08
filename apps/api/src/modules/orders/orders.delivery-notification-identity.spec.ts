import 'reflect-metadata';
import { OrderTicketStatus, OrderTicketType } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth-user.type';
import { AutomaticNoticeService } from '../whatsapp-channel/automatic-notices/automatic-notice.service';
import { OrdersService } from './orders.service';

const actor: AuthUser = {
  sub: 'actor-1', email: 'test@example.invalid', fullName: 'Test operator', sessionVersion: 1,
  roles: ['cashier'], permissions: ['orders.update'],
};

function setup(type: OrderTicketType) {
  const order = { id: 'order-1', type, status: OrderTicketStatus.OPEN as OrderTicketStatus,
    revision: 3, servedAt: null as Date | null, kitchenPendingSince: null, items: [], assignedRiderId: null,
    deliveryWorkflowStatus: 'PENDING_ASSIGNMENT', deliveryDispatchedAt: null };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    product: { findMany: jest.fn().mockResolvedValue([]) },
    orderTicket: {
      findUnique: jest.fn(async () => ({ ...order })),
      update: jest.fn(async () => {
        Object.assign(order, { status: 'SERVED', servedAt: new Date(), revision: 4 });
        return { ...order };
      }),
    },
  };
  const prisma = { $transaction: jest.fn().mockImplementation(async callback => callback(tx)) };
  const notices = { captureServed: jest.fn().mockResolvedValue({ status: 'PENDING', reason: null }) };
  const audit = { log: jest.fn() };
  const modules = { get: jest.fn().mockReturnValue(notices) };
  const realtime = { publishOrderUpdated: jest.fn(), publishOperationalRefresh: jest.fn() };
  const service = new OrdersService(prisma as never, audit as never, {} as never, realtime as never,
    {} as never, {} as never, {} as never, {} as never, modules as never);
  return { order, tx, notices, audit, modules, realtime, service,
    serve: () => service.transitionKitchen(order.id, { action: 'MARK_SERVED', expectedRevision: 3 }, actor) };
}

it.each([OrderTicketType.TAKEAWAY, OrderTicketType.COUNTER, OrderTicketType.DELIVERY])(
  '%s captures automatically in the authenticated SERVIDA transaction with immutable kitchen evidence',
  async type => {
    const h = setup(type);
    const result = await h.serve();
    expect(result).toMatchObject({ status: 'SERVED', notification: { status: 'PENDING' } });
    expect(h.modules.get).toHaveBeenCalledWith(AutomaticNoticeService, { strict: false });
    expect(h.notices.captureServed).toHaveBeenCalledWith(h.tx,
      expect.objectContaining({ id: h.order.id, type, revision: 4, servedAt: expect.any(Date) }), actor.sub);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'KITCHEN_TRANSITION',
      newValues: expect.objectContaining({ revision: 4, servedAt: result.servedAt }),
    }), h.tx);
    expect(h.order).toMatchObject({ assignedRiderId: null, deliveryDispatchedAt: null });
    expect(h.realtime.publishOrderUpdated).toHaveBeenCalledTimes(1);
  },
);

it('does not capture a second notice on the duplicate gesture', async () => {
  const h = setup(OrderTicketType.DELIVERY);
  await h.serve();
  await expect(h.serve()).resolves.toMatchObject({ alreadyServed: true });
  expect(h.notices.captureServed).toHaveBeenCalledTimes(1);
});

it('rejects unauthenticated kitchen authority before attempting a notice', async () => {
  const h = setup(OrderTicketType.DELIVERY);
  await expect(h.service.transitionKitchen(h.order.id, { action: 'MARK_SERVED', expectedRevision: 3 },
    { ...actor, permissions: [] })).rejects.toMatchObject({ status: 403 });
  expect(h.notices.captureServed).not.toHaveBeenCalled();
});
