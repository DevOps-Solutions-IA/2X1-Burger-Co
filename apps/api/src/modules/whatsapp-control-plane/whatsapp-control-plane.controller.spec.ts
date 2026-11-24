import { ExecutionContext, INestApplication, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { WhatsappControlPlaneModule } from './whatsapp-control-plane.module';

const requested = { invoice: false, paymentReceipt: false, orderReady: false, deliveryDispatch: false, cashClose: false, sofia: false };

describe('WhatsApp control plane HTTP (mock authentication/database only)', () => {
  let app: INestApplication;
  const setting = { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(), updateMany: jest.fn() };
  const audit = { log: jest.fn().mockResolvedValue({}) };
  const prisma = { setting, $transaction: jest.fn(async (callback) => callback({ setting })) };

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({ imports: [WhatsappControlPlaneModule] })
      .overrideProvider(PrismaService).useValue(prisma)
      .overrideProvider(AuditService).useValue(audit)
      // Explicit test identity adapter; this is not JWT signature verification.
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest();
        const identity = req.headers['x-test-identity'];
        if (!identity) throw new UnauthorizedException();
        req.user = { sub: 'test-actor', roles: [identity], permissions: req.headers['x-test-permission'] ? [req.headers['x-test-permission']] : [] };
        return true;
      } })
      .compile();
    app = testingModule.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true, transformOptions: { enableImplicitConversion: true } }));
    await app.init();
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => { await app?.close(); });

  it('requires authentication', async () => {
    await request(app.getHttpServer()).get('/settings/whatsapp').expect(401);
    expect(setting.findUnique).not.toHaveBeenCalled();
  });
  it('allows supervisor reads with permission and no-store', async () => {
    const response = await request(app.getHttpServer()).get('/settings/whatsapp')
      .set('x-test-identity', 'supervisor').set('x-test-permission', 'settings.read').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({ schemaVersion: 1, revision: 0, requested });
  });
  it('denies supervisor writes even with update permission', async () => {
    await request(app.getHttpServer()).patch('/settings/whatsapp/requested')
      .set('x-test-identity', 'supervisor').set('x-test-permission', 'settings.update')
      .send({ expectedRevision: 0, requested }).expect(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each([
    { expectedRevision: 0, requested: { ...requested, invoice: 'true' } },
    { expectedRevision: '0', requested },
    { expectedRevision: 0, requested, effective: {} },
    { expectedRevision: 0, requested: { ...requested, token: 'test' } },
    { expectedRevision: 0 },
  ])('rejects raw malformed body despite global implicit conversion: %j', async (body) => {
    await request(app.getHttpServer()).patch('/settings/whatsapp/requested')
      .set('x-test-identity', 'admin').set('x-test-permission', 'settings.update')
      .send(body).expect(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('accepts exact admin update and propagates the authenticated actor to audit', async () => {
    const response = await request(app.getHttpServer()).patch('/settings/whatsapp/requested')
      .set('x-test-identity', 'admin').set('x-test-permission', 'settings.update')
      .send({ expectedRevision: 0, requested }).expect(200);
    expect(response.body.revision).toBe(1);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ userId: 'test-actor' }), { setting });
  });
});
