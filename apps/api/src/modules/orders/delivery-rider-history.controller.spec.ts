import 'reflect-metadata';
import { INestApplication, UnauthorizedException, ValidationPipe, type ExecutionContext } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DeliveryRiderHistoryController } from './delivery-rider-history.controller';
import { DeliveryRiderHistoryService } from './delivery-rider-history.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';

describe('GET /delivery-rider/history HTTP boundary (no DB)', () => {
  let app: INestApplication;
  const aggregate = jest.fn().mockResolvedValue({ _count: { _all: 0 }, _sum: { deliveryFee: null } });
  const findMany = jest.fn().mockResolvedValue([]);
  const transaction = jest.fn(async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
    fn({ orderTicket: { aggregate, findMany } } as unknown as Prisma.TransactionClient));

  beforeAll(async () => {
    const testingModule = await Test.createTestingModule({
      controllers: [DeliveryRiderHistoryController],
      providers: [DeliveryRiderHistoryService, { provide: PrismaService, useValue: { $transaction: transaction } }],
    }).overrideGuard(JwtAuthGuard).useValue({ canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined>;
        user?: { sub: string; roles: string[]; permissions: string[] } }>();
      const role = req.headers['x-test-role'];
      if (!role) throw new UnauthorizedException();
      req.user = { sub: 'rider-a', roles: [role], permissions: req.headers['x-test-deny-permission']
        ? ['orders.read'] : ['orders.read', 'delivery.read'] };
      return true;
    } }).overrideGuard(RolesGuard).useValue(new RolesGuard(new Reflector(),
      { log: jest.fn() } as unknown as ConstructorParameters<typeof RolesGuard>[1],
      { setActor: jest.fn() } as unknown as ConstructorParameters<typeof RolesGuard>[2])).compile();
    app = testingModule.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => { await app?.close(); });

  it('accepts bounded query strings and marks authenticated responses no-store', async () => {
    const response = await request(app.getHttpServer()).get('/delivery-rider/history')
      .set('x-test-role', 'delivery').query({ from: '2026-11-08', to: '2026-11-08', page: '2', pageSize: '50' }).expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body).toEqual({ items: [], total: 0, page: 2, pageSize: 50,
      summary: { deliveredCount: 0, deliveryFeeTotal: '0.00' },
      period: { from: '2026-11-08', to: '2026-11-08', timeZone: 'America/Bogota' } });
    expect(findMany.mock.calls[0]![0]).toMatchObject({ skip: 50, take: 50 });
  });

  it('enforces authentication, role intersection and both permissions before DB access', async () => {
    await request(app.getHttpServer()).get('/delivery-rider/history').expect(401);
    await request(app.getHttpServer()).get('/delivery-rider/history').set('x-test-role', 'cashier').expect(403);
    await request(app.getHttpServer()).get('/delivery-rider/history').set('x-test-role', 'delivery')
      .set('x-test-deny-permission', '1').expect(403);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('denies a rider querying another identity and permits an explicit supervisor filter', async () => {
    await request(app.getHttpServer()).get('/delivery-rider/history?riderId=rider-b').set('x-test-role', 'delivery').expect(403);
    expect(transaction).not.toHaveBeenCalled();
    await request(app.getHttpServer()).get('/delivery-rider/history?riderId=rider-b').set('x-test-role', 'supervisor').expect(200);
    expect(aggregate.mock.calls[0]![0].where.assignedRiderId).toBe('rider-b');
  });

  it.each(['page=1e2', 'page=0', 'pageSize=51', 'page=1&page=2', 'from=2026-02-30',
    'from=2026-11-08T00%3A00%3A00Z', 'actorSub=rider-b', 'riderId=', 'from=2025-01-01&to=2026-11-08'])(
    'rejects invalid or forged query %s before DB access', async query => {
    await request(app.getHttpServer()).get(`/delivery-rider/history?${query}`).set('x-test-role', 'delivery').expect(400);
    expect(transaction).not.toHaveBeenCalled();
  });
});
