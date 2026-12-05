import 'reflect-metadata';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SettingsController } from './settings.controller';

describe('thermal printer settings route boundaries', () => {
  function handler(name: string): object {
    const method: unknown = Object.getOwnPropertyDescriptor(SettingsController.prototype, name)?.value;
    expect(typeof method).toBe('function');
    return method as object;
  }

  it('retains JWT authentication and RBAC for every settings route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SettingsController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, handler('update'))).toEqual(['admin']);
    expect(Reflect.getMetadata(ROLES_KEY, handler('findAll'))).toEqual(['admin', 'supervisor']);
  });

  it('exposes timing only to kitchen-authorized roles with orders.read', () => {
    const method = handler('getKitchenTiming');
    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('kitchen-timing');
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['admin','cashier','supervisor']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, method)).toEqual(['orders.read']);
  });

  it('requires sales.read for the safe configuration endpoint', () => {
    const method = handler('getThermalPrinterSettings');
    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('thermal-printer');
    expect(Reflect.getMetadata(PERMISSIONS_KEY, method)).toEqual(['sales.read']);
  });

  it('exposes only read-only delivery origin/provider readiness to admin and supervisor', () => {
    const method = handler('getDeliveryConfiguration');
    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('delivery-origin');
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['admin', 'supervisor']);
  });

  it('limits test PDF generation to admin with settings authority', () => {
    const method = handler('getThermalPrinterTestPdf');
    expect(Reflect.getMetadata(PATH_METADATA, method)).toBe('thermal-printer/test-pdf');
    expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(['admin']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, method)).toEqual(['settings.update']);
  });
});
