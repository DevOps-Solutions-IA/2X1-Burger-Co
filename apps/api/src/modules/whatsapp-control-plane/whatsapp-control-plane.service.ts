import { ConflictException, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { WhatsappChannelPolicyService } from './channel-policy/whatsapp-channel-policy.service';
import { WhatsappTransactionalAuthorizationService } from '../whatsapp-channel/transactional-authorization';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { parseUpdateWhatsappRequested, whatsappRequestedSchema, whatsappRevisionSchema } from './dto/update-whatsapp-requested.dto';
import {
  WHATSAPP_CAPABILITIES,
  WHATSAPP_CONTROL_PLANE_SETTING_KEY,
  type WhatsappControlPlaneDocument,
  type WhatsappControlPlaneResponse,
  type WhatsappEffectiveCapability,
} from './whatsapp-control-plane.types';

const documentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: whatsappRevisionSchema,
  requested: whatsappRequestedSchema,
});

@Injectable()
export class WhatsappControlPlaneService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService,
    @Optional() private readonly moduleRef?: ModuleRef) {}

  async getSettings(): Promise<WhatsappControlPlaneResponse> {
    try {
      const row = await this.prisma.setting.findUnique({
        where: { key: WHATSAPP_CONTROL_PLANE_SETTING_KEY }, select: { value: true },
      });
      return this.response(this.document(row));
    } catch {
      throw this.unavailable();
    }
  }

  async updateRequested(input: unknown, actorId: string): Promise<WhatsappControlPlaneResponse> {
    // Validate raw input before a transaction; never coerce strings to booleans.
    const dto = parseUpdateWhatsappRequested(input);
    try {
      const document = await this.prisma.$transaction(async (tx) => {
        const row = await tx.setting.findUnique({
          where: { key: WHATSAPP_CONTROL_PLANE_SETTING_KEY }, select: { value: true },
        });
        const before = this.document(row);
        if (before.revision !== dto.expectedRevision || before.revision === Number.MAX_SAFE_INTEGER) {
          throw new ConflictException('WhatsApp settings revision conflict.');
        }
        const after: WhatsappControlPlaneDocument = {
          schemaVersion: 1, revision: before.revision + 1, requested: dto.requested,
        };
        const value: Prisma.InputJsonObject = { ...after };
        if (row === null) {
          // A competing first writer is detected by Setting.key's unique constraint.
          try {
            await tx.setting.create({ data: { key: WHATSAPP_CONTROL_PLANE_SETTING_KEY, value, isPublic: false } });
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
              throw new ConflictException('WhatsApp settings revision conflict.');
            }
            throw error;
          }
        } else {
          const updated = await tx.setting.updateMany({
            where: { key: WHATSAPP_CONTROL_PLANE_SETTING_KEY, value: { path: ['revision'], equals: before.revision } },
            data: { value },
          });
          if (updated.count !== 1) throw new ConflictException('WhatsApp settings revision conflict.');
        }
        await this.audit.log({
          userId: actorId,
          action: 'WHATSAPP_REQUESTED_UPDATED',
          module: 'whatsapp-control-plane',
          entity: 'Setting',
          entityId: WHATSAPP_CONTROL_PLANE_SETTING_KEY,
          result: 'SUCCESS',
          before,
          after,
        }, tx);
        return after;
      });
      return this.response(document);
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      throw this.unavailable();
    }
  }

  private document(row: { value: unknown } | null): WhatsappControlPlaneDocument {
    if (row === null) {
      return { schemaVersion: 1, revision: 0, requested: {
        invoice: false, paymentReceipt: false, orderReady: false,
        deliveryDispatch: false, cashClose: false, sofia: false,
      } };
    }
    const result = documentSchema.safeParse(row.value);
    if (!result.success) throw this.unavailable();
    return result.data;
  }

  private async response(document: WhatsappControlPlaneDocument): Promise<WhatsappControlPlaneResponse> {
    const effective = {} as WhatsappControlPlaneResponse['effective'];
    for (const capability of WHATSAPP_CAPABILITIES) {
      let blockers: string[] = [];
      if (document.requested[capability]) {
        if (capability === 'sofia') blockers = ['SOFIA_ACTIVATION_REQUIRED', 'OWNER_AUTHORIZATION_EVIDENCE_REQUIRED'];
        else if (capability === 'cashClose') {
          if (!this.moduleRef) blockers = ['CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE'];
          else try {
            const { WhatsappCashCloseGroupService } = await import('../whatsapp-channel/transactional-send/whatsapp-cash-close-group.service');
            const ready = await this.moduleRef.get(WhatsappCashCloseGroupService, {strict:false}).readiness();
            if (!ready.ready) blockers = [ready.reason];
          } catch { blockers = ['CASH_CLOSE_VERIFIED_GROUP_AUTHORITY_UNAVAILABLE']; }
        }
        else if (!this.moduleRef) blockers = ['OWNER_AUTHORIZATION_EVIDENCE_REQUIRED'];
        else {
          try {
            const channel = await this.moduleRef.get(WhatsappChannelPolicyService,{strict:false}).runtimeGate();
            const evidence = await this.moduleRef.get(WhatsappTransactionalAuthorizationService,{strict:false}).inspect(capability);
            const account = await this.moduleRef.get(SofiaWhatsappQrGatewayService,{strict:false}).getVerifiedTransactionalAccountId();
            if (!channel.allowed) blockers.push(channel.reason);
            if (!evidence.allowed) blockers.push(...evidence.blockers);
            if (!account || (evidence.allowed && evidence.accountId !== account)) blockers.push('WHATSAPP_VERIFIED_BINDING_REQUIRED');
          } catch { blockers = ['WHATSAPP_ACTIVATION_STATE_UNAVAILABLE']; }
        }
      }
      const enabled = document.requested[capability] && blockers.length === 0;
      const entry: WhatsappEffectiveCapability = {
        enabled, state: enabled ? 'READY' : document.requested[capability] ? 'BLOCKED' : 'DISABLED', blockers,
      };
      effective[capability] = entry;
    }
    return { ...document, effective };
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException('WhatsApp control plane unavailable.');
  }
}
