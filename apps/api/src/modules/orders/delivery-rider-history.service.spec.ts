import 'reflect-metadata';
import { BadRequestException, ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DeliveryRiderHistoryService } from './delivery-rider-history.service';
import { DeliveryRiderHistoryController } from './delivery-rider-history.controller';
import type { AuthUser } from '../../common/types/auth-user.type';
import type { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import type { DeliveryRiderHistoryQueryDto } from './delivery-rider-history.dto';

const actor = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  sub: 'rider-a', roles: ['delivery'], permissions: ['orders.read', 'delivery.read'],
  email: '', fullName: 'Test', sessionVersion: 1, ...overrides,
});
const period = { from: '2026-11-08', to: '2026-11-08' };
const row = (id: string, fee: string, extra = {}) => ({ id, number: id, type: 'DELIVERY',
  status: 'PAID', assignedRiderId: 'rider-a', deliveryWorkflowStatus: 'DELIVERED',
  deliveryDeliveredAt: new Date('2026-11-08T05:00:00Z'), deliveryFee: new Prisma.Decimal(fee), ...extra });
type FixtureRow = ReturnType<typeof row>;
type FixtureWhere = { type: string; assignedRiderId: string; deliveryWorkflowStatus: string;
  deliveryDeliveredAt: { gte: Date; lt: Date } };

function fixture(rows = [row('a', '100.25'), row('b', '200.50'), row('free', '0')]) {
  const matching = (where: FixtureWhere) => rows.filter(r => r.type === where.type &&
    r.assignedRiderId === where.assignedRiderId && r.deliveryWorkflowStatus === where.deliveryWorkflowStatus &&
    r.deliveryDeliveredAt && r.deliveryDeliveredAt >= where.deliveryDeliveredAt.gte &&
    r.deliveryDeliveredAt < where.deliveryDeliveredAt.lt);
  const aggregate = jest.fn(async ({ where }: { where: FixtureWhere }) => {
    const found = matching(where);
    return { _count: { _all: found.length }, _sum: { deliveryFee: found.length
      ? found.reduce((sum, r) => sum.plus(r.deliveryFee), new Prisma.Decimal(0)) : null } };
  });
  const findMany = jest.fn(async ({ where, skip, take, select }: { where: FixtureWhere; skip: number; take: number;
    select: Partial<Record<keyof FixtureRow, boolean>> }) => matching(where)
    .sort((a, b) => b.deliveryDeliveredAt!.getTime() - a.deliveryDeliveredAt!.getTime() || b.id.localeCompare(a.id))
    .slice(skip, skip + take).map(r => Object.fromEntries(Object.keys(select).map(key => [key, r[key as keyof FixtureRow]]))));
  const transaction = jest.fn(async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
    _options: { isolationLevel: Prisma.TransactionIsolationLevel }) =>
    fn({ orderTicket: { aggregate, findMany } } as unknown as Prisma.TransactionClient));
  const service = new DeliveryRiderHistoryService({ $transaction: transaction } as unknown as PrismaService);
  return { service, aggregate, findMany, transaction };
}

describe('DeliveryRiderHistory read model', () => {
  it('guards the route with JWT, roles and both read permissions', () => {
    expect(Reflect.getMetadata('path', DeliveryRiderHistoryController)).toBe('delivery-rider');
    expect(Reflect.getMetadata('path', DeliveryRiderHistoryController.prototype.history)).toBe('history');
    expect(Reflect.getMetadata('__guards__', DeliveryRiderHistoryController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, DeliveryRiderHistoryController)).toEqual(['admin', 'supervisor', 'delivery']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, DeliveryRiderHistoryController)).toEqual(['orders.read', 'delivery.read']);
  });

  it('real RolesGuard denies absent actors, wrong roles and missing permissions', async () => {
    const guard = new RolesGuard(new Reflector(),
      { log: jest.fn() } as unknown as ConstructorParameters<typeof RolesGuard>[1],
      { setActor: jest.fn() } as unknown as ConstructorParameters<typeof RolesGuard>[2]);
    const context = (user: AuthUser | undefined) => ({
      getClass: () => DeliveryRiderHistoryController,
      getHandler: () => DeliveryRiderHistoryController.prototype.history,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;
    await expect(guard.canActivate(context(undefined))).rejects.toThrow(UnauthorizedException);
    for (const denied of [actor({ roles: ['cashier'] }), actor({ roles: ['waiter'] }),
      actor({ permissions: ['delivery.read'] }), actor({ permissions: ['orders.read'] })]) {
      await expect(guard.canActivate(context(denied))).rejects.toThrow(ForbiddenException);
    }
    await expect(guard.canActivate(context(actor()))).resolves.toBe(true);
  });

  it('scopes riders to actor.sub, denies foreign filters before any DB read', async () => {
    const f = fixture();
    await expect(f.service.history(actor(), { ...period, riderId: 'rider-b' })).rejects.toThrow(ForbiddenException);
    expect(f.transaction).not.toHaveBeenCalled();
    await f.service.history(actor(), period);
    expect(f.aggregate.mock.calls[0]![0].where.assignedRiderId).toBe('rider-a');
    await expect(f.service.history(actor({ roles: ['delivery', 'admin'] }), { ...period, riderId: 'rider-b' }))
      .rejects.toThrow(ForbiddenException);
  });

  it('allows explicit authorized rider filters only for non-rider admin/supervisor', async () => {
    for (const role of ['admin', 'supervisor']) {
      const f = fixture();
      await f.service.history(actor({ sub: 'operator', roles: [role] }), { ...period, riderId: 'rider-a' });
      expect(f.aggregate.mock.calls[0]![0].where.assignedRiderId).toBe('rider-a');
      await f.service.history(actor({ sub: 'operator', roles: [role] }), period);
      expect(f.aggregate.mock.calls[1]![0].where.assignedRiderId).toBe('operator');
    }
  });

  it('fails closed on direct service calls without identity/role/permissions', async () => {
    const f = fixture();
    await expect(f.service.history(undefined as unknown as AuthUser, period)).rejects.toThrow(UnauthorizedException);
    for (const user of [actor({ sub: '' }), actor({ roles: ['cashier'] }), actor({ permissions: [] })]) {
      await expect(f.service.history(user, period)).rejects.toThrow();
    }
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('defaults to TODAY in Bogota even when UTC is already tomorrow', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-09T04:59:59Z'));
    try {
      const result = await fixture().service.history(actor(), {});
      expect(result.period).toEqual({ ...period, timeZone: 'America/Bogota' });
      expect(result.page).toBe(1);
      expect(result.pageSize).toBe(20);
    } finally { jest.useRealTimers(); }
  });

  it('includes both full Bogota boundary days, excludes null dates and pre-delivery states', async () => {
    const f = fixture([
      row('before', '999', { deliveryDeliveredAt: new Date('2026-11-08T04:59:59.999Z') }),
      row('first', '1'), row('last', '2', { deliveryDeliveredAt: new Date('2026-11-09T04:59:59.999Z') }),
      row('after', '999', { deliveryDeliveredAt: new Date('2026-11-09T05:00:00Z') }),
      row('null', '999', { deliveryDeliveredAt: null }), row('paid-not-delivered', '999', { deliveryWorkflowStatus: 'IN_TRANSIT' }),
      row('cancelled-before', '999', { status: 'CANCELLED', deliveryWorkflowStatus: 'ISSUE' }),
      row('other', '999', { assignedRiderId: 'rider-b' }), row('counter', '999', { type: 'COUNTER' }),
    ]);
    const result = await f.service.history(actor(), period);
    expect(result.items.map(i => i.id)).toEqual(['last', 'first']);
    expect(result.summary).toEqual({ deliveredCount: 2, deliveryFeeTotal: '3.00' });
  });

  it.each([
    { from: '2026-02-30' }, { to: '2026-13-01' }, { from: '2026-1-01' },
    { from: '2026-11-09', to: '2026-11-08' }, { from: '2025-11-07', to: '2026-11-08' },
    { page: 0 }, { page: 1.1 }, { pageSize: 51 }, { pageSize: 0 }, { page: Number.MAX_SAFE_INTEGER },
    { page: '1e2' }, { riderId: '' }, { from: ['2026-11-08'] },
  ])('rejects invalid/unbounded query %j before reading', async query => {
    const f = fixture();
    await expect(f.service.history(actor(), { ...period, ...query } as unknown as DeliveryRiderHistoryQueryDto)).rejects.toThrow(BadRequestException);
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it('accepts exactly 366 inclusive days and valid leap days', async () => {
    const f = fixture();
    await expect(f.service.history(actor(), { from: '2024-01-01', to: '2024-12-31' })).resolves.toBeDefined();
    await expect(f.service.history(actor(), { from: '2024-02-29', to: '2024-02-29' })).resolves.toBeDefined();
  });

  it('uses the named timezone even for Bogota historical daylight saving dates', async () => {
    const f = fixture();
    await f.service.history(actor(), { from: '1992-06-01', to: '1992-06-01' });
    expect(f.aggregate.mock.calls[0]![0].where.deliveryDeliveredAt).toEqual({
      gte: new Date('1992-06-01T04:00:00Z'), lt: new Date('1992-06-02T04:00:00Z'),
    });
  });

  it('sums ALL persisted fees in Decimal independent of pagination, including zero and replay reads', async () => {
    const f = fixture();
    const first = await f.service.history(actor(), { ...period, pageSize: 1 });
    const second = await f.service.history(actor(), { ...period, page: 2, pageSize: 1 });
    const replay = await f.service.history(actor(), { ...period, page: 2, pageSize: 1 });
    expect(first.summary).toEqual({ deliveredCount: 3, deliveryFeeTotal: '300.75' });
    expect(second.summary).toEqual(first.summary);
    expect(replay).toEqual(second);
    expect(first.total).toBe(3);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]!.deliveryFee).toBe('0.00');
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect(f.transaction.mock.calls[0]![1]).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const aggregateArgs = f.aggregate.mock.calls[0]![0];
    expect(aggregateArgs).not.toHaveProperty('take');
    expect(aggregateArgs).not.toHaveProperty('skip');
    expect(f.findMany.mock.calls[0]![0].where).toEqual(aggregateArgs.where);
    expect(f.findMany.mock.calls[0]![0].select).not.toHaveProperty('customerPhone');
    expect(f.findMany.mock.calls[0]![0].select).not.toHaveProperty('subtotal');
  });

  it('returns empty out-of-range pages without losing summary; empty period totals are exact zero', async () => {
    const result = await fixture().service.history(actor(), { ...period, page: 10, pageSize: 50 });
    expect(result.items).toEqual([]);
    expect(result.summary.deliveredCount).toBe(3);
    expect((await fixture([]).service.history(actor(), period)).summary).toEqual({ deliveredCount: 0, deliveryFeeTotal: '0.00' });
  });

  it('post-delivery cancellation retains completed work; current canonical assignment is the read authority', async () => {
    const f = fixture([row('completed-then-cancelled', '10', { status: 'CANCELLED' })]);
    expect((await f.service.history(actor(), period)).summary.deliveredCount).toBe(1);
  });
});
