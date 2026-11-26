import { DiningTableStatus, OrderTicketType } from '@prisma/client';
import { OrdersService } from '../orders/orders.service';
import { TablesService } from './tables.service';

describe('multi-waiter table groups and POS assignment — isolated contractual tests', () => {
  const table = { id: 'table-1', isActive: true, status: DiningTableStatus.FREE, groupId: 'group-1', group: { isActive: true } };
  const activeWaiter = (id: string) => ({ id, fullName: id, accessName: id.toUpperCase() });
  const actor = { sub: 'cashier-1', roles: ['cashier'], permissions: ['orders.create', 'orders.update'] };

  it('allows multiple group participants without deactivating either and records operator audit', async () => {
    const create = jest.fn(async ({ data }) => ({ id: 'assignment-two', ...data }));
    const tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'group-1' }]),
      waiterTableGroupAssignment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create,
      },
    };
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const refresh = jest.fn();
    const service = Object.assign(Object.create(TablesService.prototype), {
      prisma: {
        tableGroup: { findUnique: jest.fn().mockResolvedValue({ id: 'group-1', isActive: true }) },
        user: { findUnique: jest.fn().mockImplementation(async ({ where }) => ({
          id: where.id, fullName: where.id, isActive: true, roles: [{ role: { name: 'waiter' } }],
        })) },
        $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      },
      auditService: { log: auditLog },
      realtimeService: { publishOperationalRefresh: refresh },
    }) as TablesService;
    const first = await service.addGroupParticipant('group-1', 'waiter-one', 'admin-1');
    const second = await service.addGroupParticipant('group-1', 'waiter-two', 'admin-1');
    expect(first).toMatchObject({ waiterId: 'waiter-one', tableGroupId: 'group-1' });
    expect(second).toMatchObject({ waiterId: 'waiter-two', tableGroupId: 'group-1' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith('SELECT id FROM table_groups WHERE id = $1 FOR UPDATE', 'group-1');
    expect(auditLog).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(tx.waiterTableGroupAssignment).not.toHaveProperty('updateMany');
  });

  it('lists both group waiters but respects a direct table override', async () => {
    const direct = jest.fn().mockResolvedValue([]);
    const groups = jest.fn().mockResolvedValue([{ waiterId: 'waiter-one' }, { waiterId: 'waiter-two' }, { waiterId: 'waiter-one' }]);
    const findMany = jest.fn().mockResolvedValue([activeWaiter('waiter-one'), activeWaiter('waiter-two')]);
    const client = {
      diningTable: { findUnique: jest.fn().mockResolvedValue(table) },
      waiterTableAssignment: { findMany: direct, count: jest.fn().mockResolvedValue(0) },
      waiterTableGroupAssignment: { findMany: groups, count: jest.fn().mockResolvedValue(2) },
      user: { findMany },
    };
    const service = Object.assign(Object.create(TablesService.prototype), { prisma: client }) as TablesService;
    expect(await service.findEligibleWaitersForTable('table-1')).toHaveLength(2);
    expect(groups).toHaveBeenCalledWith(expect.objectContaining({ where: { tableGroup: { isActive: true, memberships: { some: { tableId: 'table-1' } } }, isActive: true } }));
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['waiter-one', 'waiter-two'] } }),
    }));
    direct.mockResolvedValue([{ waiterId: 'waiter-one' }]);
    findMany.mockResolvedValue([activeWaiter('waiter-one')]);
    expect(await service.findEligibleWaitersForTable('table-1')).toHaveLength(1);
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['waiter-one'] } }),
    }));
  });

  it('does not offer unrelated waiters when another table has exclusive assignments', async () => {
    const userFind = jest.fn();
    const service = Object.assign(Object.create(TablesService.prototype), {
      prisma: {
        diningTable: { findUnique: jest.fn().mockResolvedValue(table) },
        waiterTableAssignment: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(1) },
        waiterTableGroupAssignment: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
        user: { findMany: userFind },
      },
    }) as TablesService;
    expect(await service.findEligibleWaitersForTable('table-1')).toEqual([]);
    expect(userFind).not.toHaveBeenCalled();
  });

  it('POS only assigns an eligible waiter, auto-selects a single candidate and rejects unauthorized selection', async () => {
    const list = jest.fn().mockResolvedValue([activeWaiter('waiter-one')]);
    const service = Object.assign(Object.create(OrdersService.prototype), {
      tablesService: { findEligibleWaitersForTable: list },
    }) as OrdersService;
    const resolve = service['resolvePosWaiterAssignment'].bind(service);
    const auto = await resolve(undefined, OrderTicketType.DINE_IN, 'table-1', actor as never, {} as never, true);
    expect(auto).toMatchObject({ assignedWaiterId: 'waiter-one', waiterNameSnapshot: 'waiter-one' });
    expect(await resolve(undefined, OrderTicketType.DINE_IN, 'table-1', actor as never, {} as never)).toEqual({});
    await expect(resolve('waiter-two', OrderTicketType.DINE_IN, 'table-1', actor as never, {} as never))
      .rejects.toThrow('ya no está disponible');
    await expect(resolve('waiter-one', OrderTicketType.DINE_IN, 'table-1',
      { ...actor, roles: ['waiter'] } as never, {} as never))
      .rejects.toThrow('Solo caja o administración');
    await expect(resolve('waiter-one', OrderTicketType.DELIVERY, null, actor as never, {} as never))
      .rejects.toThrow('Solo se puede asignar');
    list.mockResolvedValue([activeWaiter('waiter-one'), activeWaiter('waiter-two')]);
    expect(await resolve(undefined, OrderTicketType.DINE_IN, 'table-1', actor as never, {} as never, true)).toEqual({});
  });
});
