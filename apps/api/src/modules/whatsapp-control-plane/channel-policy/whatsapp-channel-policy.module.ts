import { Module } from '@nestjs/common';
import { PrismaModule } from '../../../prisma/prisma.module';
import { AuditModule } from '../../audit/audit.module';
import { WhatsappChannelPolicyController } from './whatsapp-channel-policy.controller';
import { WhatsappChannelPolicyService } from './whatsapp-channel-policy.service';

// Optional standalone registration; the lead may wire the service/controller directly.
@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [WhatsappChannelPolicyController],
  providers: [WhatsappChannelPolicyService],
  exports: [WhatsappChannelPolicyService],
})
export class WhatsappChannelPolicyModule {}
