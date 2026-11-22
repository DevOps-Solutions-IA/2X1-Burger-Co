import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { WhatsappChannelModule } from './whatsapp-channel.module';
import { WhatsappInboundRouter } from './whatsapp-inbound-consumer';

describe('one WhatsApp channel, optional SOFIA consumer', () => {
  it('boots the global module without loading the SOFIA agent', async () => {
    const testingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({isGlobal:true,ignoreEnvFile:true}), WhatsappChannelModule],
    }).overrideProvider(PrismaService).useValue({}).overrideProvider(AuditService).useValue({}).compile();
    expect(testingModule.get(SofiaWhatsappQrGatewayService)).toBeDefined();
    expect(testingModule.get(WhatsappInboundRouter)).toBeDefined();
    await testingModule.close();
  });
  it('does not fabricate inbound processing without a registered consumer', () => {
    const router = new WhatsappInboundRouter();
    expect(() => router.processInboundWebhook('qr_gateway',{},{})).toThrow('WHATSAPP_INBOUND_CONSUMER_UNAVAILABLE');
  });
  it('forwards once, rejects a competing registration and releases the consumer safely', async () => {
    const router = new WhatsappInboundRouter();
    const handler = jest.fn().mockResolvedValue({processingStatus:'RECEIVED'});
    const unregister = router.register(handler);
    expect(() => router.register(handler)).toThrow('WHATSAPP_INBOUND_CONSUMER_ALREADY_REGISTERED');
    await expect(router.processInboundWebhook('qr_gateway',{externalMessageId:'test'},{}))
      .resolves.toEqual({processingStatus:'RECEIVED'});
    expect(handler).toHaveBeenCalledTimes(1);
    unregister();
    expect(() => router.processInboundWebhook('qr_gateway',{},{})).toThrow();
    const next = jest.fn().mockResolvedValue({}); router.register(next); unregister();
    await router.processInboundWebhook('qr_gateway',{},{}); expect(next).toHaveBeenCalledTimes(1);
  });
  it('never registers a second transport in SofiaModule', () => {
    const content=readFileSync(path.join(__dirname,'../sofia/sofia.module.ts'),'utf8');
    expect(content).toContain('WhatsappChannelModule');
    const providers=(content.split('providers: [')[1] ?? '').split('exports: [')[0];
    expect(providers).toBeTruthy();
    expect(providers).not.toContain('SofiaWhatsappQrGatewayService');
    expect(providers).not.toContain('SofiaWhatsappQrGatewayProvider');
    const channel=readFileSync(path.join(__dirname,'whatsapp-channel.module.ts'),'utf8');
    expect(channel).not.toContain('SofiaModule');
    const gateway=readFileSync(path.join(__dirname,'../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service.ts'),'utf8');
    expect(gateway).not.toContain('SofiaWhatsappService');
    expect(gateway).toContain('WhatsappInboundConsumer');
  });
});
