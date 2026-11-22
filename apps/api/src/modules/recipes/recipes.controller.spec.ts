import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RecipesController } from './recipes.controller';

describe('Recipe archive authorization', () => {
  it('keeps JWT and server-side roles guards on the controller', () => {
    expect(Reflect.getMetadata('__guards__', RecipesController)).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it.each(['admin', 'inventory', 'cashier', 'supervisor', 'anonymous'])('checks %s through the real roles guard', async (role) => {
    const audit = { log: jest.fn() };
    const guard = new RolesGuard(new Reflector(), audit as never, { setActor: jest.fn() } as never);
    const context = {
      getHandler: () => RecipesController.prototype.archive,
      getClass: () => RecipesController,
      switchToHttp: () => ({ getRequest: () => ({ user: role === 'anonymous' ? undefined : {
        sub: 'operator', roles: [role], permissions: ['recipes.read'],
      } }) }),
    };
    const result = guard.canActivate(context as never);
    if (role === 'admin' || role === 'inventory') await expect(result).resolves.toBe(true);
    else await expect(result).rejects.toMatchObject({ status: role === 'anonymous' ? 401 : 403 });
  });

  it('forwards the authenticated actor and product to the archive service', async () => {
    const archive = jest.fn().mockResolvedValue({ isActive: false });
    const controller = new RecipesController({ archive } as never);
    await controller.archive('product', 'operator');
    expect(archive).toHaveBeenCalledWith('product', 'operator');
  });
  it('forwards permanent deletion to its dedicated service method', async () => {
    const removePermanently = jest.fn().mockResolvedValue({ success: true });
    const controller = new RecipesController({ removePermanently } as never);
    await controller.removePermanently('product', 'operator');
    expect(removePermanently).toHaveBeenCalledWith('product', 'operator');
    expect(Reflect.getMetadata('roles', RecipesController.prototype.removePermanently)).toEqual(['admin', 'inventory']);
  });

});
