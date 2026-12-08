import { BadRequestException, Body, ConflictException, Controller, Get, Header, Injectable, NotFoundException, Param, Patch, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { SecureCommandService } from '../secure-command/secure-command.service';
import { SecureCommandError } from '../secure-command/secure-command.errors';

const scopes = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose']
  .map(usage => `whatsapp_transactional:${usage}`);
const selection = { id: true, scope: true, status: true, version: true, expiresAt: true, createdAt: true } as const;
const approvalBody = z.object({ expectedVersion: z.number().int().nonnegative(), confirmed: z.literal(true) }).strict();

@Injectable()
export class WhatsappTransactionalApprovalsService {
  constructor(private readonly prisma: PrismaService, private readonly commands: SecureCommandService) {}

  list() {
    return this.prisma.sofiaCommand.findMany({
      where: { commandType: 'WHATSAPP_SEND_TRANSACTIONAL', scope: { in: scopes },
        status: { in: ['APPROVAL_REQUIRED', 'APPROVED'] }, expiresAt: { gt: new Date() } },
      select: selection, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 50,
    });
  }

  history() {
    return this.prisma.sofiaCommand.findMany({
      where: { commandType: 'WHATSAPP_SEND_TRANSACTIONAL', scope: { in: scopes } },
      select: { ...selection, failureClass: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
    });
  }

  async approve(id: string, body: unknown, actorId: string) {
    const parsed = approvalBody.safeParse(body);
    if (!parsed.success || !z.uuid().safeParse(id).success) throw new BadRequestException('WHATSAPP_APPROVAL_INVALID');
    const command = await this.prisma.sofiaCommand.findUnique({ where: { id } });
    if (!command || command.commandType !== 'WHATSAPP_SEND_TRANSACTIONAL' || !scopes.includes(command.scope)) {
      throw new NotFoundException('WHATSAPP_APPROVAL_NOT_FOUND');
    }
    if (command.version !== parsed.data.expectedVersion || command.status !== 'APPROVAL_REQUIRED' || command.expiresAt <= new Date()) {
      throw new ConflictException('WHATSAPP_APPROVAL_STALE');
    }
    try {
      // SecureCommand re-reads the command and CASes its version; approval is never execution.
      await this.commands.approve({ commandId: id, expectedCommandVersion: parsed.data.expectedVersion,
        approver: { actorId, actorType: 'USER', roles: ['admin'] },
        binding: { payloadHash: command.payloadHash, expectedVersion: command.expectedVersion,
          targetType: command.targetType, targetId: command.targetId, source: command.source },
        expiresAt: new Date(Math.min(command.expiresAt.getTime(), Date.now() + 300_000)),
        reasonCode: 'WHATSAPP_TRANSACTIONAL_OWNER_REVIEW', policyReference: 'whatsapp.transactional.v1',
      });
    } catch (error) {
      if (error instanceof SecureCommandError) throw new ConflictException(error.code);
      throw error;
    }
    return this.prisma.sofiaCommand.findUniqueOrThrow({ where: { id }, select: selection });
  }
}

@Controller('settings/whatsapp/approvals')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WhatsappTransactionalApprovalsController {
  constructor(private readonly service: WhatsappTransactionalApprovalsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  list() { return this.service.list(); }

  @Get('history')
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  history() { return this.service.history(); }

  @Patch(':id/approve')
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  approve(@Param('id') id: string, @Body() body: unknown, @CurrentUser('sub') actorId: string) {
    return this.service.approve(id, body, actorId);
  }
}
