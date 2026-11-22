import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

describe('delivery assignment rider directory', () => {
  it('queries only active delivery users and exposes only assignment identifiers', async () => {
    const riders = [{ id: 'rider-1', fullName: 'Rider' }];
    const prisma = { user: { findMany: jest.fn().mockResolvedValue(riders) } };
    const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never);
    await expect(service.findDeliveryRiders()).resolves.toEqual(riders);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { isActive: true, roles: { some: { role: { name: 'delivery' } } } },
      select: { id: true, fullName: true },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    });
  });

  it('serves the static GET route through the existing Orders authority', async () => {
    const orders = { findDeliveryRiders: jest.fn().mockResolvedValue([]) };
    const controller = new OrdersController(orders as never);
    const handler = controller.findDeliveryRiders;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('delivery-riders');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(GUARDS_METADATA, OrdersController)).toEqual([JwtAuthGuard, RolesGuard]);
    await expect(controller.findDeliveryRiders()).resolves.toEqual([]);
    expect(orders.findDeliveryRiders).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['cashier', ['orders.read', 'delivery.assign'], true],
    ['admin', ['orders.read', 'delivery.assign'], true],
    ['supervisor', ['orders.read', 'delivery.assign'], true],
    ['cashier', ['orders.read'], false],
    ['cashier', ['delivery.assign'], false],
    ['delivery', ['orders.read', 'delivery.assign'], false],
    ['waiter', ['orders.read', 'delivery.assign'], false],
  ] as const)('checks real guard for %s with %j', async (role, permissions, allowed) => {
    const controller = new OrdersController({} as never);
    const handler = controller.findDeliveryRiders;
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const guard = new RolesGuard(new Reflector(), audit as never, { setActor: jest.fn() } as never);
    const context = {
      getHandler: () => handler, getClass: () => OrdersController,
      switchToHttp: () => ({ getRequest: () => ({ user: {
        sub: 'operator', roles: [role], permissions: [...permissions],
      } }) }),
    } as unknown as ExecutionContext;
    if (allowed) {
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(audit.log).not.toHaveBeenCalled();
    } else {
      await expect(guard.canActivate(context)).rejects.toMatchObject({ status: 403 });
      expect(audit.log).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects an unauthenticated caller before accessing assignment data', async () => {
    const guard = new RolesGuard(new Reflector(), { log: jest.fn() } as never,
      { setActor: jest.fn() } as never);
    await expect(guard.canActivate({
      getHandler: () => OrdersController.prototype.findDeliveryRiders,
      getClass: () => OrdersController,
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as unknown as ExecutionContext)).rejects.toMatchObject({ status: 401 });
  });
});
