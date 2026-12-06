import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { SofiaWhatsappQrGatewayProvider } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.provider';
import { WhatsappChannelController } from './whatsapp-channel.controller';
import { WhatsappClosingGroupController } from './whatsapp-closing-group.controller';
import { WhatsappClosingGroupService } from './whatsapp-closing-group.service';
import { WhatsappInboundConsumer, WhatsappInboundRouter } from './whatsapp-inbound-consumer';

@Module({
  imports: [ConfigModule, PrismaModule, AuditModule],
  controllers: [WhatsappChannelController, WhatsappClosingGroupController],
  providers: [
    WhatsappClosingGroupService,
    WhatsappInboundRouter,
    { provide: WhatsappInboundConsumer, useExisting: WhatsappInboundRouter },
    SofiaWhatsappQrGatewayProvider,
    SofiaWhatsappQrGatewayService,
  ],
  exports: [WhatsappClosingGroupService, WhatsappInboundRouter, SofiaWhatsappQrGatewayService, SofiaWhatsappQrGatewayProvider],
})
export class WhatsappChannelModule {}
