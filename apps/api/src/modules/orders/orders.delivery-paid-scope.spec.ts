import type { AuthUser } from '../../common/types/auth-user.type';
import { OrdersService } from './orders.service';

describe('delivery work surface remains independent from payment status', () => {
  const actor: AuthUser = { sub: 'rider', email: 'test@example.invalid', fullName: 'Rider',
    sessionVersion: 0, roles: ['delivery'], permissions: ['orders.read', 'delivery.update'] };

  function harness() {
    const prisma = { orderTicket: { findMany: jest.fn().mockResolvedValue([]) } };
    const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never);
    return { service, prisma };
  }

  it('includes paid deliveries still in active workflow without changing rider visibility', async () => {
    const { service, prisma } = harness();
    await service.findDeliveryActive(actor);
    const { where, select } = prisma.orderTicket.findMany.mock.calls[0]![0];
    expect(where.type).toBe('DELIVERY');
    expect(where.status.in).toContain('PAID');
    expect(where.status.in).not.toContain('CANCELLED');
    expect(where.deliveryWorkflowStatus.in).not.toContain('DELIVERED');
    expect(where.OR).toEqual([{ assignedRiderId: actor.sub }, { assignedRiderId: null }]);
    expect(select.items.select.notes).toBe(true);
    expect(select.customerPhone).toBe(true);
  });
});
