import { ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service';
import { AuditContextService } from '../audit/audit-context.service';
import request from 'supertest';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { WhatsappClosingGroupController } from './whatsapp-closing-group.controller';
import { WhatsappClosingGroupService } from './whatsapp-closing-group.service';

describe('Cierre de caja: selector de grupos, permisos del panel', () => {
  let app: INestApplication;
  const groups = {
    list: jest.fn().mockResolvedValue({ schemaVersion: 1, revision: 0,
      connected: false, groups: [], selectedGroupId: null, selectedGroupLabel: null,
      needsReverification: false, sendingAuthorized: false }),
    select: jest.fn().mockResolvedValue({ schemaVersion: 1, revision: 1,
      connected: false, groups: [], selectedGroupId: null, selectedGroupLabel: null,
      needsReverification: true, sendingAuthorized: false }),
  };

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      controllers: [WhatsappClosingGroupController],
      providers: [{ provide: WhatsappClosingGroupService, useValue: groups },
        { provide: AuditService, useValue: { log: jest.fn().mockResolvedValue({}) } },
        { provide: ConfigService, useValue: { get: () => 'test' } },
        AuditContextService],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      const role = req.headers['x-test-role'];
      if (!role) throw new UnauthorizedException();
      req.user = { sub: 'operator', roles: [role], permissions: ['settings.read', 'settings.update'] };
      return true;
    } }).compile();
    app = testingModule.createNestApplication();
    await app.init();
  });
  afterAll(async () => { await app.close(); });
  beforeEach(() => jest.clearAllMocks());
  const route = '/settings/whatsapp/channel/closing-group';

  it('GET: anónimo y cajero denegados; supervisor puede consultar sin guardar', async () => {
    await request(app.getHttpServer()).get(route).expect(401);
    await request(app.getHttpServer()).get(route).set('x-test-role', 'cashier').expect(403);
    const response = await request(app.getHttpServer()).get(route).set('x-test-role', 'supervisor').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.sendingAuthorized).toBe(false);
    expect(groups.select).not.toHaveBeenCalled();
  });

  it('POST: solo administrador, nunca lo interpreta como envío', async () => {
    const body = { groupId: 'a'.repeat(64), expectedRevision: 0 };
    await request(app.getHttpServer()).post(route).send(body).expect(401);
    await request(app.getHttpServer()).post(route).set('x-test-role', 'cashier').send(body).expect(403);
    await request(app.getHttpServer()).post(route).set('x-test-role', 'supervisor').send(body).expect(403);
    expect(groups.select).not.toHaveBeenCalled();
    const response = await request(app.getHttpServer()).post(route).set('x-test-role', 'admin').send(body).expect(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.sendingAuthorized).toBe(false);
    expect(groups.select).toHaveBeenCalledWith(body, 'operator');
  });
});
