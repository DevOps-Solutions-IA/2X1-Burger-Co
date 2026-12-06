import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SecureCommandModule } from '../secure-command/secure-command.module';
import { WhatsappControlPlaneModule } from '../whatsapp-control-plane/whatsapp-control-plane.module';
import { WhatsappChannelPolicyModule } from '../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.module';
import { WhatsappChannelModule } from './whatsapp-channel.module';
import { WhatsappTransactionalPolicyModule } from './transactional-policy/whatsapp-transactional-policy.module';
import { WhatsappTransactionalDocumentService } from './transactional-documents/whatsapp-transactional-document.service';
import { WhatsappCashCloseSourceService } from './transactional-documents/whatsapp-cash-close-source.service';
import { WhatsappCashCloseGroupService } from './transactional-send/whatsapp-cash-close-group.service';
import { WhatsappTransactionalDocumentProducer } from './transactional-documents/whatsapp-transactional-document-producer.service';
import { WhatsappTransactionalCommandHandler } from './transactional-send/whatsapp-transactional-command.handler';
import { WhatsappTransactionalRuntimeGate } from './whatsapp-transactional-runtime-gate.service';
import { WhatsappPaidSaleNotifications } from './transactional-documents/whatsapp-paid-sale-notifications';
import { WhatsappTransactionalApprovalsController, WhatsappTransactionalApprovalsService } from './whatsapp-transactional-approvals.controller';

@Module({
  imports:[ConfigModule,PrismaModule,AuditModule,NotificationsModule,SecureCommandModule,
    WhatsappChannelModule,WhatsappControlPlaneModule,WhatsappChannelPolicyModule,WhatsappTransactionalPolicyModule],
  providers:[
    WhatsappTransactionalDocumentService,WhatsappTransactionalDocumentProducer,WhatsappCashCloseSourceService,WhatsappCashCloseGroupService,
    WhatsappTransactionalCommandHandler,WhatsappTransactionalRuntimeGate,WhatsappPaidSaleNotifications,
    WhatsappTransactionalApprovalsService],
  controllers: [WhatsappTransactionalApprovalsController],
  exports:[WhatsappTransactionalPolicyModule,
    WhatsappTransactionalDocumentProducer,WhatsappTransactionalRuntimeGate],
})
export class WhatsappTransactionalModule {}
