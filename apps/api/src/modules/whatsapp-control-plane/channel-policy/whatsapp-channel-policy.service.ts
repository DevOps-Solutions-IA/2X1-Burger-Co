import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import {
  parseChannelPolicy,
  updateChannelPolicySchema,
  WHATSAPP_CHANNEL_POLICY_SETTING_KEY,
  type WhatsappChannelPolicyDocument,
  type WhatsappChannelRuntimeGate,
} from './whatsapp-channel-policy.types';

class ChannelPolicyRevisionConflict extends Error {}

@Injectable()
export class WhatsappChannelPolicyService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async getPolicy(): Promise<WhatsappChannelPolicyDocument> {
    try {
      const row = await this.prisma.setting.findUnique({
        where: { key: WHATSAPP_CHANNEL_POLICY_SETTING_KEY }, select: { value: true },
      });
      return this.document(row);
    } catch {
      throw this.unavailable();
    }
  }

  async updatePolicy(input: unknown, actorId: string): Promise<WhatsappChannelPolicyDocument> {
    const result = updateChannelPolicySchema.safeParse(input);
    if (!result.success) throw new BadRequestException('Invalid WhatsApp channel policy.');
    if (typeof actorId !== 'string' || !actorId.trim()) throw new UnauthorizedException();
    const dto = result.data;
    try {
      return await this.prisma.$transaction(async tx => {
        const row = await tx.setting.findUnique({
          where: { key: WHATSAPP_CHANNEL_POLICY_SETTING_KEY }, select: { value: true },
        });
        const before = this.document(row);
        if (before.revision !== dto.expectedRevision || before.revision === Number.MAX_SAFE_INTEGER) {
          throw new ChannelPolicyRevisionConflict();
        }
        const after: WhatsappChannelPolicyDocument = {
          schemaVersion: 1, revision: before.revision + 1, enabled: dto.enabled, paused: dto.paused,
        };
        const value: Prisma.InputJsonObject = { ...after };
        if (row === null) {
          try {
            await tx.setting.create({ data: { key: WHATSAPP_CHANNEL_POLICY_SETTING_KEY, value, isPublic: false } });
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
              throw new ChannelPolicyRevisionConflict();
            }
            throw error;
          }
        } else {
          const updated = await tx.setting.updateMany({
            where: { key: WHATSAPP_CHANNEL_POLICY_SETTING_KEY, value: { path: ['revision'], equals: before.revision } },
            data: { value, isPublic: false },
          });
          if (updated.count !== 1) throw new ChannelPolicyRevisionConflict();
        }
        await this.audit.log({
          userId: actorId,
          action: 'WHATSAPP_CHANNEL_POLICY_UPDATED',
          module: 'whatsapp-control-plane',
          entity: 'Setting',
          entityId: WHATSAPP_CHANNEL_POLICY_SETTING_KEY,
          result: 'SUCCESS',
          before,
          after,
        }, tx);
        return after;
      });
    } catch (error) {
      if (error instanceof ChannelPolicyRevisionConflict) {
        throw new ConflictException('WhatsApp channel policy revision conflict.');
      }
      throw this.unavailable();
    }
  }

  // Channel eligibility only: this never authorizes sends or changes activation flags.
  async runtimeGate(): Promise<WhatsappChannelRuntimeGate> {
    try {
      const policy = await this.getPolicy();
      if (!policy.enabled) return { allowed: false, reason: 'CHANNEL_DISABLED' };
      if (policy.paused) return { allowed: false, reason: 'CHANNEL_PAUSED' };
      return { allowed: true, reason: 'CHANNEL_ENABLED' };
    } catch {
      return { allowed: false, reason: 'CHANNEL_DISABLED' };
    }
  }

  private document(row: { value: unknown } | null): WhatsappChannelPolicyDocument {
    if (row === null) return { schemaVersion: 1, revision: 0, enabled: false, paused: true };
    const document = parseChannelPolicy(row.value);
    if (!document) throw this.unavailable();
    return document;
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException('WhatsApp channel policy unavailable.');
  }
}
