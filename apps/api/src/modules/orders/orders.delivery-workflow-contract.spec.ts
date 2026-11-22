import { DeliveryWorkflowStatus, OrderTicketStatus, OrderTicketType, Prisma } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth-user.type';
import { DeliveryWorkflowService } from '../delivery-operations/delivery-workflow.service';
import { DeliveryWorkflowError } from '../delivery-operations/persistence/delivery-workflow.repository';
import { PrismaDeliveryWorkflowRepository } from '../delivery-operations/persistence/prisma-delivery-workflow.repository';
import { OrdersService } from './orders.service';

const actor: AuthUser = {
  sub: 'cashier-1', email: 'cashier@example.invalid', fullName: 'Cashier', sessionVersion: 0,
  roles: ['cashier'], permissions: ['orders.read', 'delivery.assign', 'delivery.update'],
};

function harness() {
  const order = {
    id: 'order-1', number: 'DEL-1', type: OrderTicketType.DELIVERY,
    status: OrderTicketStatus.SERVED, servedAt: new Date('2026-11-01T12:00:00Z'),
    assignedRiderId: 'rider-1' as string | null, assignedRiderAt: new Date('2026-11-01T12:01:00Z'),
    deliveryWorkflowStatus: DeliveryWorkflowStatus.ASSIGNED as DeliveryWorkflowStatus, deliveryWorkflowVersion: 2,
    deliveryFee: 5000, subtotal: 25000, revision: 9,
    items: [{ product: { name: 'Burger', costPrice: 100 } }],
  };
  const tx = {
    orderTicket: {
      findUnique: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    deliveryWorkflowEvent: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }) => data),
    },
  };
  const prisma = {
    orderTicket: tx.orderTicket,
    user: { findUnique: jest.fn().mockResolvedValue({
      id: 'rider-1', isActive: true, roles: [{ role: { name: 'delivery' } }],
    }) },
    $transaction: jest.fn().mockImplementation(async callback => callback(tx)),
  };
  const workflow = new DeliveryWorkflowService(new PrismaDeliveryWorkflowRepository(prisma as never));
  const realtime = {
    publishDeliveryWorkflowUpdated: jest.fn(), publishOrderUpdated: jest.fn(),
    publishOperationalRefresh: jest.fn(),
  };
  const service = new OrdersService(prisma as never, {} as never, {} as never, realtime as never,
    {} as never, {} as never, workflow, {} as never);
  // Consequence reconciliation is a separate, already-covered worker concern.
  const reconcile = jest.spyOn(service as unknown as {
    reconcileDeliveryWorkflowConsequences(input: unknown): Promise<unknown>;
  }, 'reconcileDeliveryWorkflowConsequences');
  return { service, workflow, prisma, tx, realtime, reconcile, order };
}

describe('Orders delivery HTTP and canonical transition contract', () => {
  const errors = [
    ['DELIVERY_WORKFLOW_NOT_FOUND', 404],
    ['INVALID_DELIVERY_WORKFLOW_COMMAND', 400],
    ['NOT_DELIVERY_FULFILLMENT', 400],
    ['DELIVERY_WORKFLOW_IDEMPOTENCY_CONFLICT', 409],
    ['STALE_DELIVERY_WORKFLOW_VERSION', 409],
    ['ILLEGAL_TRANSITION', 409],
    ['ORDER_NOT_READY', 409],
    ['RIDER_REQUIRED', 409],
    ['RIDER_MUST_BE_CLEARED', 409],
    ['RIDER_ALREADY_ASSIGNED', 409],
  ] as const;

  describe.each(['assignment', 'workflow'] as const)('%s error transport', operation => {
    it.each(errors)('maps %s to HTTP %s without publishing success', async (code, status) => {
      const { service, workflow, realtime, reconcile } = harness();
      jest.spyOn(workflow, 'transition').mockRejectedValue(new DeliveryWorkflowError(code));
      const result = operation === 'assignment'
        ? service.assignDeliveryRider('order-1', { riderId: 'rider-1' }, actor)
        : service.updateDeliveryWorkflow('order-1', { workflowStatus: 'IN_TRANSIT' }, actor);
      await expect(result).rejects.toMatchObject({ status, response: { code } });
      expect(reconcile).not.toHaveBeenCalled();
      expect(realtime.publishDeliveryWorkflowUpdated).not.toHaveBeenCalled();
      expect(realtime.publishOrderUpdated).not.toHaveBeenCalled();
      expect(realtime.publishOperationalRefresh).not.toHaveBeenCalled();
    });

    it('does not disguise unexpected infrastructure errors as business conflicts', async () => {
      const { service, workflow } = harness();
      const failure = new Error('Infrastructure unavailable');
      jest.spyOn(workflow, 'transition').mockRejectedValue(failure);
      const result = operation === 'assignment'
        ? service.assignDeliveryRider('order-1', { riderId: 'rider-1' }, actor)
        : service.updateDeliveryWorkflow('order-1', { workflowStatus: 'IN_TRANSIT' }, actor);
      await expect(result).rejects.toBe(failure);
    });
  });

  it.each([DeliveryWorkflowStatus.ASSIGNED, DeliveryWorkflowStatus.ISSUE])(
    'clears rider and assignment timestamp atomically when returning from %s to pending', async from => {
      const { service, prisma, tx, reconcile, order } = harness();
      order.deliveryWorkflowStatus = from;
      reconcile.mockResolvedValue({ order: { ...order,
        deliveryWorkflowStatus: DeliveryWorkflowStatus.PENDING_ASSIGNMENT,
        deliveryWorkflowVersion: 3, assignedRiderId: null, assignedRiderAt: null,
      } });
      const result = await service.updateDeliveryWorkflow(order.id, {
        workflowStatus: 'PENDING_ASSIGNMENT', notes: 'Volver a asignar',
      }, actor);
      expect(result).toMatchObject({ deliveryWorkflowStatus: 'PENDING_ASSIGNMENT',
        assignedRiderId: null, assignedRiderAt: null, deliveryFee: 5000, subtotal: 25000 });
      expect(result.items[0]!.product).not.toHaveProperty('costPrice');
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
      expect(tx.orderTicket.updateMany).toHaveBeenCalledTimes(1);
      const write = tx.orderTicket.updateMany.mock.calls[0]![0];
      expect(write).toMatchObject({ where: { id: order.id, deliveryWorkflowVersion: 2,
        deliveryWorkflowStatus: from }, data: { assignedRiderId: null, assignedRiderAt: null,
        deliveryWorkflowStatus: 'PENDING_ASSIGNMENT', deliveryWorkflowVersion: { increment: 1 },
        revision: { increment: 1 } } });
      expect(write.data).not.toHaveProperty('deliveryFee');
      expect(write.data).not.toHaveProperty('subtotal');
      expect(tx.deliveryWorkflowEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        fromStatus: from, toStatus: 'PENDING_ASSIGNMENT', version: 3,
        actorId: actor.sub, sanitizedMetadata: expect.objectContaining({ assignedRiderId: null }),
      }) });
      expect(reconcile).toHaveBeenCalledWith({ orderTicketId: order.id, workflowVersion: 3 });
    },
  );

  it('keeps rider ownership checks before attempting unassignment', async () => {
    const { service, prisma, tx } = harness();
    await expect(service.updateDeliveryWorkflow('order-1', { workflowStatus: 'PENDING_ASSIGNMENT' }, {
      ...actor, sub: 'other-rider', roles: ['delivery'], permissions: ['orders.read', 'delivery.update'],
    })).rejects.toMatchObject({ status: 409 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.orderTicket.updateMany).not.toHaveBeenCalled();
  });

  it('also translates conflicts on the rider claim path delegated to assignment', async () => {
    const { service, workflow, order } = harness();
    order.assignedRiderId = null;
    jest.spyOn(workflow, 'transition').mockRejectedValue(new DeliveryWorkflowError('STALE_DELIVERY_WORKFLOW_VERSION'));
    await expect(service.claimDelivery(order.id, {}, {
      ...actor, sub: 'rider-1', roles: ['delivery'], permissions: ['orders.read', 'delivery.update'],
    })).rejects.toMatchObject({ status: 409, response: { code: 'STALE_DELIVERY_WORKFLOW_VERSION' } });
  });

  it('does not unassign a dispatched delivery through an illegal pending regression', async () => {
    const { service, tx, reconcile, order } = harness();
    order.deliveryWorkflowStatus = DeliveryWorkflowStatus.IN_TRANSIT;
    await expect(service.updateDeliveryWorkflow(order.id, { workflowStatus: 'PENDING_ASSIGNMENT' }, actor))
      .rejects.toMatchObject({ status: 409, response: { code: 'ILLEGAL_TRANSITION' } });
    expect(tx.orderTicket.updateMany).not.toHaveBeenCalled();
    expect(tx.deliveryWorkflowEvent.create).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it('rejects a lost pending transition without appending an event or acknowledging success', async () => {
    const { service, tx, reconcile, realtime, order } = harness();
    tx.orderTicket.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.updateDeliveryWorkflow(order.id, { workflowStatus: 'PENDING_ASSIGNMENT' }, actor))
      .rejects.toMatchObject({ status: 409, response: { code: 'STALE_DELIVERY_WORKFLOW_VERSION' } });
    expect(tx.deliveryWorkflowEvent.create).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(realtime.publishDeliveryWorkflowUpdated).not.toHaveBeenCalled();
  });

  it('translates synchronous workflow validation errors as well as rejected promises', async () => {
    const { service, workflow } = harness();
    jest.spyOn(workflow, 'transition').mockImplementation(() => {
      throw new DeliveryWorkflowError('INVALID_DELIVERY_WORKFLOW_COMMAND');
    });
    await expect(service.updateDeliveryWorkflow('order-1', { workflowStatus: 'IN_TRANSIT' }, actor))
      .rejects.toMatchObject({ status: 400, response: { code: 'INVALID_DELIVERY_WORKFLOW_COMMAND' } });
  });
});
