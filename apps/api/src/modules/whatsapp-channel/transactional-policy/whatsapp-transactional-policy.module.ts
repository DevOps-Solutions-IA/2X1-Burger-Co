import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../../prisma/prisma.module';
import { WhatsappControlPlaneModule } from '../../whatsapp-control-plane/whatsapp-control-plane.module';
import { WhatsappChannelPolicyModule } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.module';
import { WhatsappTransactionalAuthorizationService } from '../transactional-authorization';
import { WhatsappTransactionalPolicyService } from './whatsapp-transactional-policy.service';

@Module({imports:[ConfigModule,PrismaModule,WhatsappControlPlaneModule,WhatsappChannelPolicyModule],
  providers:[WhatsappTransactionalAuthorizationService,WhatsappTransactionalPolicyService],
  exports:[WhatsappTransactionalAuthorizationService,WhatsappTransactionalPolicyService]})
export class WhatsappTransactionalPolicyModule {}
