import 'reflect-metadata';
import { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuditContextService } from '../audit/audit-context.service';
import { RolesGuard } from '../../common/guards/roles.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/permissions.decorator';
import { WhatsappControlPlaneController } from './whatsapp-control-plane.controller';
import { WhatsappControlPlaneService } from './whatsapp-control-plane.service';
import { parseUpdateWhatsappRequested } from './dto/update-whatsapp-requested.dto';

const key = 'whatsapp.control-plane.v1';
const flags = (enabled = false) => ({ invoice: enabled, paymentReceipt: enabled, orderReady: enabled, deliveryDispatch: enabled, cashClose: enabled, sofia: enabled });
const state = (revision = 0) => ({ schemaVersion: 1, revision, requested: flags() });
const body = () => ({ expectedRevision: 0, requested: flags(true) });

// Explicit in-memory transaction mock: no PrismaClient, provider or database connection.
function harness(value: unknown = null) {
  let committed = value;
  let audits = 0;
  const tx = {
    setting: {
      findUnique: jest.fn(async () => committed === null ? null : { value: committed }),
      create: jest.fn(async (args) => { pending = args.data.value; }),
      updateMany: jest.fn(async (args) => { pending = args.data.value; return { count: 1 }; }),
    },
  };
  let pending: unknown;
  const audit = { log: jest.fn(async () => { audits += 1; }) };
  const prisma = {
    setting: tx.setting,
    $transaction: jest.fn(async (callback) => {
      pending = committed;
      const result = await callback(tx);
      committed = pending;
      return result;
    }),
  };
  const service = new WhatsappControlPlaneService(prisma as unknown as PrismaService, audit as unknown as AuditService);
  return { service, prisma, tx, audit, committed: () => committed, audits: () => audits };
}

describe('WhatsApp control plane strict validation', () => {
  it('accepts exactly the requested contract', () => expect(parseUpdateWhatsappRequested(body())).toEqual(body()));
  it.each(['effective', 'evidence', 'token', 'provider', 'extra'])('rejects unknown top-level %s', (field) => {
    expect(() => parseUpdateWhatsappRequested({ ...body(), [field]: {} })).toThrow();
  });
  it.each(['effective', 'evidence', 'token', 'provider'])('rejects unknown requested %s', (field) => {
    expect(() => parseUpdateWhatsappRequested({ ...body(), requested: { ...flags(), [field]: true } })).toThrow();
  });
  it.each(Object.keys(flags()))('requires a real boolean for %s', (field) => {
    for (const invalid of [undefined, null, 'true', 'false', 0, 1, {}]) {
      expect(() => parseUpdateWhatsappRequested({ ...body(), requested: { ...flags(), [field]: invalid } })).toThrow();
    }
  });
  it.each([-1, 0.5, '0', null, undefined, Number.MAX_SAFE_INTEGER + 1])('rejects invalid revision %s', (expectedRevision) => {
    expect(() => parseUpdateWhatsappRequested({ ...body(), expectedRevision })).toThrow();
  });
});

describe('WhatsApp control plane persistence (mock database only)', () => {
  it('defaults a missing row without writing', async () => {
    const h = harness();
    const result = await h.service.getSettings();
    expect(result).toMatchObject(state());
    expect(Object.values(result.effective)).toEqual(Array(6).fill({ enabled: false, state: 'DISABLED', blockers: [] }));
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each([{}, { ...state(), revision: -1 }, { ...state(), schemaVersion: 2 }, { ...state(), requested: {} }, { ...state(), effective: {} }])('fails closed on corrupt persisted data %j', async (corrupt) => {
    const h = harness(corrupt);
    await expect(h.service.getSettings()).rejects.toMatchObject({ status: 503 });
    await expect(h.service.updateRequested(body(), 'actor')).rejects.toMatchObject({ status: 503 });
    expect(h.tx.setting.create).not.toHaveBeenCalled();
    expect(h.tx.setting.updateMany).not.toHaveBeenCalled();
  });
  it('creates revision one with atomic audit and honest blockers', async () => {
    const h = harness();
    const result = await h.service.updateRequested(body(), 'actor');
    expect(result.revision).toBe(1);
    expect(h.tx.setting.create).toHaveBeenCalledWith({ data: { key, value: { schemaVersion: 1, revision: 1, requested: flags(true) }, isPublic: false } });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ userId: 'actor', before: state(), after: { schemaVersion: 1, revision: 1, requested: flags(true) } }), h.tx);
    for (const capability of ['orderReady', 'deliveryDispatch','invoice','paymentReceipt'] as const) {
      expect(result.effective[capability]).toEqual({ enabled: false, state: 'BLOCKED', blockers: ['OWNER_AUTHORIZATION_EVIDENCE_REQUIRED'] });
    }
    expect(result.effective.cashClose).toEqual({enabled:false,state:'BLOCKED',blockers:['CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE']});
    expect(result.effective.sofia).toEqual({ enabled: false, state: 'BLOCKED', blockers: ['SOFIA_ACTIVATION_REQUIRED', 'OWNER_AUTHORIZATION_EVIDENCE_REQUIRED'] });
  });
  it('uses key and JSON revision CAS on an existing row', async () => {
    const h = harness(state());
    await h.service.updateRequested(body(), 'actor');
    expect(h.tx.setting.findUnique).toHaveBeenCalledWith({ where: { key }, select: { value: true } });
    expect(h.tx.setting.updateMany).toHaveBeenCalledWith({ where: { key, value: { path: ['revision'], equals: 0 } }, data: { value: { schemaVersion: 1, revision: 1, requested: flags(true) } } });
  });
  it.each([null, state(1)])('rejects stale revision without audit/write', async (value) => {
    const h = harness(value);
    await expect(h.service.updateRequested({ ...body(), expectedRevision: 3 }, 'actor')).rejects.toMatchObject({ status: 409 });
    expect(h.tx.setting.create).not.toHaveBeenCalled();
    expect(h.tx.setting.updateMany).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('rejects a lost CAS without audit', async () => {
    const h = harness(state());
    h.tx.setting.updateMany.mockResolvedValue({ count: 0 });
    await expect(h.service.updateRequested(body(), 'actor')).rejects.toMatchObject({ status: 409 });
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('maps a concurrent first create P2002 to 409', async () => {
    const h = harness();
    h.tx.setting.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('collision', { code: 'P2002', clientVersion: 'test' }));
    await expect(h.service.updateRequested(body(), 'actor')).rejects.toMatchObject({ status: 409 });
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it.each([null, state()])('does not commit if audit fails (%j)', async (value) => {
    const h = harness(value);
    h.audit.log.mockRejectedValue(new Error('audit unavailable'));
    await expect(h.service.updateRequested(body(), 'actor')).rejects.toMatchObject({ status: 503 });
    expect(h.committed()).toEqual(value);
  });
  it('does not misreport an audit P2002 as a settings revision conflict', async () => {
    const h = harness();
    h.audit.log.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('audit collision', { code: 'P2002', clientVersion: 'test' }));
    await expect(h.service.updateRequested(body(), 'actor')).rejects.toMatchObject({ status: 503 });
    expect(h.committed()).toBeNull();
  });
  it('sanitizes database errors without resetting', async () => {
    const h = harness();
    h.tx.setting.findUnique.mockRejectedValue(new Error('sensitive database detail'));
    await expect(h.service.getSettings()).rejects.toMatchObject({ status: 503, message: 'WhatsApp control plane unavailable.' });
    await expect(h.service.updateRequested(body(), 'actor')).rejects.toMatchObject({ status: 503, message: 'WhatsApp control plane unavailable.' });
  });
  it('rejects unsafe revision increment', async () => {
    const h = harness(state(Number.MAX_SAFE_INTEGER));
    await expect(h.service.updateRequested({ ...body(), expectedRevision: Number.MAX_SAFE_INTEGER }, 'actor')).rejects.toMatchObject({ status: 409 });
    expect(h.audit.log).not.toHaveBeenCalled();
  });
});

describe('WhatsApp control plane route authorization', () => {
  const controller = WhatsappControlPlaneController;
  const proto = controller.prototype;
  it('uses authenticated settings routes with roles AND permissions', () => {
    expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe('settings/whatsapp');
    expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.getSettings)).toEqual(['admin', 'supervisor']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.getSettings)).toEqual(['settings.read']);
    expect(Reflect.getMetadata(PATH_METADATA, proto.updateRequested)).toBe('requested');
    expect(Reflect.getMetadata(ROLES_KEY, proto.updateRequested)).toEqual(['admin']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.updateRequested)).toEqual(['settings.update']);
  });
  it.each([
    ['getSettings', undefined, [], 401],
    ['getSettings', ['admin'], [], 403],
    ['getSettings', ['cashier'], ['settings.read'], 403],
    ['getSettings', ['supervisor'], ['settings.read'], 200],
    ['getSettings', ['admin'], ['settings.read'], 200],
    ['updateRequested', ['supervisor'], ['settings.update'], 403],
    ['updateRequested', ['admin'], [], 403],
    ['updateRequested', ['admin'], ['settings.update'], 200],
  ])('%s roles=%j permissions=%j => %s', async (method, roles, permissions, status) => {
    const guard = new RolesGuard(new Reflector(), { log: jest.fn() } as unknown as AuditService, { setActor: jest.fn() } as unknown as AuditContextService);
    const context = { getHandler: () => proto[method as keyof typeof proto], getClass: () => controller, switchToHttp: () => ({ getRequest: () => ({ user: roles ? { sub: 'actor', roles, permissions } : undefined }) }) } as unknown as ExecutionContext;
    if (status === 200) expect(await guard.canActivate(context)).toBe(true);
    else await expect(guard.canActivate(context)).rejects.toMatchObject({ status });
  });
});
