import {
  DeliveryWorkflowStatus,
  OrderTicketStatus,
  OrderTicketType,
} from '@prisma/client';
import {
  canWriteDeliveryEta,
  DeliveryWorkflowPolicy,
  mapFulfillmentReadiness,
} from './delivery-workflow.policy';

describe('DeliveryWorkflowPolicy', () => {
  const policy = new DeliveryWorkflowPolicy();
  const readyDelivery = {
    fulfillment: OrderTicketType.DELIVERY,
    orderStatus: OrderTicketStatus.SERVED,
    hasAssignedRider: true,
  };

  it('allows only the forward delivery path and explicit issue detours', () => {
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.PENDING_ASSIGNMENT,
        DeliveryWorkflowStatus.ASSIGNED,
        readyDelivery,
      ),
    ).toEqual({ allowed: true, noOp: false });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.ASSIGNED,
        DeliveryWorkflowStatus.IN_TRANSIT,
        readyDelivery,
      ),
    ).toEqual({ allowed: true, noOp: false });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.IN_TRANSIT,
        DeliveryWorkflowStatus.DELIVERED,
        readyDelivery,
      ),
    ).toEqual({ allowed: true, noOp: false });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.ASSIGNED,
        DeliveryWorkflowStatus.ISSUE,
        readyDelivery,
      ),
    ).toEqual({ allowed: true, noOp: false });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.ISSUE,
        DeliveryWorkflowStatus.IN_TRANSIT,
        readyDelivery,
      ),
    ).toEqual({ allowed: true, noOp: false });
  });

  it('rejects skips, regressions, and transitions out of delivered', () => {
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.PENDING_ASSIGNMENT,
        DeliveryWorkflowStatus.IN_TRANSIT,
        readyDelivery,
      ),
    ).toEqual({ allowed: false, reason: 'ILLEGAL_TRANSITION' });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.IN_TRANSIT,
        DeliveryWorkflowStatus.ASSIGNED,
        readyDelivery,
      ),
    ).toEqual({ allowed: false, reason: 'ILLEGAL_TRANSITION' });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.DELIVERED,
        DeliveryWorkflowStatus.IN_TRANSIT,
        readyDelivery,
      ),
    ).toEqual({ allowed: false, reason: 'ILLEGAL_TRANSITION' });
  });

  it('requires a rider and persisted SERVED readiness before dispatch', () => {
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.ASSIGNED,
        DeliveryWorkflowStatus.IN_TRANSIT,
        { ...readyDelivery, hasAssignedRider: false },
      ),
    ).toEqual({ allowed: false, reason: 'RIDER_REQUIRED' });
    expect(
      policy.evaluate(
        DeliveryWorkflowStatus.ASSIGNED,
        DeliveryWorkflowStatus.IN_TRANSIT,
        { ...readyDelivery, orderStatus: OrderTicketStatus.IN_PREPARATION },
      ),
    ).toEqual({ allowed: false, reason: 'ORDER_NOT_READY' });
  });

  it('projects SERVED as READY according to fulfillment without inventing a stored state', () => {
    expect(mapFulfillmentReadiness(OrderTicketType.DELIVERY, OrderTicketStatus.SERVED)).toBe('READY');
    expect(mapFulfillmentReadiness(OrderTicketType.TAKEAWAY, OrderTicketStatus.SERVED)).toBe('READY');
    expect(mapFulfillmentReadiness(OrderTicketType.COUNTER, OrderTicketStatus.SERVED)).toBe('READY');
    expect(mapFulfillmentReadiness(OrderTicketType.DINE_IN, OrderTicketStatus.SERVED)).toBe('SERVED');
    expect(mapFulfillmentReadiness(OrderTicketType.DELIVERY, OrderTicketStatus.IN_PREPARATION)).toBe(
      'NOT_READY',
    );
  });

  it.each([OrderTicketStatus.PAID, OrderTicketStatus.PAYMENT_PENDING])('allows %s dispatch only with canonical served evidence', orderStatus => {
    const paidReady = { ...readyDelivery, orderStatus,
      servedAt: new Date('2026-11-05T03:00:00Z') };
    expect(policy.evaluate(DeliveryWorkflowStatus.ASSIGNED, DeliveryWorkflowStatus.IN_TRANSIT, paidReady))
      .toEqual({ allowed: true, noOp: false });
    for (const servedAt of [null, undefined, new Date(NaN)]) {
      expect(policy.evaluate(DeliveryWorkflowStatus.ASSIGNED, DeliveryWorkflowStatus.IN_TRANSIT,
        { ...paidReady, servedAt })).toEqual({ allowed: false, reason: 'ORDER_NOT_READY' });
    }
    expect(policy.evaluate(DeliveryWorkflowStatus.ASSIGNED, DeliveryWorkflowStatus.IN_TRANSIT,
      { ...paidReady, orderStatus: OrderTicketStatus.CANCELLED })).toEqual({ allowed: false, reason: 'ORDER_NOT_READY' });
  });

  it('keeps ETA writes under the delivery pricing snapshot authority', () => {
    expect(canWriteDeliveryEta('DELIVERY_PRICING_SNAPSHOT')).toBe(true);
    expect(canWriteDeliveryEta('LIVE_LOCATION')).toBe(false);
    expect(canWriteDeliveryEta('RIDER')).toBe(false);
    expect(canWriteDeliveryEta('CLIENT')).toBe(false);
  });

  it.each([
    [DeliveryWorkflowStatus.PENDING_ASSIGNMENT, true, 'RIDER_MUST_BE_CLEARED'],
    [DeliveryWorkflowStatus.ASSIGNED, false, 'RIDER_REQUIRED'],
    [DeliveryWorkflowStatus.IN_TRANSIT, false, 'RIDER_REQUIRED'],
    [DeliveryWorkflowStatus.DELIVERED, false, 'RIDER_REQUIRED'],
  ] as const)('rejects inconsistent rider state even on a %s no-op', (status, hasAssignedRider, reason) => {
    expect(policy.evaluate(status, status, { ...readyDelivery, hasAssignedRider }))
      .toEqual({ allowed: false, reason });
  });

  it('rejects new transitions from the transactional cancelled snapshot, including assignment and delivery', () => {
    for (const [from, to] of [[DeliveryWorkflowStatus.PENDING_ASSIGNMENT, DeliveryWorkflowStatus.ASSIGNED],
      [DeliveryWorkflowStatus.IN_TRANSIT, DeliveryWorkflowStatus.DELIVERED],
      [DeliveryWorkflowStatus.ASSIGNED, DeliveryWorkflowStatus.ASSIGNED]] as const) {
      expect(policy.evaluate(from, to, { ...readyDelivery, orderStatus: OrderTicketStatus.CANCELLED }))
        .toEqual({ allowed: false, reason: 'ORDER_NOT_READY' });
    }
  });
});
