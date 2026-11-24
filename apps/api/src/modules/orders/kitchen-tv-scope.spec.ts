import { kitchenTvPaidScope } from './kitchen-tv-scope';

describe('Explicit TV launch configuration', () => {
  it('does not invent an activation date when the owner has not configured one', () => {
    expect(kitchenTvPaidScope(undefined)).toEqual({});
  });
  it.each([null, false, '', {}, { startedAt: '2026-02-31T00:00:00.000Z', initialPendingOrderIds: [] },
    { startedAt: '2026-11-04T19:00:00.000Z', initialPendingOrderIds: ['../private'] },
    { startedAt: '2026-11-04T19:00:00.000Z', initialPendingOrderIds: [], unsafe: true },
  ])('fails closed for invalid configuration %#', value => {
    expect(() => kitchenTvPaidScope(value)).toThrow();
  });
  it('keeps the configured date and original pending identities, never the restart clock', () => {
    const config = { startedAt: '2026-11-04T19:00:00.000Z', initialPendingOrderIds: ['order-1', 'order-1'] };
    expect(kitchenTvPaidScope(config)).toEqual({ OR: [
      { status: { not: 'PAID' } }, { openedAt: { gte: new Date(config.startedAt) } }, { id: { in: ['order-1'] } },
    ] });
    expect(config.initialPendingOrderIds).toHaveLength(2);
  });
});
