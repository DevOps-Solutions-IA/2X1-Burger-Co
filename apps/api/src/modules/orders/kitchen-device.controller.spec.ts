import { INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { KitchenDeviceController } from './kitchen-device.controller';
import { KitchenDeviceService } from './kitchen-device.service';

describe('public kitchen snapshot HTTP contract', () => {
  let app: INestApplication;
  const snapshot = jest.fn().mockResolvedValue({ cashState: 'CLOSED', sessionKey: null, orders: [] });

  beforeAll(async () => {
    const testModule = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }])],
      controllers: [KitchenDeviceController],
      providers: [{ provide: KitchenDeviceService, useValue: { snapshot } }],
    }).compile();
    app = testModule.createNestApplication();
    await app.init();
  });

  afterAll(async () => app?.close());

  it('allows an anonymous snapshot and ignores auth, cookies, query and forwarding headers', async () => {
    const http = request(app.getHttpServer());
    const anonymous = await http.get('/kitchen-display/snapshot').expect(200);
    const withHeaders = await http.get('/kitchen-display/snapshot?sessionKey=other')
      .set('Authorization', 'Bearer invalid')
      .set('Cookie', 'kitchen_display_device=old')
      .set('X-Forwarded-For', '198.51.100.1').expect(200);
    expect(anonymous.body).toEqual(withHeaders.body);
    expect(withHeaders.headers['cache-control']).toBe('no-store');
    expect(withHeaders.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(withHeaders.headers['set-cookie']).toBeUndefined();
    expect(snapshot.mock.calls).toEqual([[], []]);
  });

  it('serves only the snapshot and retires the old pairing and administration endpoints', async () => {
    const http = request(app.getHttpServer());
    await http.post('/kitchen-display/pair').expect(404);
    await http.post('/kitchen-display/admin/pairing').expect(404);
    await http.post('/kitchen-display/admin/revoke').expect(404);
    await http.get('/kitchen-display/admin/status').expect(404);
    await http.post('/kitchen-display/snapshot').expect(404);
    const handler = KitchenDeviceController.prototype.snapshot;
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('snapshot');
  });

  it('limits requests by the socket peer even when forwarded IPs rotate', async () => {
    const http = request(app.getHttpServer());
    const first = await http.get('/kitchen-display/snapshot').expect(200);
    const remaining = Number(first.headers['x-ratelimit-remaining']);
    expect(Number(first.headers['x-ratelimit-limit'])).toBe(120);
    for (let i = 0; i < remaining; i++) {
      await http.get('/kitchen-display/snapshot').set('X-Forwarded-For', `198.51.100.${i + 1}`).expect(200);
    }
    const limited = await http.get('/kitchen-display/snapshot')
      .set('X-Forwarded-For', '203.0.113.7').set('X-Real-IP', '203.0.113.8').expect(429);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(limited.headers['x-robots-tag']).toBe('noindex, nofollow');
  });
});
