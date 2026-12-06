import {
  BadRequestException, ConflictException, Injectable, ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { safeWhatsappGroupLabel } from './whatsapp-group-label';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

const KEY = 'WHATSAPP_CLOSING_GROUP_SELECTION_V1';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const groupToken = /^[0-9a-f]{64}$/;

type Stored = {
  schemaVersion: 1;
  revision: number;
  groupJid: string;
  groupHash: string;
  groupLabel: string;
  accountHash: string;
  selectedAt: string;
};
type Option = { id: string; label: string };

@Injectable()
export class WhatsappClosingGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly channel: SofiaWhatsappQrGatewayService,
  ) {}

  private parseStored(value: unknown): Stored | null {
    if (value === null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ServiceUnavailableException('GROUP_SELECTION_INVALID');
    const item = value as Record<string, unknown>;
    if (item.schemaVersion !== 1 || !Number.isSafeInteger(item.revision) || Number(item.revision) < 1
      || typeof item.groupJid !== 'string' || !/^[0-9]{5,40}(?:-[0-9]{1,20})?@g\.us$/.test(item.groupJid)
      || typeof item.groupHash !== 'string' || item.groupHash !== hash(item.groupJid)
      || typeof item.groupLabel !== 'string' || !item.groupLabel.trim() || item.groupLabel.length > 100
      || typeof item.accountHash !== 'string' || !groupToken.test(item.accountHash)
      || typeof item.selectedAt !== 'string' || !Number.isFinite(Date.parse(item.selectedAt))) {
      throw new ServiceUnavailableException('GROUP_SELECTION_INVALID');
    }
    return item as Stored;
  }

  private async stored(): Promise<Stored | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY }, select: { value: true } });
    return row ? this.parseStored(row.value) : null;
  }

  /** Capture a stable configured destination without provider I/O during financial commit. */
  async selectionForCashClose(tx: Prisma.TransactionClient): Promise<Readonly<{revision:number;groupHash:string;accountHash:string}> | null> {
    const row=await tx.setting.findUnique({where:{key:KEY},select:{value:true}});
    if (!row) return null;
    let stored: Stored | null;
    try { stored=this.parseStored(row.value); } catch { return null; }
    if (!stored || stored.revision>2147483647) return null;
    return Object.freeze({revision:stored.revision,groupHash:stored.groupHash,accountHash:stored.accountHash});
  }

  async currentSelectionForDispatch(): Promise<{ selection: Readonly<{ revision: number; groupHash: string; accountHash: string }> | null; reason: string }> {
    try {
      const stored = await this.stored();
      if (!stored) return { selection: null, reason: 'CASH_CLOSE_GROUP_SELECTION_REQUIRED' };
      const verified = await this.resolveVerifiedSelection(stored.revision, stored.groupHash);
      return verified ? { selection: { revision: verified.revision, groupHash: verified.groupHash, accountHash: verified.accountHash }, reason: 'READY' }
        : { selection: null, reason: 'CASH_CLOSE_GROUP_MEMBERSHIP_REQUIRED' };
    } catch { return { selection: null, reason: 'CASH_CLOSE_GROUP_MEMBERSHIP_REQUIRED' }; }
  }

  /** Internal selection evidence only: not a transport permit or member-consent grant.
   * A selection changed during the live membership lookup is rejected. A future
   * sender must additionally lock/revalidate its revision at the final I/O fence.
   */
  async resolveVerifiedSelection(expectedRevision: number, expectedGroupHash: string): Promise<Readonly<{
    revision: number; groupHash: string; accountHash: string; groupJid: string;
  }> | null> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || !groupToken.test(expectedGroupHash)) return null;
    try {
      const before = await this.stored();
      if (!before || before.revision !== expectedRevision || before.groupHash !== expectedGroupHash) return null;
      const live = await this.channel.listConnectedGroupsReadOnly();
      if (!live || live.accountHash !== before.accountHash || !live.groups.some(group => group.jid === before.groupJid)) return null;
      const after = await this.stored();
      if (!after || after.revision !== before.revision || after.groupHash !== before.groupHash
        || after.accountHash !== before.accountHash || after.groupJid !== before.groupJid
        || after.selectedAt !== before.selectedAt) return null;
      return Object.freeze({ revision: after.revision, groupHash: after.groupHash, accountHash: after.accountHash, groupJid: after.groupJid });
    } catch { return null; }
  }

  /** Internal final selection fence. Caller must retain this transaction through
   * provider I/O and separately assert a signed transport permit. No send here.
   */
  async assertSelectionForTransport(expected: Readonly<{ revision: number; groupHash: string; accountHash: string }>,
    tx: Prisma.TransactionClient): Promise<Readonly<{ groupJid: string; groupHash: string }>> {
    if (!Number.isSafeInteger(expected.revision) || expected.revision < 1
      || !groupToken.test(expected.groupHash) || !groupToken.test(expected.accountHash)) {
      throw new ServiceUnavailableException('GROUP_TRANSPORT_BINDING_INVALID');
    }
    const locked = await tx.$queryRaw<Array<{ key: string }>>`SELECT key FROM settings WHERE key = ${KEY} FOR SHARE NOWAIT`;
    if (locked.length !== 1) throw new ServiceUnavailableException('GROUP_TRANSPORT_SELECTION_REQUIRED');
    const row = await tx.setting.findUnique({ where: { key: KEY }, select: { value: true } });
    const stored = row ? this.parseStored(row.value) : null;
    if (!stored || stored.revision !== expected.revision || stored.groupHash !== expected.groupHash
      || stored.accountHash !== expected.accountHash) throw new ServiceUnavailableException('GROUP_TRANSPORT_SELECTION_STALE');
    const live = await this.channel.listConnectedGroupsReadOnly();
    if (!live || live.accountHash !== expected.accountHash || !live.groups.some(group => group.jid === stored.groupJid)) {
      throw new ServiceUnavailableException('GROUP_TRANSPORT_MEMBERSHIP_REQUIRED');
    }
    return Object.freeze({ groupJid: stored.groupJid, groupHash: stored.groupHash });
  }

  /**
   * Solo grupos del socket verificado y conectado. Devuelve identificadores opacos
   * (hash), nunca JID, números, participantes ni códigos de invitación.
   * Esta selección NO acredita autoridad para enviar cierres.
   */
  async list() {
    const [live, previous] = await Promise.all([this.channel.listConnectedGroupsReadOnly(), this.stored()]);
    const options: Option[] = live?.groups.map(group => ({ id: hash(group.jid), label: safeWhatsappGroupLabel(group.label) || 'Grupo de WhatsApp' })) ?? [];
    const matches = Boolean(previous && live && previous.accountHash === live.accountHash
      && live.groups.some(group => group.jid === previous.groupJid));
    return {
      schemaVersion: 1 as const,
      revision: previous?.revision ?? 0,
      connected: live !== null,
      groups: options,
      selectedGroupId: matches ? previous!.groupHash : null,
      selectedGroupLabel: previous ? (safeWhatsappGroupLabel(previous.groupLabel) || 'Grupo de WhatsApp') : null,
      needsReverification: Boolean(previous && !matches),
      sendingAuthorized: false as const,
    };
  }

  async select(body: unknown, actorId: string) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('INVALID_GROUP_SELECTION');
    const value = body as Record<string, unknown>;
    if (Object.keys(value).length !== 2 || typeof value.groupId !== 'string' || !groupToken.test(value.groupId)
      || !Number.isSafeInteger(value.expectedRevision) || Number(value.expectedRevision) < 0) {
      throw new BadRequestException('INVALID_GROUP_SELECTION');
    }
    const live = await this.channel.listConnectedGroupsReadOnly();
    if (!live) throw new ServiceUnavailableException('WHATSAPP_GROUP_MEMBERSHIP_UNAVAILABLE');
    const selected = live.groups.find(group => hash(group.jid) === value.groupId);
    if (!selected) throw new BadRequestException('GROUP_NOT_IN_CONNECTED_ACCOUNT');
    // CAS: ni el navegador ni el endpoint genérico Settings pueden inventar grupos.
    try {
      await this.prisma.$transaction(async tx => {
        const row = await tx.setting.findUnique({ where: { key: KEY }, select: { value: true } });
        const previous = row ? this.parseStored(row.value) : null;
        const revision = previous?.revision ?? 0;
        if (revision !== value.expectedRevision || revision >= Number.MAX_SAFE_INTEGER) {
          throw new ConflictException('GROUP_SELECTION_REVISION_CONFLICT');
        }
        const next: Stored = {
          schemaVersion: 1, revision: revision + 1, groupJid: selected.jid,
          groupHash: hash(selected.jid), groupLabel: safeWhatsappGroupLabel(selected.label) || 'Grupo de WhatsApp',
          accountHash: live.accountHash, selectedAt: new Date().toISOString(),
        };
        const record = next as unknown as Prisma.InputJsonObject;
        if (!row) {
          await tx.setting.create({ data: { key: KEY, value: record, isPublic: false, category: 'whatsapp' } });
        } else {
          const updated = await tx.setting.updateMany({
            where: { key: KEY, value: { path: ['revision'], equals: revision } },
            data: { value: record, isPublic: false, category: 'whatsapp' },
          });
          if (updated.count !== 1) throw new ConflictException('GROUP_SELECTION_REVISION_CONFLICT');
        }
        await this.audit.log({
          userId: actorId, action: 'WHATSAPP_CLOSING_GROUP_SELECTED',
          module: 'whatsapp-channel', entity: 'Setting', entityId: KEY,
          result: 'SUCCESS',
          before: { revision, groupHash: previous?.groupHash ?? null },
          after: { revision: next.revision, groupHash: next.groupHash, sendingAuthorized: false },
        }, tx);
      });
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('GROUP_SELECTION_REVISION_CONFLICT');
      }
      throw new ServiceUnavailableException('GROUP_SELECTION_NOT_SAVED');
    }
    return this.list();
  }
}
