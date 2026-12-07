import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { KitchenDeviceAdminController, KitchenDeviceController } from './kitchen-device.controller';
import { KITCHEN_DEVICE_COOKIE, KITCHEN_DEVICE_MAX_AGE } from './kitchen-device.service';

it('pairing puts the device credential only in a scoped persistent Secure HttpOnly cookie', async () => {
  const token = 'd'.repeat(43);
  const pair = jest.fn().mockResolvedValue(token);
  const cookie = jest.fn();
  const controller = new KitchenDeviceController({ pair } as never);
  const code = 'p'.repeat(43);
  expect(await controller.pair({ code }, { cookie } as unknown as Response)).toEqual({ paired: true });
  expect(pair).toHaveBeenCalledWith(code);
  expect(cookie).toHaveBeenCalledWith(KITCHEN_DEVICE_COOKIE, token, {
    httpOnly: true, secure: true, sameSite: 'strict', path: '/api/kitchen-display', maxAge: KITCHEN_DEVICE_MAX_AGE,
  });
});

it('snapshot accepts only the device cookie and keeps pairing and snapshots throttled', () => {
  const snapshot = jest.fn();
  const controller = new KitchenDeviceController({ snapshot } as never);
  controller.snapshot({ headers: { authorization: 'Bearer fixture' }, query: { token: 'fixture' } } as unknown as Request);
  expect(snapshot).toHaveBeenLastCalledWith(undefined);
  controller.snapshot({ cookies: { [KITCHEN_DEVICE_COOKIE]: 'fixture' } } as unknown as Request);
  expect(snapshot).toHaveBeenLastCalledWith('fixture');
  for (const handler of [controller.pair, controller.snapshot]) {
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(ThrottlerGuard);
  }
});

it('requires JWT, admin role and settings.update for management', () => {
  expect(Reflect.getMetadata(GUARDS_METADATA, KitchenDeviceAdminController)).toEqual([JwtAuthGuard, RolesGuard]);
  expect(Reflect.getMetadata(ROLES_KEY, KitchenDeviceAdminController)).toEqual(['admin']);
  expect(Reflect.getMetadata(PERMISSIONS_KEY, KitchenDeviceAdminController)).toEqual(['settings.update']);
});
