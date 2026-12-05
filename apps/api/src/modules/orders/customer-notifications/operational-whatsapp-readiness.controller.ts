import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { WhatsappTransactionalAuthorizationService } from '../../whatsapp-channel/transactional-authorization';
import { PrismaService } from '../../../prisma/prisma.service';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

/**
 * Non-mutating readiness diagnostic. No test sends, implicit connection,
 * secret, phone, QR, conversation ID, or business identity is returned.
 */
@Controller('settings/whatsapp/order-notices')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'supervisor')
@Permissions('settings.read')
export class OperationalWhatsappReadinessController {
  constructor(private readonly prisma: PrismaService, private readonly modules: ModuleRef) {}

  @Get('readiness')
  @Header('Cache-Control', 'no-store')
  async getReadiness() {
    const [providerAccounts, conversations, socket] = await Promise.all([
      this.prisma.whatsappProviderAccount.count({ where: { provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' } }),
      this.prisma.whatsappConversation.count({ where: { provider: 'qr_gateway' } }),
      this.modules.get(SofiaWhatsappQrGatewayService, { strict: false }).getStatus().catch(() => null),
    ]);
    const rolloutEnabled = process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED === 'true';
    const rolloutStarted = typeof process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT === 'string'
      && Number.isFinite(Date.parse(process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT));
    const testRecipientConfigured = /^[a-f0-9]{64}$/.test(process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 ?? '');
    const socketConnected = socket?.connected === true && socket.adapterReal === true;
    const workerEnabled = process.env.NOTIFICATION_OUTBOX_WORKER_ENABLED === 'true';
    const sofiaDisabled = process.env.SOFIA_PRODUCTION_ENABLED !== 'true'
      && process.env.SOFIA_AUTO_REPLY_ENABLED !== 'true'
      && process.env.SOFIA_AUTO_SAFE_ENABLED !== 'true';
    // inspect() is advisory, read-only, and never reserves a slot or sends.
    // Do not expose accountId, recipient, signature, paths, or arbitrary error text.
    const authorization = await Promise.all((['orderReady', 'deliveryDispatch'] as const).map(async usage => {
      try {
        const service = this.modules.get(WhatsappTransactionalAuthorizationService, { strict: false });
        const result = await service.inspect(usage);
        return result.allowed === true && Array.isArray(result.blockers) && result.blockers.length === 0;
      } catch { return false; }
    }));
    const commercialRuntime = process.env.NODE_ENV === 'production';
    const signedPilotReady = !commercialRuntime && authorization.every(Boolean);
    const commercialGrantReady = commercialRuntime && authorization.every(Boolean);
    const blockers = [
      ...(!rolloutEnabled ? ['ORDER_NOTICES_DISABLED'] : []),
      ...(!rolloutStarted ? ['ROLLOUT_START_REQUIRED'] : []),
      ...(!commercialRuntime && !testRecipientConfigured ? ['TEST_RECIPIENT_NOT_CONFIGURED'] : []),
      ...(!socketConnected ? ['LIVE_WHATSAPP_SOCKET_NOT_CONNECTED'] : []),
      ...(!providerAccounts ? ['VERIFIED_PROVIDER_ACCOUNT_REQUIRED'] : []),
      ...(!conversations ? ['BOUND_CONVERSATION_REQUIRED'] : []),
      ...(!workerEnabled ? ['NOTIFICATION_OUTBOX_WORKER_DISABLED'] : []),
      ...(!commercialRuntime && !signedPilotReady ? ['SIGNED_LOCAL_PILOT_AUTHORIZATION_REQUIRED'] : []),
      ...(commercialRuntime && !commercialGrantReady ? ['SIGNED_COMMERCIAL_AUTHORIZATION_REQUIRED'] : []),
      'COMMERCIAL_AUTHORIZATION_NOT_CERTIFIED',
      'ADMIN_APPROVAL_STILL_REQUIRED',
      ...(!sofiaDisabled ? ['SOFIA_SEPARATION_NOT_CONFIRMED'] : []),
    ];
    return Object.freeze({
      status: 'NOT_READY' as const,
      autoSendingActive: false as const,
      rolloutEnabled, rolloutStarted: Boolean(rolloutStarted),
      testRecipientConfigured, socketConnected, verifiedProviderAccountPresent: providerAccounts > 0,
      conversationBindingPresent: conversations > 0, workerEnabled, sofiaDisabled,
      signedPilotReady, commercialGrantReady, commercialAuthorizationCertified: false as const,
      blockers,
    });
  }
}
