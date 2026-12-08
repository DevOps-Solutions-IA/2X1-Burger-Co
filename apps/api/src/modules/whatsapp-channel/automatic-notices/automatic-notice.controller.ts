import { BadRequestException, Body, ConflictException, Controller, Get, Header, Param, Patch, Post, UseGuards, Optional } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { AUTOMATIC_NOTICE_POLICY_KEY, automaticPolicy, noticeId, resolveAutomaticAuthorization } from './automatic-notice.contract';
import { AutomaticNoticeService } from './automatic-notice.service';
import { AutomaticNoticeTransport } from './automatic-notice-worker.service';
import { WhatsappClosingGroupService } from '../whatsapp-closing-group.service';

const policyUpdate = z.strictObject({
  expectedRevision: z.number().int().min(0).max(2147483646),
  policy: automaticPolicy.omit({ revision: true, schemaVersion: true }),
});

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class AutomaticNoticeController {
  constructor(private readonly prisma: PrismaService, private readonly notices: AutomaticNoticeService,
    private readonly audit: AuditService, @Optional() private readonly transport?: AutomaticNoticeTransport,
    @Optional() private readonly groups?: WhatsappClosingGroupService) {}

  @Get('settings/whatsapp/automatic-notices')
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  async list() {
    const [policy, history] = await Promise.all([this.notices.policy(this.prisma), this.notices.list()]);
    const accounts = await this.prisma.whatsappProviderAccount.findMany({ where: {
      provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY', lastVerifiedAt: { not: null },
    }, select: { id: true, externalAccountHash: true }, orderBy: { id: 'asc' } });
    let state: 'DISABLED' | 'CERTIFICATION_REQUIRED' | 'DISCONNECTED' | 'READY' = 'DISABLED';
    let groupReady = false;
    if (policy && !policy.paused && await this.notices.channelEnabled(this.prisma)) {
      state = 'CERTIFICATION_REQUIRED';
      try {
        const account = accounts.find(row => row.id === policy.accountId);
        const deployment = await this.transport?.deployment();
        const now = new Date();
        const grant = account && deployment && resolveAutomaticAuthorization(deployment,
          { policy, accountHash: account.externalAccountHash, occurredAt: now }, now);
        if (grant) {
          state = deployment!.ready ? 'READY' : 'DISCONNECTED';
          const selection = await this.prisma.$transaction(tx => this.groups?.selectionForCashClose(tx) ?? Promise.resolve(null));
          groupReady = state === 'READY' && policy.enabled.CASH_CLOSED && (deployment!.mode === 'operational' || (!!selection
            && selection.accountHash === account!.externalAccountHash && grant.cashGroupHashes.includes(selection.groupHash)));
        }
      } catch { state = 'CERTIFICATION_REQUIRED'; groupReady = false; }
    }
    return { policy, history, accounts: accounts.map(({ id }) => ({ id })), state, groupReady };
  }

  @Patch('settings/whatsapp/automatic-notices')
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  async configure(@Body() body: unknown, @CurrentUser('sub') actorId: string) {
    const parsed = policyUpdate.safeParse(body);
    if (!parsed.success) throw new BadRequestException('NOTICE_POLICY_INVALID');
    const { expectedRevision, policy } = parsed.data;
    return this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${AUTOMATIC_NOTICE_POLICY_KEY}, 0))`;
      const before = await this.notices.policy(tx);
      if ((before?.revision ?? 0) !== expectedRevision) throw new ConflictException('NOTICE_POLICY_VERSION_CONFLICT');
      const account = await tx.whatsappProviderAccount.findFirst({ where: { id: policy.accountId,
        provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY', lastVerifiedAt: { not: null } }, select: { id: true } });
      if (!account && !policy.paused) throw new ConflictException('VERIFIED_ACCOUNT_REQUIRED');
      const after = { ...policy, allowedCustomerIds: [...new Set(policy.allowedCustomerIds)].sort(),
        schemaVersion: 1, revision: expectedRevision + 1 };
      await tx.setting.upsert({ where: { key: AUTOMATIC_NOTICE_POLICY_KEY },
        create: { key: AUTOMATIC_NOTICE_POLICY_KEY, value: after, isPublic: false },
        update: { value: after, isPublic: false } });
      await this.audit.log({ actorId, actorType: 'USER', action: 'FC05_NOTICE_POLICY_UPDATED', module: 'whatsapp-channel',
        entity: 'Setting', entityId: AUTOMATIC_NOTICE_POLICY_KEY, result: 'SUCCESS', before, after }, tx);
      return after;
    });
  }

  @Get('sales/:saleId/automatic-notice')
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'cashier', 'supervisor')
  @Permissions('sales.read')
  saleHistory(@Param('saleId') saleId: string) {
    if (!noticeId.safeParse(saleId).success) throw new BadRequestException('NOTICE_INPUT_INVALID');
    return this.notices.saleHistory(saleId);
  }

  @Get('orders/:orderId/automatic-notice')
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'cashier', 'supervisor')
  @Permissions('orders.read')
  orderHistory(@Param('orderId') orderId: string) {
    if (!noticeId.safeParse(orderId).success) throw new BadRequestException('NOTICE_INPUT_INVALID');
    return this.notices.orderHistory(orderId);
  }

  @Post('orders/:orderId/automatic-notice/reminder')
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'cashier', 'supervisor')
  @Permissions('orders.update')
  reminder(@Param('orderId') orderId: string, @Body() body: unknown, @CurrentUser('sub') actorId: string) {
    if (!noticeId.safeParse(orderId).success || !z.strictObject({}).safeParse(body).success) {
      throw new BadRequestException('REMINDER_INPUT_INVALID');
    }
    return this.notices.reminder(orderId, actorId);
  }
}
