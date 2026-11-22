import 'reflect-metadata';
import { ExecutionContext, INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { WhatsappChannelPolicyController } from './whatsapp-channel-policy.controller';
import { WhatsappChannelPolicyModule } from './whatsapp-channel-policy.module';

const route = '/settings/whatsapp/channel/policy';
const body = { expectedRevision: 0, enabled: true, paused: false };

describe('channel policy HTTP (test identity and in-memory database only)', () => {
  let app: INestApplication;
  const setting = { findUnique: jest.fn(), create: jest.fn(), updateMany: jest.fn() };
  const audit = { log: jest.fn() };
  const tx = { setting };
  const prisma = { setting, $transaction: jest.fn(async callback => callback(tx)) };

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({ imports: [WhatsappChannelPolicyModule] })
      .overrideProvider(PrismaService).useValue(prisma)
      .overrideProvider(AuditService).useValue(audit)
      // Tests RBAC routing, not JWT signature verification.
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest();
        if (!req.headers['x-test-role']) throw new UnauthorizedException();
        req.user = { sub: 'test-actor', roles: [req.headers['x-test-role']],
          permissions: req.headers['x-test-permission'] ? [req.headers['x-test-permission']] : [] };
        return true;
      } }).compile();
    app = testingModule.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true } }));
    await app.init();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    setting.findUnique.mockResolvedValue(null);
    setting.create.mockResolvedValue({});
    setting.updateMany.mockResolvedValue({ count: 1 });
    audit.log.mockResolvedValue({});
    prisma.$transaction.mockImplementation(async callback => callback(tx));
  });
  afterAll(async () => { await app?.close(); });

  it('registers JWT and roles guards', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, WhatsappChannelPolicyController)).toEqual([JwtAuthGuard, RolesGuard]);
  });
  it.each(['get', 'patch'] as const)('requires authentication for %s', async method => {
    await request(app.getHttpServer())[method](route).send(body).expect(401);
    expect(setting.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each(['admin', 'supervisor'])('allows %s with settings.read, defaults and no-store', async role => {
    const res = await request(app.getHttpServer()).get(route)
      .set('x-test-role', role).set('x-test-permission', 'settings.read').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ schemaVersion: 1, revision: 0, enabled: false, paused: true });
  });
  it.each([
    ['get', 'admin', ''], ['get', 'supervisor', ''], ['get', 'cashier', 'settings.read'],
    ['patch', 'supervisor', 'settings.update'], ['patch', 'cashier', 'settings.update'],
    ['patch', 'admin', ''], ['patch', 'admin', 'settings.read'],
  ])('denies %s role=%s permission=%s', async (method, role, permission) => {
    const req = method === 'get' ? request(app.getHttpServer()).get(route) : request(app.getHttpServer()).patch(route);
    await req.set('x-test-role', role).set('x-test-permission', permission).send(body).expect(403);
    expect(setting.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each([
    { ...body, enabled: 'true' }, { ...body, paused: 'false' }, { ...body, expectedRevision: '0' },
    { ...body, schemaVersion: 1 }, { ...body, actorId: 'forged' }, { ...body, token: 'private-test-value' },
    { expectedRevision: 0, enabled: true }, {},
  ])('rejects malformed raw input despite implicit conversion %j', async value => {
    const res = await request(app.getHttpServer()).patch(route)
      .set('x-test-role', 'admin').set('x-test-permission', 'settings.update').send(value).expect(400);
    expect(res.body.message).toBe('Invalid WhatsApp channel policy.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('accepts an exact patch with no-store and authenticated audit actor', async () => {
    const res = await request(app.getHttpServer()).patch(route)
      .set('x-test-role', 'admin').set('x-test-permission', 'settings.update').send(body).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ schemaVersion: 1, revision: 1, enabled: true, paused: false });
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ userId: 'test-actor', entityId: 'whatsapp.channel.v1' }), tx);
  });
  it('propagates stale revision as 409 without mutation', async () => {
    setting.findUnique.mockResolvedValue({ value: { schemaVersion: 1, revision: 2, enabled: false, paused: true } });
    await request(app.getHttpServer()).patch(route).set('x-test-role', 'admin')
      .set('x-test-permission', 'settings.update').send(body).expect(409);
    expect(setting.create).not.toHaveBeenCalled();
    expect(setting.updateMany).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });
  it.each(['get', 'patch'] as const)('sanitizes corrupt policy errors on %s', async method => {
    setting.findUnique.mockResolvedValue({ value: { token: 'private-test-value' } });
    const res = await request(app.getHttpServer())[method](route).set('x-test-role', 'admin')
      .set('x-test-permission', method === 'get' ? 'settings.read' : 'settings.update').send(body).expect(503);
    expect(res.body.message).toBe('WhatsApp channel policy unavailable.');
    expect(JSON.stringify(res.body)).not.toContain('private-test-value');
  });
});
