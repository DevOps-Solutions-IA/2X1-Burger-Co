import { ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuditService } from '../audit/audit.service';
import { AuditContextService } from '../audit/audit-context.service';
import { SofiaWhatsappQrGatewayController } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.controller';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { WhatsappChannelController } from './whatsapp-channel.controller';

describe('global channel HTTP and legacy aliases share one security boundary', () => {
  let app: INestApplication;
  const state={status:'DISCONNECTED',qrAvailable:false,qrImageDataUrl:null};
  const channel={getStatus:jest.fn().mockResolvedValue(state),getCode:jest.fn().mockResolvedValue(state),
    connect:jest.fn().mockResolvedValue(state),disconnect:jest.fn().mockResolvedValue(state),logout:jest.fn().mockResolvedValue(state),
    getDiscoveryResult:jest.fn().mockResolvedValue({available:false})};
  beforeAll(async()=>{
    const testingModule=await Test.createTestingModule({controllers:[WhatsappChannelController,SofiaWhatsappQrGatewayController],
      providers:[{provide:SofiaWhatsappQrGatewayService,useValue:channel},AuditContextService,
        {provide:AuditService,useValue:{log:jest.fn().mockResolvedValue({})}},
        {provide:ConfigService,useValue:{get:()=> 'test'}}]})
      .overrideGuard(JwtAuthGuard).useValue({canActivate(context:ExecutionContext){
        const req=context.switchToHttp().getRequest(); if(!req.headers['x-test-role'])throw new UnauthorizedException();
        req.user={sub:'operator',roles:[req.headers['x-test-role']],permissions:['settings.read','settings.update']};return true;
      }}).compile();
    app=testingModule.createNestApplication();await app.init();
  });
  afterAll(async()=>{await app?.close();});
  beforeEach(()=>jest.clearAllMocks());
  it.each(['/settings/whatsapp/channel/status','/admin/sofia/whatsapp/qr/status','/admin/sofia/whatsapp/qr/code'])('protects QR reads and prohibits caches: %s',async route=>{
    await request(app.getHttpServer()).get(route).expect(401);
    await request(app.getHttpServer()).get(route).set('x-test-role','cashier').expect(403);
    const response=await request(app.getHttpServer()).get(route).set('x-test-role','supervisor').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });
  it.each(['connect','disconnect','logout'] as const)('requires admin on both %s aliases',async operation=>{
    for(const prefix of ['/settings/whatsapp/channel','/admin/sofia/whatsapp/qr']){
      await request(app.getHttpServer()).post(`${prefix}/${operation}`).set('x-test-role','supervisor').expect(403);
      expect(channel[operation]).not.toHaveBeenCalled();
    }
    for(const prefix of ['/settings/whatsapp/channel','/admin/sofia/whatsapp/qr']){
      const response=await request(app.getHttpServer()).post(`${prefix}/${operation}`).set('x-test-role','admin').expect(201);
      expect(response.headers['cache-control']).toBe('no-store');
    }
    expect(channel[operation]).toHaveBeenCalledTimes(2);
    expect(channel[operation]).toHaveBeenLastCalledWith(expect.objectContaining({sub:'operator',roles:['admin']}));
  });
  it('keeps the one-time custody result admin-only and uncacheable',async()=>{
    const route='/admin/sofia/whatsapp/qr/discovery-result';
    await request(app.getHttpServer()).get(route).set('x-test-role','supervisor').expect(403);
    expect(channel.getDiscoveryResult).not.toHaveBeenCalled();
    const response=await request(app.getHttpServer()).get(route).set('x-test-role','admin').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
