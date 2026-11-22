import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { WhatsappChannelModule } from '../whatsapp-channel/whatsapp-channel.module';
import { WhatsappChannelPolicyModule } from './channel-policy/whatsapp-channel-policy.module';
import { WhatsappControlPlaneController } from './whatsapp-control-plane.controller';
import { WhatsappControlPlaneService } from './whatsapp-control-plane.service';

@Module({
  imports: [PrismaModule, AuditModule, WhatsappChannelModule, WhatsappChannelPolicyModule],
  controllers: [WhatsappControlPlaneController],
  providers: [WhatsappControlPlaneService],
  exports: [WhatsappControlPlaneService],
})
export class WhatsappControlPlaneModule {}
