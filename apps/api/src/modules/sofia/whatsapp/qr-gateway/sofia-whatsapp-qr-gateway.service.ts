import type { AutomaticNoticeTransport } from '../../../whatsapp-channel/automatic-notices/automatic-notice-worker.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnApplicationBootstrap,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import type {
  BaileysEventMap,
  BinaryNode,
  WASocket,
  WAMessageContent,
} from '@whiskeysockets/baileys';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import type { AuthUser } from '../../../../common/types/auth-user.type';
import { PrismaService } from '../../../../prisma/prisma.service';
import { AuditService } from '../../../audit/audit.service';
import { WhatsappInboundConsumer } from '../../../whatsapp-channel/whatsapp-inbound-consumer';
import { safeWhatsappGroupLabel } from '../../../whatsapp-channel/whatsapp-group-label';
import { assertTransactionalPermit, peekTransactionalPermit, peekGroupTransactionalPermit, type TransactionalSendPermit } from '../../../whatsapp-channel/transactional-authorization';
import { assertTransactionalChannelRequested } from '../../../whatsapp-channel/transactional-send/transactional-send.gates';
import { sha256, transactionalPayloadHash, type ApprovedWhatsappSendInput, type ApprovedWhatsappSendResult } from '../../../whatsapp-channel/transactional-send/transactional-send.types';
import { deterministicNotificationHash } from '../../../notifications/domain';
import { parseChannelPolicy, WHATSAPP_CHANNEL_POLICY_SETTING_KEY } from '../../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.types';
import { redactSensitiveText } from '../../privacy/sofia-pii-redaction';
import { continueBaileysOfflineBatches } from './baileys-offline-batches';
import { SofiaWhatsappQrGatewayProvider } from './sofia-whatsapp-qr-gateway.provider';
import {
  QrSessionLease,
  QrSessionOwnershipCoordinator,
} from './qr-session-ownership.coordinator';
import {
  SofiaWhatsappQrConnectionStatus,
  SofiaWhatsappQrDiscoveryResult,
  SofiaWhatsappQrStatusResponse,
} from './sofia-whatsapp-qr-gateway.types';

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const QR_SESSION_SETTING_KEY = 'SOFIA_WHATSAPP_QR_SESSION_STATE';
const QR_SESSION_LEASE_MS = 30_000;
const QR_SESSION_HEARTBEAT_MS = 10_000;
/** Bootstrap-only: cuánto vive en memoria un resultado de `WHATSAPP_QR_DISCOVERY_MODE` sin leerse. */
const QR_DISCOVERY_RESULT_TTL_MS = 5 * 60_000;

type QrSessionState = {
  status?: SofiaWhatsappQrConnectionStatus;
  mode?: 'disabled' | 'receive_only' | 'supervised' | 'auto_safe';
  sessionName?: string;
  qrString?: string | null;
  qrImageDataUrl?: string | null;
  lastQrAt?: string | null;
  lastConnectedAt?: string | null;
  lastDisconnectedAt?: string | null;
  lastError?: string | null;
  phoneNumber?: string | null;
  deviceName?: string | null;
  reconnectAttempts?: number;
  autoResume?: boolean;
  updatedAt?: string;
};

type RealSocketState = {
  socket: WASocket | null;
  connectionStatus: SofiaWhatsappQrConnectionStatus;
  qrString: string | null;
  qrImageDataUrl: string | null;
  qrIssuedAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastConnectionUpdateAt: string | null;
  phoneNumber: string | null;
  verifiedBinding: VerifiedQrBinding | null;
  deviceName: string | null;
  bootstrapPromise: Promise<void> | null;
  loggedOutCode: number | null;
};

type VerifiedQrBinding = {
  providerAccountId: string;
  businessIdentity: string;
  sessionOwner: string;
};

type TransactionalAccountBinding = {
  provider: string;
  status: string;
  externalAccountHash: string;
  businessIdentityHash: string;
  sessionOwnerHash: string;
};

@Injectable()
export class SofiaWhatsappQrGatewayService implements OnModuleDestroy, OnApplicationBootstrap {
  private readonly logger = new Logger(SofiaWhatsappQrGatewayService.name);
  private readonly ownership: QrSessionOwnershipCoordinator;
  private activeLease: QrSessionLease | null = null;
  private leaseHeartbeat: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private reconnectTask: Promise<void> | null = null;
  private intentionalShutdown = false;
  private recoveryTimer: NodeJS.Timeout | null = null;
  private recoveryTask: Promise<void> | null = null;
  private recoveryStopped = false;
  private manualSessionOperation = false;
  private fencedEffects = 0;
  private pendingCredsSave: Promise<void> | null = null;
  private preverifiedHandshakeDropLogged = false;
  /** Solo `WHATSAPP_QR_DISCOVERY_MODE` — nunca persistido, se lee una vez y se borra. */
  private discoveryResult: SofiaWhatsappQrDiscoveryResult | null = null;

  /* Real Baileys socket state */
  private real: RealSocketState = {
    socket: null,
    connectionStatus: 'DISCONNECTED',
    qrString: null,
    qrImageDataUrl: null,
    qrIssuedAt: null,
    lastError: null,
    lastErrorCode: null,
    lastConnectionUpdateAt: null,
    phoneNumber: null,
    verifiedBinding: null,
    deviceName: null,
    bootstrapPromise: null,
    loggedOutCode: null,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly configService: ConfigService,
    private readonly inboundConsumer: WhatsappInboundConsumer,
    private readonly qrProvider: SofiaWhatsappQrGatewayProvider,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    this.ownership = new QrSessionOwnershipCoordinator(this.prisma, QR_SESSION_LEASE_MS);
  }

  onApplicationBootstrap(): void {
    if (!this.autoRecoveryEnabled()) return;
    this.queueSessionRecovery(1_000);
  }

  private autoRecoveryEnabled(): boolean {
    return this.configService.get<boolean>('WHATSAPP_QR_ENABLED') === true
      && this.configService.get<boolean>('WHATSAPP_QR_RECONNECT_ENABLED') === true
      && this.configService.get<boolean>('WHATSAPP_QR_AUTO_RESUME_ENABLED') === true
      && this.configService.get<boolean>('WHATSAPP_QR_DISCOVERY_MODE') !== true;
  }

  private queueSessionRecovery(delayMs = 60_000): void {
    if (this.recoveryStopped || !this.autoRecoveryEnabled() || this.recoveryTimer) return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (this.recoveryStopped) return;
      this.recoveryTask = this.recoverLinkedSession().catch(() => {
        this.logger.warn('QR automatic session recovery deferred.');
      }).finally(() => {
        this.recoveryTask = null;
        this.queueSessionRecovery();
      });
    }, delayMs);
    this.recoveryTimer.unref();
  }

  // Presence check only. Baileys remains the sole reader of its stored auth.
  private async hasSavedSession(): Promise<boolean> {
    try {
      const directory = await this.resolveSessionDirectory();
      const credentials = this.resolveChildPath(directory, 'creds.json');
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const info = await fs.lstat(credentials);
      return info.isFile() && !info.isSymbolicLink() && info.size > 0;
    } catch { return false; }
  }

  private recoveryIdle(): boolean {
    return !this.recoveryStopped && !this.intentionalShutdown && !this.manualSessionOperation
      && !this.real.socket && !this.real.bootstrapPromise && !this.activeLease && !this.reconnectTimer && !this.reconnectTask;
  }

  private async recoverLinkedSession(): Promise<void> {
    if (!this.autoRecoveryEnabled() || !this.recoveryIdle()) return;
    const state = await this.getSessionState();
    // Backward-compatible migration: only a previously connected session may
    // auto-resume when the explicit preference has never been persisted.
    if (state.autoResume !== true && !(state.autoResume === undefined && state.status === 'CONNECTED')) return;
    if (state.status === 'LOGGED_OUT' || state.sessionName !== this.safeSessionName()) return;
    if (!(await this.getQrRuntimeGate()).allowed || !(await this.hasSavedSession()) || !this.recoveryIdle()) return;
    try {
      this.activeLease = await this.ownership.acquire(this.safeSessionName());
      if (this.recoveryStopped || this.intentionalShutdown || this.manualSessionOperation) {
        await this.releaseSessionOwnership();
        return;
      }
      this.startLeaseHeartbeat();
      this.reconnectAttempts = 0;
      this.real.connectionStatus = 'RECONNECTING';
      await this.bootstrapRealSocket(this.safeSessionName());
      this.logger.log('QR automatic recovery initiated for previously linked session.');
    } catch {
      await this.teardownRealSocket(false);
      await this.releaseSessionOwnership();
      this.real.connectionStatus = 'RECONNECTING';
      this.real.lastErrorCode = 'AUTO_RESUME_RETRY';
      this.real.lastError = 'Reconexión automática pendiente; se reintentará.';
    }
  }

  async onModuleDestroy() {
    this.recoveryStopped = true;
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
    this.intentionalShutdown = true;
    this.cancelReconnect();
    await this.recoveryTask;
    await this.reconnectTask;
    this.stopLeaseHeartbeat();
    await this.teardownRealSocket(false);
    await this.releaseSessionOwnership();
  }

  /* ================================================================ */
  /*  PUBLIC API                                                       */
  /* ================================================================ */


  /**
   * Lista grupos del socket YA conectado. No abre una sesión, no acepta invitaciones
   * ni permite enviar al grupo. Los JID solo se entregan al servicio interno.
   */
  async listConnectedGroupsReadOnly(): Promise<{ accountHash: string; groups: { jid: string; label: string }[] } | null> {
    const socket = this.real.socket;
    const lease = this.activeLease;
    const verified = this.real.verifiedBinding;
    if (!socket || !lease || !verified || this.intentionalShutdown || this.real.connectionStatus !== 'CONNECTED') return null;
    try {
      const gate = await this.getQrRuntimeGate();
      if (!gate.allowed) return null;
      await this.ownership.assertCurrent(lease);
      if (this.intentionalShutdown || this.real.socket !== socket || this.real.verifiedBinding !== verified
        || this.real.connectionStatus !== 'CONNECTED' || this.activeLease?.fencingToken !== lease.fencingToken) return null;
      const current = this.connectedAccountBinding(socket, lease.fencingToken);
      if (!current.ok || !this.sameVerifiedTransactionalBinding(current.value, verified)) return null;
      // Fetch es solo lectura, con tiempo acotado. Nunca incluir participantes.
      let timer: ReturnType<typeof setTimeout> | undefined;
      let data: Awaited<ReturnType<typeof socket.groupFetchAllParticipating>>;
      try {
        data = await Promise.race([
          socket.groupFetchAllParticipating(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('GROUP_DISCOVERY_TIMEOUT')), 8000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      // A pause, policy change or provider identity change during the fetch invalidates the result.
      if (!(await this.getQrRuntimeGate()).allowed) return null;
      await this.ownership.assertCurrent(lease);
      if (this.intentionalShutdown || this.real.socket !== socket || this.real.verifiedBinding !== verified
        || this.real.connectionStatus !== 'CONNECTED' || this.activeLease?.fencingToken !== lease.fencingToken) return null;
      const after = this.connectedAccountBinding(socket, lease.fencingToken);
      if (!after.ok || !this.sameVerifiedTransactionalBinding(after.value, verified)) return null;
      const groups = Object.values(data ?? {})
        .filter(group => /^[0-9]{5,40}(?:-[0-9]{1,20})?@g\.us$/.test(group.id))
        .map(group => ({ jid: group.id, label: safeWhatsappGroupLabel(String(group.subject ?? '')) }))
        .filter(group => group.label.length > 0)
        .sort((a, b) => a.label.localeCompare(b.label, 'es'))
        .slice(0, 100);
      return { accountHash: sha256(verified.providerAccountId), groups };
    } catch {
      // Ante cualquier duda de sesión, no exponer ni aceptar grupos.
      return null;
    }
  }

  /** Internal readiness read only. Never establishes a socket or renews ownership. */
  async getVerifiedTransactionalAccountId(): Promise<string | null> {
    try {
      const socket = this.real.socket;
      const lease = this.activeLease;
      const verified = this.real.verifiedBinding;
      if (!socket || !lease || !verified || this.intentionalShutdown || this.real.connectionStatus !== 'CONNECTED') return null;
      const gate = await this.getQrRuntimeGate();
      if (!gate.allowed) return null;
      await this.ownership.assertCurrent(lease);
      const live = this.connectedAccountBinding(socket, lease.fencingToken);
      if (!live.ok || !this.sameVerifiedTransactionalBinding(live.value, verified)) return null;
      const account = await this.prisma.whatsappProviderAccount.findUnique({
        where: { provider_externalAccountHash: { provider: 'qr_gateway', externalAccountHash: sha256(verified.providerAccountId) } },
        select: { id: true, provider: true, status: true, externalAccountHash: true, businessIdentityHash: true, sessionOwnerHash: true },
      });
      // Re-read ownership after DB work, still without acquiring or renewing a lease.
      await this.ownership.assertCurrent(lease);
      if (this.intentionalShutdown || this.real.socket !== socket || this.real.verifiedBinding !== verified
        || this.activeLease?.fencingToken !== lease.fencingToken || this.real.connectionStatus !== 'CONNECTED'
        || !account || !this.matchesVerifiedTransactionalAccount(account, verified)) return null;
      return account.id;
    } catch {
      return null;
    }
  }

  private sameVerifiedTransactionalBinding(left: VerifiedQrBinding, right: VerifiedQrBinding): boolean {
    return left.providerAccountId === right.providerAccountId && left.businessIdentity === right.businessIdentity
      && left.sessionOwner === right.sessionOwner;
  }

  private matchesVerifiedTransactionalAccount(account: TransactionalAccountBinding, binding: VerifiedQrBinding): boolean {
    return account.provider === 'qr_gateway' && account.status === 'VERIFIED_RECEIVE_ONLY'
      && account.externalAccountHash === sha256(binding.providerAccountId)
      && account.businessIdentityHash === sha256(binding.businessIdentity)
      && account.sessionOwnerHash === sha256(binding.sessionOwner);
  }

  /**
   * Commercial notifications only. No public endpoint exposes this transport.
   * The worker's transaction must hold the canonical source, policy, recipient and attempt.
   * External reservation and the QR ownership fence both precede the only provider invocation.
   */
  async sendAutomaticNotice(input: Parameters<AutomaticNoticeTransport['dispatch']>[0],
    tx: Prisma.TransactionClient): ReturnType<AutomaticNoticeTransport['dispatch']> {
    const rejected = { status: 'REJECTED_BEFORE_IO' as const };
    const unknown = { status: 'UNKNOWN' as const };
    let invoked = false;
    try {
      input = Object.freeze({ ...input, grant: { ...input.grant, allowedServices: { ...input.grant.allowedServices }, allowedCustomerIds: [...input.grant.allowedCustomerIds], allowedRecipientHashes: [...input.grant.allowedRecipientHashes], cashGroupHashes: [...input.grant.cashGroupHashes] },
        target: input.target.kind === 'GROUP' ? { kind: 'GROUP' as const, selection: { ...input.target.selection } } : { ...input.target },
        expiresAt: new Date(input.expiresAt), document: input.document ? { ...input.document, bytes: Buffer.from(input.document.bytes) } : null });
      const { AutomaticNoticeAuthority } = await import('../../../whatsapp-channel/automatic-notices/automatic-notice-authority.service');
      const { AutomaticNoticeSourceService } = await import('../../../whatsapp-channel/automatic-notices/automatic-notice-source.service');
      const { AutomaticNoticeService, noticeKey } = await import('../../../whatsapp-channel/automatic-notices/automatic-notice.service');
      const { NOTICE_CONTRACT, AUTOMATIC_NOTICE_POLICY_KEY, noticeEvent, noticeFacts, parentNoticeEvent, resolveAutomaticAuthorization } = await import('../../../whatsapp-channel/automatic-notices/automatic-notice.contract');
      const { WhatsappClosingGroupService } = await import('../../../whatsapp-channel/whatsapp-closing-group.service');
      const authority = this.moduleRef?.get(AutomaticNoticeAuthority, { strict: false });
      const sources = this.moduleRef?.get(AutomaticNoticeSourceService, { strict: false });
      const notices = this.moduleRef?.get(AutomaticNoticeService, { strict: false });
      if (!authority?.isEnabled() || !sources || !notices) return rejected;
      // Copy mutable input bytes before awaiting any database or socket operation.
      const document = input.document ? { ...input.document, bytes: Buffer.from(input.document.bytes) } : null;
      const documentHash = document ? sha256(document.bytes) : null;
      if (document && (documentHash !== document.sha256 || document.bytes.length > 10 * 1024 * 1024
        || !document.bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
        || !/^[A-Za-z0-9._-]{1,120}\.pdf$/.test(document.fileName))) return rejected;
      if (!input.body.trim() || input.body.length > 2000) return rejected;
      const socket = this.real.socket, lease = this.activeLease, verified = this.real.verifiedBinding;
      if (!socket || !lease || !verified || this.real.connectionStatus !== 'CONNECTED' || this.intentionalShutdown) return rejected;
      const token = lease.fencingToken;
      const result = await this.runFencedOwnerEffect(socket, token, async () => {
        if (!(await this.getQrRuntimeGate()).allowed) return rejected;
        const locked = await tx.$queryRaw<Array<{ key: string }>>`SELECT key FROM whatsapp_automatic_notices WHERE key = ${input.key} FOR UPDATE NOWAIT`;
        const settings = await tx.$queryRaw<Array<{ key: string }>>`SELECT key FROM settings WHERE key IN (${AUTOMATIC_NOTICE_POLICY_KEY}, ${WHATSAPP_CHANNEL_POLICY_SETTING_KEY}) ORDER BY key FOR SHARE NOWAIT`;
        if (locked.length !== 1 || settings.length !== 2) return rejected;
        const row = await tx.whatsappAutomaticNotice.findUnique({ where: { key: input.key } });
        if (!row || row.status !== 'IN_FLIGHT' || row.attemptId !== input.attemptId
          || row.authorizationId !== input.grant.authorizationId || row.payloadHash !== input.payloadHash
          || row.documentHash !== documentHash || !row.leaseUntil || row.leaseUntil <= new Date()
          || row.expiresAt <= new Date() || input.expiresAt.getTime() !== row.leaseUntil.getTime()) return rejected;
        const event = noticeEvent.safeParse(row.event), facts = noticeFacts.safeParse(row.facts);
        if (!event.success || !facts.success || noticeKey(event.data, row.sourceId) !== row.key
          || deterministicNotificationHash(facts.data) !== row.factsHash
          || facts.data.accountHash !== input.accountHash || facts.data.accountVersion !== input.accountVersion) return rejected;
        const policy = await notices.policy(tx);
        if (!policy || policy.paused || !policy.enabled[parentNoticeEvent(event.data)] || !(await notices.channelEnabled(tx))
          || deterministicNotificationHash(policy) !== row.policyHash
          || (event.data !== parentNoticeEvent(event.data) && !policy.remindersEnabled)) return rejected;
        const prepared = await sources.read({ ...row, event: event.data }, policy, tx, true);
        if (deterministicNotificationHash(prepared.facts) !== row.factsHash || prepared.body !== input.body
          || deterministicNotificationHash(prepared.target) !== deterministicNotificationHash(input.target)
          || Boolean(prepared.render) !== Boolean(document)) return rejected;
        const payloadHash = deterministicNotificationHash({ contract: NOTICE_CONTRACT, key: row.key,
          factsHash: row.factsHash, policyHash: row.policyHash, authorizationId: row.authorizationId,
          bodyHash: sha256(prepared.body), documentHash });
        if (payloadHash !== input.payloadHash) return rejected;
        const account = await tx.whatsappProviderAccount.findUnique({ where: { id: policy.accountId } });
        const live = this.connectedAccountBinding(socket, token);
        if (!account || account.configurationVersion !== input.accountVersion || account.externalAccountHash !== input.accountHash
          || !live.ok || !this.sameVerifiedTransactionalBinding(live.value, verified)
          || !this.matchesVerifiedTransactionalAccount(account, verified)) return rejected;
        let jid: string;
        let groupHash: string | undefined;
        if (prepared.target.kind === 'GROUP') {
          if (event.data !== 'CASH_CLOSED' || !document) return rejected;
          const groups = this.moduleRef?.get(WhatsappClosingGroupService, { strict: false });
          if (!groups) return rejected;
          const selected = await groups.assertSelectionForTransport(prepared.target.selection, tx);
          groupHash = selected.groupHash;
          jid = selected.groupJid;
          if (groupHash !== prepared.target.selection.groupHash || sha256(jid) !== groupHash) return rejected;
        } else {
          if (event.data === 'CASH_CLOSED' || !/^\d{6,20}$/.test(prepared.target.phone)) return rejected;
          jid = prepared.target.phone + '@s.whatsapp.net';
        }
        const verify = () => {
          const deployment = authority.deployment();
          return deployment && resolveAutomaticAuthorization(deployment,
            { policy, accountHash: account.externalAccountHash, occurredAt: row.occurredAt, groupHash });
        };
        const grant = verify();
        if (!grant || deterministicNotificationHash(grant) !== deterministicNotificationHash(input.grant)
          || (!grant.allowVerifiedConsentMode && prepared.target.kind === 'CUSTOMER'
            && !grant.allowedRecipientHashes.includes(sha256(prepared.target.phone)))) return rejected;
        const reserved = authority.reserve({ key: row.key, accountHash: account.externalAccountHash, jid, payloadHash,
          authorizationId: grant.authorizationId, attemptId: input.attemptId, dailyLimit: policy.dailyLimit,
          perDestinationDailyLimit: policy.perDestinationDailyLimit, expiresAt: input.expiresAt });
        if (!reserved) return rejected;
        // Revalidate deployment revocation, live lease/socket and expiry synchronously after durable reservation.
        const finalGrant = verify();
        const finalLive = this.connectedAccountBinding(socket, token);
        if (!finalGrant || deterministicNotificationHash(finalGrant) !== deterministicNotificationHash(grant)
          || !finalLive.ok || !this.sameVerifiedTransactionalBinding(finalLive.value, verified)
          || this.real.socket !== socket || this.real.verifiedBinding !== verified || this.activeLease?.fencingToken !== token
          || this.real.connectionStatus !== 'CONNECTED' || this.intentionalShutdown || input.expiresAt <= new Date()) return rejected;
        let timeout: NodeJS.Timeout | undefined;
        try {
          invoked = true;
          const sent = await Promise.race([
            socket.sendMessage(jid, document
              ? { document: document.bytes, mimetype: 'application/pdf', fileName: document.fileName, caption: prepared.body }
              : { text: prepared.body }, { messageId: reserved.messageId }),
            new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('FC05_SEND_TIMEOUT')), 15_000); }),
          ]);
          if (sent?.key?.id !== reserved.messageId || sent.key.fromMe !== true || sent.key.remoteJid !== jid) return unknown;
          const acceptedAt = new Date();
          const acceptanceHash = authority.acceptance(reserved.record, acceptedAt);
          return { status: 'ACCEPTED' as const, providerMessageHash: reserved.record.providerMessageHash, acceptanceHash, acceptedAt };
        } catch { return unknown; }
        finally { if (timeout) clearTimeout(timeout); }
      });
      return result ?? rejected;
    } catch { return invoked ? unknown : rejected; }
  }

  /** Dedicated externally approved transport. Legacy provider/test-send remain blocked. */
  async sendApproved(input: ApprovedWhatsappSendInput, permit: TransactionalSendPermit): Promise<ApprovedWhatsappSendResult> {
    input = Object.freeze({ ...input });
    if (!/^\+?\d{6,20}$/.test(input.to) || !input.body.trim() || input.body.length > 2_000) {
      throw new ForbiddenException('WHATSAPP_APPROVED_INPUT_INVALID');
    }
    // Own the bytes before awaits: a caller cannot mutate the document during gate checks.
    const document = input.document ? { ...input.document, bytes: Buffer.from(input.document.bytes) } : null;
    const binding = { commandId: input.commandId, outboundMessageId: input.outboundMessageId,
      recipientIdentityHash: sha256(input.to), bodyHash: sha256(input.body), documentHash: document ? sha256(document.bytes) : null };
    const context = peekTransactionalPermit(permit, binding);
    if (document && (!document.bytes.length || document.bytes.length > 10 * 1024 * 1024
      || document.bytes.subarray(0, 5).toString('ascii') !== '%PDF-'
      || sha256(document.bytes) !== document.sha256 || !/^[A-Za-z0-9._-]{1,120}\.pdf$/.test(document.fileName))) {
      throw new ForbiddenException('WHATSAPP_APPROVED_DOCUMENT_INVALID');
    }
    const socket = this.real.socket;
    const fencingToken = this.activeLease?.fencingToken;
    if (!socket || fencingToken === undefined || this.real.connectionStatus !== 'CONNECTED' || this.intentionalShutdown) {
      throw new ForbiddenException('WHATSAPP_APPROVED_SOCKET_UNAVAILABLE');
    }
    let invoked = false;
    const unknown = (): ApprovedWhatsappSendResult => ({ code: 'WHATSAPP_UNKNOWN_RESULT', providerMessageId: null,
      acceptedAt: null, retryable: false, unknownResult: true });
    try {
      const result = await this.runFencedOwnerEffect(socket, fencingToken, async (): Promise<ApprovedWhatsappSendResult> =>
        this.prisma.$transaction(async tx => {
        const gate = await this.getQrRuntimeGate();
        if (!gate.allowed) throw new ForbiddenException('WHATSAPP_APPROVED_CHANNEL_BLOCKED');
        // Same order as canonical revokeApproval: approval first, then command.
        const lockedApprovals = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT a.id FROM sofia_command_approvals a
          JOIN sofia_command_attempts t ON t.approval_id = a.id
          WHERE t.command_id = ${input.commandId}
          ORDER BY t.attempt_number DESC LIMIT 1 FOR UPDATE OF a`;
        await tx.$queryRaw`SELECT id FROM sofia_commands WHERE id = ${input.commandId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM whatsapp_outbound_messages WHERE id = ${input.outboundMessageId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM notification_intents WHERE secure_command_id = ${input.commandId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM whatsapp_provider_accounts WHERE id = ${context.accountId} FOR SHARE NOWAIT`;
        const outbound = await tx.whatsappOutboundMessage.findUnique({ where: { id: input.outboundMessageId },
          include: { account: true, conversation: true, notificationIntent: true, secureCommand: { include: {
            attempts: { orderBy: { attemptNumber: 'desc' }, take: 1, include: { approval: true } },
          } } } });
        const account = outbound?.account;
        const verified = this.real.verifiedBinding;
        const live = this.connectedAccountBinding(socket, fencingToken);
        const command = outbound?.secureCommand;
        const attempt = command?.attempts[0];
        const approval = attempt?.approval;
        const intent = outbound?.notificationIntent;
        const now = new Date();
        if (!outbound || outbound.secureCommandId !== input.commandId || outbound.accountId !== context.accountId
          || outbound.body !== input.body || outbound.recipientIdentityHash !== binding.recipientIdentityHash
          || outbound.conversation.phone !== input.to || outbound.mediaUrl || outbound.purpose !== 'SERVICE'
          || outbound.provider !== 'qr_gateway' || outbound.unknownResult || outbound.sentAt || outbound.providerMessageId
          || !['APPROVAL_PENDING', 'QUEUED'].includes(outbound.status)
          || !account || !verified || !live.ok || !this.sameVerifiedTransactionalBinding(live.value, verified)
          || !this.matchesVerifiedTransactionalAccount(account, verified)
          || !command || command.commandType !== 'WHATSAPP_SEND_TRANSACTIONAL' || command.status !== 'EXECUTING'
          || command.version !== context.executionVersion || command.claimOwnerHash !== context.claimOwnerHash
          || command.targetId !== outbound.id || command.payloadHash !== context.payloadHash
          || command.expectedVersion !== String(outbound.conversation.handoffVersion)
          || command.expiresAt <= now || !command.leaseExpiresAt || command.leaseExpiresAt <= now
          || !attempt || attempt.outcome !== 'CLAIMED' || attempt.finishedAt || attempt.leaseExpiresAt <= now
          || attempt.claimOwnerHash !== command.claimOwnerHash
          || !approval || lockedApprovals.length !== 1 || approval.id !== lockedApprovals[0]?.id
          || approval.status !== 'APPROVED' || approval.revokedAt || approval.expiresAt <= now
          || approval.payloadHash !== command.payloadHash || approval.expectedVersion !== command.expectedVersion
          || approval.targetId !== command.targetId || approval.targetType !== command.targetType || approval.source !== command.source) {
          throw new ForbiddenException('WHATSAPP_APPROVED_BINDING_INVALID');
        }
        const facts = intent?.factEnvelope;
        if (!intent || intent.status !== 'COMMAND_PENDING' || intent.secureCommandId !== command.id
          || intent.outboundMessageId !== outbound.id || intent.conversationId !== outbound.conversationId
          || intent.channel !== 'WHATSAPP' || intent.purpose !== 'SERVICE'
          || (intent.expiresAt && intent.expiresAt <= now)
          || !facts || typeof facts !== 'object' || Array.isArray(facts)
          || deterministicNotificationHash(facts) !== intent.factHash || facts.usage !== context.usage
          || transactionalPayloadHash({ outboundMessageId: outbound.id, conversationId: outbound.conversationId,
            recipientIdentityHash: binding.recipientIdentityHash, purpose: outbound.purpose,
            bodyHash: binding.bodyHash, accountId: context.accountId, notificationIntentId: intent.id,
            notificationFactHash: intent.factHash, usage: context.usage }) !== context.payloadHash) {
          throw new ForbiddenException('WHATSAPP_APPROVED_INTENT_INVALID');
        }
        const { WhatsappTransactionalDocumentService } = await import('../../../whatsapp-channel/transactional-documents/whatsapp-transactional-document.service');
        const documents = this.moduleRef?.get(WhatsappTransactionalDocumentService, { strict: false });
        if (!documents || typeof documents.assertCurrentForIntent !== 'function') {
          throw new ForbiddenException('WHATSAPP_CANONICAL_SOURCE_AUTHORITY_UNAVAILABLE');
        }
        // Canonical source locks remain held by this transaction through the socket outcome.
        await documents.assertCurrentForIntent(intent, tx);
        const { WhatsappTransactionalPolicyService } = await import('../../../whatsapp-channel/transactional-policy/whatsapp-transactional-policy.service');
        const policy = this.moduleRef?.get(WhatsappTransactionalPolicyService, { strict: false });
        if (!policy || typeof policy.assertExecutionState !== 'function') {
          throw new ForbiddenException('WHATSAPP_EXECUTION_STATE_AUTHORITY_UNAVAILABLE');
        }
        await policy.assertExecutionState({ conversationId: outbound.conversationId,
          customerId: outbound.conversation.customerId, usage: context.usage,
          consentVersion: intent.consentVersion, handoffVersion: outbound.conversation.handoffVersion }, tx);
        await assertTransactionalChannelRequested(tx, context.usage);
        await assertTransactionalPermit(permit, binding);
        // No awaits between the final owner/socket check and the provider invocation.
        if (this.intentionalShutdown || this.real.socket !== socket || this.activeLease?.fencingToken !== fencingToken
          || this.real.connectionStatus !== 'CONNECTED' || this.real.verifiedBinding !== verified
          || command.leaseExpiresAt <= new Date() || command.expiresAt <= new Date() || approval.expiresAt <= new Date()
          || attempt.leaseExpiresAt <= new Date() || (intent.expiresAt && intent.expiresAt <= new Date())) {
          throw new ForbiddenException('WHATSAPP_APPROVED_FENCE_LOST');
        }
        let timeout: NodeJS.Timeout | undefined;
        try {
          invoked = true;
          const sent = await Promise.race([
            socket.sendMessage(`${input.to.replace(/^\+/, '')}@s.whatsapp.net`, document
              ? { document: document.bytes, mimetype: 'application/pdf', fileName: document.fileName, caption: input.body }
              : { text: input.body }),
            new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('WHATSAPP_SEND_TIMEOUT')), 15_000); }),
          ]);
          const providerMessageId = sent?.key?.id;
          if (!providerMessageId || !/^[A-Za-z0-9_-]{1,256}$/.test(providerMessageId)) return unknown();
          return { code: 'WHATSAPP_SENT', providerMessageId, acceptedAt: new Date(), retryable: false, unknownResult: false };
        } catch {
          return unknown();
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: 30_000 }));
      if (!result) throw new ForbiddenException('WHATSAPP_APPROVED_FENCE_LOST');
      return result;
    } catch (error) {
      // Includes failure to commit the ownership fence after the socket may have accepted.
      if (invoked) return unknown();
      throw error;
    }
  }

  /** Group-only transport: destination is read from locked, verified selection, never caller-supplied JID. */
  async sendApprovedCashClose(input: Readonly<{commandId:string;intentId:string;groupHash:string;document:NonNullable<ApprovedWhatsappSendInput['document']>}>,
    permit: TransactionalSendPermit): Promise<ApprovedWhatsappSendResult> {
    const { commandId, intentId, groupHash }=input;
    const document={...input.document,bytes:Buffer.from(input.document.bytes)};
    const { CASH_CLOSE_GROUP_BODY, WhatsappCashCloseSourceService }=await import('../../../whatsapp-channel/transactional-documents/whatsapp-cash-close-source.service');
    const { CASH_CLOSE_GROUP_SCOPE,CASH_CLOSE_GROUP_TARGET,cashCloseGroupFacts,cashCloseGroupCommandPayload }=await import('../../../whatsapp-channel/transactional-send/whatsapp-cash-close-group.contract');
    const { WhatsappClosingGroupService }=await import('../../../whatsapp-channel/whatsapp-closing-group.service');
    const { CommandRedactionService }=await import('../../../secure-command/command-redaction.service');
    const body=CASH_CLOSE_GROUP_BODY;
    const binding={commandId,outboundMessageId:intentId,recipientIdentityHash:groupHash,bodyHash:sha256(body),documentHash:sha256(document.bytes)};
    const context=peekGroupTransactionalPermit(permit,binding);
    if (!document.bytes.length || document.bytes.length>10*1024*1024 || document.bytes.subarray(0,5).toString('ascii')!=='%PDF-'
      || document.sha256!==binding.documentHash || !/^[A-Za-z0-9._-]{1,120}\.pdf$/.test(document.fileName)) throw new ForbiddenException('CASH_CLOSE_GROUP_DOCUMENT_INVALID');
    const socket=this.real.socket, fencingToken=this.activeLease?.fencingToken;
    if(!socket || fencingToken===undefined || this.real.connectionStatus!=='CONNECTED' || this.intentionalShutdown) throw new ForbiddenException('WHATSAPP_APPROVED_SOCKET_UNAVAILABLE');
    const unknown=():ApprovedWhatsappSendResult=>({code:'WHATSAPP_UNKNOWN_RESULT',providerMessageId:null,acceptedAt:null,retryable:false,unknownResult:true});
    let invoked=false;
    try {
      const result=await this.runFencedOwnerEffect(socket,fencingToken,()=>this.prisma.$transaction(async tx=>{
        if(!(await this.getQrRuntimeGate()).allowed) throw new ForbiddenException('WHATSAPP_APPROVED_CHANNEL_BLOCKED');
        const approvals=await tx.$queryRaw<Array<{id:string}>>`SELECT a.id FROM sofia_command_approvals a JOIN sofia_command_attempts t ON t.approval_id=a.id
          WHERE t.command_id=${commandId} ORDER BY t.attempt_number DESC LIMIT 1 FOR UPDATE OF a`;
        await tx.$queryRaw`SELECT id FROM sofia_commands WHERE id=${commandId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM notification_intents WHERE id=${intentId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM whatsapp_provider_accounts WHERE id=${context.accountId} FOR SHARE NOWAIT`;
        const settings=await tx.$queryRaw<Array<{key:string}>>`SELECT key FROM settings WHERE key IN ('whatsapp.channel.v1','whatsapp.control-plane.v1') ORDER BY key FOR SHARE NOWAIT`;
        if(settings.length!==2) throw new ForbiddenException('CASH_CLOSE_GROUP_CHANNEL_REQUIRED');
        const intent=await tx.notificationIntent.findUnique({where:{id:intentId}});
        const command=await tx.sofiaCommand.findUnique({where:{id:commandId},include:{attempts:{orderBy:{attemptNumber:'desc'},take:1,include:{approval:true}}}});
        const attempt=command?.attempts[0], approval=attempt?.approval;
        const account=await tx.whatsappProviderAccount.findUnique({where:{id:context.accountId}});
        const verified=this.real.verifiedBinding, live=this.connectedAccountBinding(socket,fencingToken), now=new Date();
        if(!intent || intent.status!=='COMMAND_PENDING'||intent.secureCommandId!==commandId||!intent.expiresAt||intent.expiresAt<=now
          ||!command||command.commandType!=='WHATSAPP_SEND_TRANSACTIONAL'||command.scope!==CASH_CLOSE_GROUP_SCOPE||command.targetType!==CASH_CLOSE_GROUP_TARGET
          ||command.targetId!==intent.id||command.source!=='notification_outbox'||command.actorId!=='notification-outbox'||command.actorType!=='SYSTEM'
          ||command.status!=='EXECUTING'||command.version!==context.executionVersion||command.claimOwnerHash!==context.claimOwnerHash
          ||command.payloadHash!==context.payloadHash||command.expiresAt<=now||!command.leaseExpiresAt||command.leaseExpiresAt<=now
          ||!attempt||attempt.outcome!=='CLAIMED'||attempt.finishedAt||attempt.leaseExpiresAt<=now||attempt.claimOwnerHash!==command.claimOwnerHash
          ||!approval||approvals.length!==1||approval.id!==approvals[0]?.id||approval.status!=='APPROVED'||approval.revokedAt||approval.expiresAt<=now
          ||approval.grantedAt>now||approval.approverActorId===command.actorId||approval.payloadHash!==command.payloadHash
          ||approval.expectedVersion!==command.expectedVersion||approval.targetId!==command.targetId||approval.targetType!==command.targetType||approval.source!==command.source
          ||!account||!verified||!live.ok||!this.sameVerifiedTransactionalBinding(live.value,verified)||!this.matchesVerifiedTransactionalAccount(account,verified)) {
          throw new ForbiddenException('CASH_CLOSE_GROUP_COMMAND_FENCE_INVALID');
        }
        const facts=cashCloseGroupFacts(intent);
        if(facts.accountId!==context.accountId||facts.selection.groupHash!==groupHash||facts.selection.accountHash!==account.externalAccountHash
          ||command.expectedVersion!==String(facts.selection.revision)||new CommandRedactionService().payloadHash(cashCloseGroupCommandPayload(intent))!==context.payloadHash
          ||document.fileName!==`cierre-${facts.source.cashSessionId}.pdf`) throw new ForbiddenException('CASH_CLOSE_GROUP_FACTS_INVALID');
        const source=this.moduleRef?.get(WhatsappCashCloseSourceService,{strict:false});
        const groups=this.moduleRef?.get(WhatsappClosingGroupService,{strict:false});
        if(!source||!groups) throw new ForbiddenException('CASH_CLOSE_GROUP_AUTHORITY_UNAVAILABLE');
        await source.assertCurrent(facts.source,tx);
        const destination=await groups.assertSelectionForTransport(facts.selection,tx);
        if(destination.groupHash!==groupHash||sha256(destination.groupJid)!==groupHash||!/^[0-9]{5,40}(?:-[0-9]{1,20})?@g\.us$/.test(destination.groupJid)) throw new ForbiddenException('CASH_CLOSE_GROUP_DESTINATION_INVALID');
        await assertTransactionalChannelRequested(tx,'cashClose');
        await assertTransactionalPermit(permit,binding);
        if(this.intentionalShutdown||this.real.socket!==socket||this.activeLease?.fencingToken!==fencingToken||this.real.connectionStatus!=='CONNECTED'||this.real.verifiedBinding!==verified
          ||command.leaseExpiresAt<=new Date()||command.expiresAt<=new Date()||approval.expiresAt<=new Date()||attempt.leaseExpiresAt<=new Date()||intent.expiresAt<=new Date()) throw new ForbiddenException('CASH_CLOSE_GROUP_FENCE_LOST');
        let timeout:NodeJS.Timeout|undefined;
        let outcome=unknown();
        try {
          invoked=true;
          const sent=await Promise.race([socket.sendMessage(destination.groupJid,{document:document.bytes,mimetype:'application/pdf',fileName:document.fileName,caption:body}),
            new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(Error('WHATSAPP_SEND_TIMEOUT')),15_000);})]);
          const providerMessageId=sent?.key?.id;
          if(providerMessageId&&/^[A-Za-z0-9_-]{1,256}$/.test(providerMessageId)) outcome={code:'WHATSAPP_SENT',providerMessageId,acceptedAt:new Date(),retryable:false,unknownResult:false};
        } catch { /* Never retry a provider invocation with an uncertain result. */ }
        finally {if(timeout)clearTimeout(timeout);}
        const updated=await tx.notificationIntent.updateMany({where:{id:intent.id,status:'COMMAND_PENDING',version:intent.version,secureCommandId:command.id},
          data:{status:outcome.unknownResult?'UNKNOWN_RESULT':'DISPATCHED',lastErrorCode:outcome.unknownResult?outcome.code:null,completedAt:outcome.unknownResult?new Date():null,version:{increment:1}}});
        if(updated.count!==1) throw Error('CASH_CLOSE_GROUP_RESULT_CONFLICT');
        await this.auditService.log({action:'WHATSAPP_CASH_CLOSE_GROUP_TRANSPORT',module:'whatsapp-channel',entity:'notification_intent',entityId:intent.id,
          actorType:'SYSTEM',result:outcome.unknownResult?'FAILED':'SUCCESS',reasonCode:outcome.code,
          metadata:{commandId,providerMessageId:outcome.providerMessageId,documentHash:document.sha256,groupHash,retryable:false}},tx);
        return outcome;
      },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted,maxWait:5000,timeout:45000}));
      if(!result)throw new ForbiddenException('CASH_CLOSE_GROUP_FENCE_LOST');
      return result;
    }catch(error){if(invoked)return unknown();throw error;}
  }

  async getStatus(): Promise<SofiaWhatsappQrStatusResponse> {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    /* If we have a real socket, return real state */
    const discoveryMode = this.configService.get<boolean>('WHATSAPP_QR_DISCOVERY_MODE') === true;
    const [state, inboundToday, outboundToday, pendingOutbound, sessionStorage, runtimeGate] = await Promise.all([
      this.getSessionState(),
      this.prisma.whatsappInboundEvent.count({
        where: { provider: 'qr_gateway', receivedAt: { gte: todayStart } },
      }),
      this.prisma.whatsappOutboundMessage.count({
        where: { provider: 'qr_gateway', sentAt: { gte: todayStart } },
      }),
      this.prisma.whatsappOutboundMessage.count({
        where: {
          provider: 'qr_gateway',
          status: { in: ['QUEUED', 'RETRYING', 'APPROVAL_PENDING', 'SUGGESTED'] },
        },
      }),
      this.ensureSessionStorageReady(false),
      // Discovery may capture identity, but never bypasses the global channel policy.
      this.getQrRuntimeGate({ skipGovernanceApproval: discoveryMode }),
    ]);

    /* Merge real socket state with persisted state */
    const realConnected = this.real.connectionStatus === 'CONNECTED';
    const realQrAvailable =
      this.real.connectionStatus === 'QR_READY' && Boolean(this.real.qrImageDataUrl);

    /*
     * F8B hardening: public QR/CONNECTED state must only come from the live
     * Baileys socket. Persisted state is audit metadata, not connection proof.
     */
    const enabled = runtimeGate.allowed;
    const status: SofiaWhatsappQrConnectionStatus = !enabled
      ? 'DISABLED'
      : this.real.socket
        ? this.real.connectionStatus
        : this.real.connectionStatus === 'FAILED'
          ? 'FAILED'
          : this.real.connectionStatus === 'RECONNECTING' || this.real.connectionStatus === 'LOGGED_OUT'
            ? this.real.connectionStatus
            : this.safePersistedStatus(state.status);

    const qrAvailable = runtimeGate.allowed && realQrAvailable;

    const connected = runtimeGate.allowed && realConnected;
    const adapterReal = Boolean(this.real.socket);
    const ok = runtimeGate.allowed && adapterReal && (qrAvailable || connected);
    const reason = runtimeGate.allowed
      ? this.statusReason({ status, adapterReal, qrAvailable, connected })
      : runtimeGate.reason;
    const operatorMessage = runtimeGate.allowed
      ? this.operatorMessage({ status, adapterReal, qrAvailable, connected })
      : runtimeGate.reason === 'QR_GATEWAY_DISABLED'
        ? 'WhatsApp QR está deshabilitado por configuración.'
        : runtimeGate.reason === 'CHANNEL_PAUSED'
          ? 'El canal está pausado desde Configuración.'
          : runtimeGate.reason === 'CHANNEL_DISABLED'
            ? 'Habilita el canal desde Configuración para iniciar la vinculación.'
            : 'La configuración del canal requiere revisión antes de conectar.';

    return {
      provider: 'qr_gateway',
      mode: this.resolveMode(state),
      status,
      ok,
      connected,
      adapterReal,
      phoneNumber: this.real.phoneNumber
        ? this.maskPhone(this.real.phoneNumber)
        : state.phoneNumber
          ? this.maskPhone(state.phoneNumber)
          : null,
      deviceName: this.real.deviceName ?? state.deviceName ?? null,
      qrAvailable,
      qrImageDataUrl: qrAvailable ? this.real.qrImageDataUrl : null,
      qrString: null,
      qrIssuedAt: this.real.qrIssuedAt ?? state.lastQrAt ?? null,
      qrExpiresAt: realQrAvailable
        ? new Date(Date.now() + 60_000).toISOString()
        : null,
      lastQrAt: state.lastQrAt ?? null,
      lastConnectedAt: state.lastConnectedAt ?? null,
      lastDisconnectedAt: state.lastDisconnectedAt ?? null,
      lastError: this.sanitizeErrorMessage(this.real.lastError ?? state.lastError ?? null),
      lastErrorCode: this.real.lastErrorCode ?? (status === 'FAILED' ? 'REAL_ADAPTER_BOOTSTRAP_FAILED' : null),
      lastErrorMessage: this.sanitizeErrorMessage(this.real.lastError ?? state.lastError ?? null),
      lastConnectionUpdateAt: this.real.lastConnectionUpdateAt ?? null,
      sessionName: this.sessionName(state),
      sessionPathSanitized: this.sessionPathSanitized(),
      storageWritable: sessionStorage.ok,
      sessionStorageReady: sessionStorage.ok,
      inboundToday,
      outboundToday,
      pendingOutbound,
      realSendingEnabled: false,
      autoReplyEnabled: false,
      deepSeekEnabled: false,
      productionBlocked: true,
      blockers: this.blockers(),
      warnings: [
        this.real.socket
          ? 'Canal de recepción activo; los envíos tienen autorización independiente.'
          : 'Conecta una cuenta de WhatsApp para iniciar la recepción.',
        'El envío real permanece bloqueado.',
        'Escanea el QR con WhatsApp Business para conectar.',
      ],
      reason,
      operatorMessage,
      updatedAt: state.updatedAt ?? now.toISOString(),
    };
  }

  async connect(actor: AuthUser) {
    this.assertSessionMutationAccess(actor);
    if (this.manualSessionOperation) throw new BadRequestException('QR_SESSION_OPERATION_IN_PROGRESS');
    this.manualSessionOperation = true;
    this.cancelReconnect();
    try {
      await this.recoveryTask;
      await this.reconnectTask;
      return await this.connectManual(actor);
    } finally { this.manualSessionOperation = false; }
  }

  private async connectManual(actor: AuthUser) {
    const actorId = actor.sub;
    this.intentionalShutdown = false;
    const discoveryMode = this.configService.get<boolean>('WHATSAPP_QR_DISCOVERY_MODE') === true;
    const runtimeGate = await this.getQrRuntimeGate({ skipGovernanceApproval: discoveryMode });
    if (!runtimeGate.allowed) {
      await this.audit('SOFIA_QR_CONNECT_BLOCKED', actorId, {
        reason: runtimeGate.reason,
        valuesSanitized: true,
      });
      throw new BadRequestException({
        status: 'BLOCKED',
        reason: runtimeGate.reason,
        message: 'WhatsApp QR permanece bloqueado por gobernanza operativa.',
      });
    }

    if (this.real.socket && ['CONNECTED', 'CONNECTING', 'WAITING_QR', 'QR_READY'].includes(this.real.connectionStatus)) return this.getStatus();
    const now = new Date();
    const priorState = await this.getSessionState();
    const sessionName = this.sessionName(priorState);
    const wasLinked = priorState.autoResume ?? (priorState.status === 'CONNECTED');
    const sessionStorage = await this.ensureSessionStorageReady(true);

    if (!sessionStorage.ok) {
      const message = sessionStorage.error ?? 'QR session storage is not writable.';
      this.real.connectionStatus = 'FAILED';
      this.real.lastError = message;
      this.real.lastErrorCode = 'QR_SESSION_STORAGE_NOT_WRITABLE';
      await this.saveSessionState(
        {
          status: 'FAILED',
          autoResume: !discoveryMode && wasLinked,
          mode: 'receive_only',
          sessionName,
          lastError: message,
          updatedAt: new Date().toISOString(),
        },
        actorId,
        'SOFIA_QR_CONNECT_STORAGE_NOT_WRITABLE',
      );
      return this.getStatus();
    }

    /* Bootstrap the REAL Baileys socket */
    try {
      this.activeLease = await this.ownership.acquire(sessionName);
      this.startLeaseHeartbeat();
      await this.bootstrapRealSocket(sessionName);
      await this.waitForRealQrOrConnection(15_000);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al iniciar adapter real';
      this.real.connectionStatus = 'FAILED';
      this.real.lastError = message;
      this.real.lastErrorCode = 'REAL_ADAPTER_BOOTSTRAP_FAILED';
      this.logger.error(`Real QR bootstrap failed: ${message}`);
      await this.teardownRealSocket(false);
      await this.releaseSessionOwnership();
      await this.saveSessionState(
        {
          status: 'FAILED',
          autoResume: !discoveryMode && wasLinked,
          mode: 'receive_only',
          sessionName,
          lastError: message,
          updatedAt: new Date().toISOString(),
        },
        actorId,
        'SOFIA_QR_CONNECT_REAL_FAILED',
      );
      return this.getStatus();
    }

    /* Save the real QR reference in persisted state */
    await this.saveSessionState(
      {
        status: this.real.connectionStatus,
        autoResume: !discoveryMode && (wasLinked || this.real.connectionStatus === 'CONNECTED'),
        mode: 'receive_only',
        sessionName,
        qrString: null,
        qrImageDataUrl: null,
        lastQrAt: this.real.qrIssuedAt ?? now.toISOString(),
        lastError: null,
        updatedAt: now.toISOString(),
      },
      actorId,
      'SOFIA_QR_CONNECT_REAL',
    );

    return this.getStatus();
  }

  async getCode() {
    const status = await this.getStatus();
    return {
      provider: 'qr_gateway' as const,
      mode: status.mode,
      status: status.status,
      ok: status.ok,
      adapterReal: status.adapterReal,
      qrAvailable: status.qrAvailable,
      qrString: null,
      imageDataUrl: status.qrImageDataUrl,
      lastQrAt: status.lastQrAt,
      expiresHint: status.qrAvailable
        ? 'QR real de WhatsApp. Escanea con WhatsApp Business. Válido por ~60 segundos.'
        : null,
      reason: status.reason,
      operatorMessage: status.operatorMessage,
      noSecrets: true,
      noSessionAuth: true,
      noQrRaw: true,
    };
  }

  async disconnect(actor: AuthUser) {
    this.assertSessionMutationAccess(actor);
    if (this.manualSessionOperation) throw new BadRequestException('QR_SESSION_OPERATION_IN_PROGRESS');
    this.manualSessionOperation = true;
    this.intentionalShutdown = true;
    this.cancelReconnect();
    try {
      await this.recoveryTask;
      await this.reconnectTask;
      return await this.disconnectManual(actor);
    } finally { this.manualSessionOperation = false; }
  }

  private async disconnectManual(actor: AuthUser) {
    const actorId = actor.sub;
    this.intentionalShutdown = true;
    const now = new Date();
    const state = await this.getSessionState();

    /* Tear down real socket */
    this.cancelReconnect();
    await this.teardownRealSocket(true);
    this.real.connectionStatus = 'DISCONNECTED';
    this.real.lastError = null;
    this.real.lastErrorCode = null;

    await this.saveSessionState(
      {
        ...state,
        autoResume: false,
        status: 'DISCONNECTED',
        qrString: null,
        qrImageDataUrl: null,
        lastDisconnectedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
      actorId,
      'SOFIA_QR_DISCONNECT',
    ).finally(() => this.releaseSessionOwnership());
    return this.getStatus();
  }

  async logout(actor: AuthUser) {
    this.assertSessionMutationAccess(actor);
    if (this.manualSessionOperation) throw new BadRequestException('QR_SESSION_OPERATION_IN_PROGRESS');
    this.manualSessionOperation = true;
    this.intentionalShutdown = true;
    this.cancelReconnect();
    try {
      await this.recoveryTask;
      await this.reconnectTask;
      return await this.logoutManual(actor);
    } finally { this.manualSessionOperation = false; }
  }

  private async logoutManual(actor: AuthUser) {
    const actorId = actor.sub;
    this.intentionalShutdown = true;
    const now = new Date();
    const state = await this.getSessionState();

    this.cancelReconnect();
    if (!this.activeLease) {
      this.activeLease = await this.ownership.acquire(this.sessionName(state));
    }

    const socket = this.real.socket;
    await this.runFencedLeaseEffect(async () => {
      if (socket) {
        try {
          await socket.logout();
        } catch {
          // A local cleanup remains necessary after a transport failure.
        }
      }
      await this.teardownRealSocket(true);
      await this.clearAuthDir();
    });
    this.real.connectionStatus = 'LOGGED_OUT';
    this.real.lastError = null;
    this.real.lastErrorCode = null;

    await this.saveSessionState(
      {
        sessionName: this.sessionName(state),
        status: 'LOGGED_OUT',
        autoResume: false,
        mode: 'receive_only',
        qrString: null,
        qrImageDataUrl: null,
        lastDisconnectedAt: now.toISOString(),
        lastError: null,
        updatedAt: now.toISOString(),
      },
      actorId,
      'SOFIA_QR_LOGOUT',
    ).finally(() => this.releaseSessionOwnership());
    return this.getStatus();
  }

  private assertSessionMutationAccess(actor: AuthUser) {
    const hasAllowedRole = Array.isArray(actor?.roles)
      && actor.roles.includes('admin');
    const hasCapability = Array.isArray(actor?.permissions)
      && actor.permissions.includes('settings.update');
    if (!actor?.sub || !hasAllowedRole || !hasCapability) {
      throw new ForbiddenException({ code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' });
    }
  }

  async testInbound(input: {
    phone: string;
    text?: string;
    externalMessageId?: string;
    messageType?: 'TEXT' | 'IMAGE' | 'AUDIO' | 'DOCUMENT' | 'INTERACTIVE' | 'SYSTEM';
    fromMe?: boolean;
    mediaUrl?: string;
    mediaMimeType?: string;
    transcript?: string;
  }, actor: AuthUser) {
    this.assertTestMutationAccess(actor);
    if (!input.phone) throw new BadRequestException('phone es requerido para inbound QR.');

    const externalMessageId =
      input.externalMessageId ||
      `qr-test-${createHash('sha256')
        .update(`${input.phone}:${input.text ?? ''}`)
        .digest('hex')
        .slice(0, 16)}`;

    const rawPayload = {
      provider: 'qr_gateway',
      externalMessageId,
      providerEventId: `qr-event-${externalMessageId}`,
      phone: input.phone,
      text: input.text ?? '',
      messageType: input.messageType ?? 'TEXT',
      fromMe: input.fromMe === true,
      mediaUrl: input.mediaUrl,
      mediaMimeType: input.mediaMimeType,
      transcript: input.transcript,
      rawSummaryJson: {
        source: 'F5_TEST_INBOUND',
        hasText: Boolean(input.text),
        hasMedia: Boolean(input.mediaUrl),
        fromMe: input.fromMe === true,
      },
    };

    if (input.fromMe === true) {
      await this.persistFromMeInbound(rawPayload);
      return {
        provider: 'qr_gateway' as const,
        mode: 'receive_only' as const,
        processingStatus: 'FROM_ME_IGNORED',
        duplicate: false,
        outbound: null,
        noWhatsappReal: true,
      };
    }

    const result = await this.inboundConsumer.processInboundWebhook(
      'qr_gateway',
      rawPayload,
      {
        'x-sofia-whatsapp-mode': 'receive_only',
        'x-sofia-whatsapp-provider': 'qr_gateway',
      },
      { trustedInternalValidation: true },
    );

    return {
      ...result,
      provider: 'qr_gateway' as const,
      mode: 'receive_only' as const,
      realSendingEnabled: false,
      noWhatsappReal: true,
    };
  }

  async listInboundEvents(limit = 20) {
    const safeLimit = Math.min(Math.max(Number.isFinite(limit) ? limit : 20, 1), 100);
    const events = await this.prisma.whatsappInboundEvent.findMany({
      where: { provider: 'qr_gateway' },
      orderBy: { receivedAt: 'desc' },
      take: safeLimit,
      select: {
        id: true,
        provider: true,
        providerEventId: true,
        providerMessageId: true,
        phone: true,
        processingStatus: true,
        errorMessage: true,
        receivedAt: true,
        processedAt: true,
        rawPayload: true,
      },
    });
    return {
      provider: 'qr_gateway' as const,
      mode: 'receive_only' as const,
      realSendingEnabled: false,
      events: events.map((event) => ({
        ...event,
        phone: event.phone ? this.maskPhone(event.phone) : event.phone,
        rawPayloadSummary:
          event.rawPayload && typeof event.rawPayload === 'object' && !Array.isArray(event.rawPayload)
            ? (event.rawPayload as { summary?: unknown }).summary ?? null
            : null,
        rawPayload: undefined,
      })),
    };
  }

  async testSend(
    input: { to?: string; phone?: string; body?: string; text?: string },
    actor: AuthUser,
  ) {
    this.assertTestMutationAccess(actor);
    const to = input.to ?? input.phone ?? '';
    const body = input.body ?? input.text ?? '';
    if (!to || !body)
      throw new BadRequestException(
        'phone/text o to/body son requeridos para validar bloqueo de envío QR.',
      );

    await this.audit('SOFIA_QR_REAL_SEND_BLOCKED', actor.sub, {
      reason: 'BLOCKED_REAL_SEND_DISABLED',
    });

    return {
      provider: 'qr_gateway' as const,
      status: 'BLOCKED_REAL_SEND_DISABLED' as const,
      sent: false,
      realSendingEnabled: false,
    };
  }

  private assertTestMutationAccess(actor: AuthUser) {
    this.assertSessionMutationAccess(actor);
    if (this.configService.get<string>('NODE_ENV') !== 'test') {
      throw new NotFoundException({ code: 'SOFIA_TEST_ONLY_ROUTE_UNAVAILABLE' });
    }
  }

  /* ================================================================ */
  /*  REAL BAILEYS SOCKET                                             */
  /* ================================================================ */

  private async bootstrapRealSocket(sessionName: string) {
    /* If already connected or connecting, don't restart */
    if (this.real.socket && this.real.connectionStatus === 'CONNECTED') {
      return;
    }

    /* If bootstrapping in progress, wait for it */
    if (this.real.bootstrapPromise) {
      await this.real.bootstrapPromise;
      return;
    }

    await this.assertSessionOwnership();
    this.real.bootstrapPromise = this.createRealSocket(sessionName);
    try {
      await this.real.bootstrapPromise;
    } finally {
      this.real.bootstrapPromise = null;
    }
  }

  private async waitForRealQrOrConnection(timeoutMs: number) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (
        this.real.connectionStatus === 'QR_READY' ||
        this.real.connectionStatus === 'CONNECTED' ||
        this.real.connectionStatus === 'FAILED' ||
        this.real.connectionStatus === 'LOGGED_OUT'
      ) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  private async createRealSocket(_sessionName: string) {
    await this.assertSessionOwnership();
    const sessionStorage = await this.ensureSessionStorageReady(true);
    if (!sessionStorage.ok) {
      throw new Error(sessionStorage.error ?? 'QR session storage is not writable.');
    }
    const authDir = await this.resolveSessionDirectory();

    this.real.connectionStatus = 'CONNECTING';
    this.real.lastError = null;
    this.real.lastErrorCode = null;

    const baileys = await import('@whiskeysockets/baileys');
    const webVersion = await baileys.fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8_000) });
    if (!webVersion.isLatest || webVersion.error) {
      throw new Error('WHATSAPP_WEB_CLIENT_VERSION_UNAVAILABLE');
    }
    const { state, saveCreds } = await baileys.useMultiFileAuthState(authDir);
    await this.assertSessionOwnership();
    if (this.intentionalShutdown || this.recoveryStopped) throw new Error('QR_SESSION_STOPPED');
    const { version } = webVersion;
    this.real.loggedOutCode = baileys.DisconnectReason.loggedOut;

    const socket = baileys.default({
      auth: state,
      version,
      browser: baileys.Browsers.macOS('2x1 Burger Co'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      defaultQueryTimeoutMs: 45000,
    });

    this.real.socket = socket;
    this.preverifiedHandshakeDropLogged = false;
    this.real.connectionStatus = 'WAITING_QR';
    const fencingToken = this.activeLease!.fencingToken;

    continueBaileysOfflineBatches(socket, (node, isPending) =>
      this.runIfCurrentOwner(socket, fencingToken, async () => {
        if (isPending()) await socket.sendNode(node);
      }),
    );

    /* ---- Event handlers ---- */
    socket.ev.on('creds.update', () => {
      this.pendingCredsSave = this.runFencedLeaseEffect(saveCreds)
        .then(() => undefined)
        .catch((error) => {
          this.logger.warn(
            `QR credential write blocked: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error))}`,
          );
        });
    });

    socket.ev.on('connection.update', (update) => {
      void this.runIfCurrentOwner(socket, fencingToken, () =>
        this.onRealConnectionUpdate(update, socket, fencingToken),
      );
    });

    socket.ev.on('messages.upsert', (payload) => {
      this.logger.debug(`QR inbound event observed: count=${payload?.messages?.length ?? 0}`);
      void this.runIfCurrentOwner(socket, fencingToken, () =>
        this.onRealMessagesUpsert(payload, socket, fencingToken),
      );
    });
    socket.ev.on('messages.update', (updates) => {
      void this.runIfCurrentOwner(socket, fencingToken, () =>
        this.onRealMessageUpdates(updates, socket, fencingToken),
      );
    });
    socket.ev.on('message-receipt.update', (updates) => {
      void this.runIfCurrentOwner(socket, fencingToken, () =>
        this.onAutomaticGroupReceipts(updates, socket, fencingToken),
      );
    });
  }

  private async onRealConnectionUpdate(
    update: BaileysEventMap['connection.update'],
    socket: WASocket,
    fencingToken: number,
  ) {
    this.real.lastConnectionUpdateAt = new Date().toISOString();

    /* Real QR received from WhatsApp servers */
    if (update.qr) {
      try {
        const qrImageDataUrl = await QRCode.toDataURL(update.qr, {
          margin: 1,
          width: 280,
          color: { dark: '#111827', light: '#ffffff' },
        });
        this.real.qrString = update.qr;
        this.real.qrImageDataUrl = qrImageDataUrl;
        this.real.qrIssuedAt = new Date().toISOString();
        this.real.connectionStatus = 'QR_READY';
        this.real.lastError = null;
        this.real.lastErrorCode = null;
        this.logger.log('Real WhatsApp QR generated — scan with WhatsApp Business.');
      } catch (error) {
        this.logger.error('Failed to encode real QR', error);
      }
    }

    /* Connected */
    if (update.connection === 'open') {
      const discoveryMode = this.configService.get<boolean>('WHATSAPP_QR_DISCOVERY_MODE') === true;
      const runtimeGate = await this.getQrRuntimeGate({ skipGovernanceApproval: discoveryMode });
      if (!runtimeGate.allowed) {
        await this.rejectConnectedSocket(socket, runtimeGate.reason);
        return;
      }

      if (discoveryMode) {
        await this.completeDiscoverySession(socket, fencingToken);
        return;
      }

      const binding = this.connectedAccountBinding(socket, fencingToken);
      if (!binding.ok) {
        await this.rejectConnectedSocket(socket, binding.reason);
        return;
      }

      this.real.connectionStatus = 'CONNECTED';
      this.real.qrString = null;
      this.real.qrImageDataUrl = null;
      this.real.phoneNumber = binding.value.providerAccountId;
      this.real.verifiedBinding = binding.value;
      this.real.lastError = null;
      this.real.lastErrorCode = null;
      this.reconnectAttempts = 0;
      if (this.autoRecoveryEnabled()) try {
        await this.runFencedOwnerEffect(socket, fencingToken, async () => {
          const state = await this.getSessionState();
          if (this.intentionalShutdown) return;
          await this.saveSessionState({ ...state, status: 'CONNECTED', autoResume: true,
            sessionName: this.safeSessionName(), lastConnectedAt: new Date().toISOString(),
            qrString: null, qrImageDataUrl: null, lastError: null, updatedAt: new Date().toISOString() },
            'system', 'SOFIA_QR_CONNECTED_AUTO_RESUME');
        });
      } catch { this.logger.warn('QR connected metadata persistence deferred.'); }
      this.logger.log(
        `WhatsApp QR Gateway CONNECTED (${this.maskPhone(binding.value.providerAccountId)})`,
      );
    }

    /* Disconnected / Error */
    if (update.connection === 'close') {
      const statusCode = this.extractDisconnectCode(update.lastDisconnect?.error);
      const loggedOut = statusCode !== null && statusCode === this.real.loggedOutCode;

      if (loggedOut) {
        await this.runFencedOwnerEffect(socket, fencingToken, async () => {
          await this.clearAuthDir();
          const state = await this.getSessionState();
          await this.saveSessionState({ ...state, status: 'LOGGED_OUT', autoResume: false,
            qrString: null, qrImageDataUrl: null, lastDisconnectedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString() }, 'system', 'SOFIA_QR_PROVIDER_LOGOUT');
        }).catch(() => this.logger.warn('QR logout metadata persistence deferred.'));
      }

      await this.teardownRealSocket(false);

      this.real.connectionStatus = loggedOut ? 'LOGGED_OUT' : 'RECONNECTING';
      this.real.qrString = null;
      this.real.qrImageDataUrl = null;
      this.real.lastError = loggedOut
        ? 'La sesión de WhatsApp se cerró. Genera un nuevo QR.'
        : 'WhatsApp perdió la conexión. Se aplicará reconexión acotada.';
      this.real.lastErrorCode = loggedOut ? 'LOGGED_OUT' : 'CONNECTION_CLOSED';
      if (loggedOut || this.intentionalShutdown) {
        await this.releaseSessionOwnership();
      } else {
        await this.scheduleReconnect();
      }
    }
  }

  private async onRealMessagesUpsert(
    payload: BaileysEventMap['messages.upsert'],
    socket: WASocket,
    fencingToken: number,
  ) {
    if (!payload?.messages?.length) return;

    const runtimeGate = await this.getQrRuntimeGate();
    if (!runtimeGate.allowed) {
      await this.audit('SOFIA_QR_INBOUND_BLOCKED', 'system', {
        reason: runtimeGate.reason,
        valuesSanitized: true,
      });
      this.real.connectionStatus = 'FAILED';
      this.real.lastErrorCode = runtimeGate.reason;
      await this.teardownRealSocket(false);
      await this.releaseSessionOwnership();
      return;
    }

    // Baileys may emit history/messages before connection=open has verified the
    // provider identity. Never process those events, but don't tear down a
    // legitimate pairing handshake merely because events arrived early.
    if (!this.real.verifiedBinding && this.dropPreverifiedHandshakeEvent(socket)) return;

    const counts = { total: payload.messages.length, own: 0, unsupported: 0, unresolvedLid: 0, mappedLid: 0, processed: 0, failed: 0 };
    for (const msg of payload.messages) {
      const binding = this.real.verifiedBinding;
      if (!binding) {
        await this.rejectUnverifiedInbound(socket);
        return;
      }
      const key = msg?.key ?? {};
      /* Ignore outbound from this device */
      if (key.fromMe) { counts.own++; continue; }

      const remoteJid = key?.remoteJid ?? '';
      if (remoteJid === 'status@broadcast') { counts.unsupported++; continue; }
      let phone = this.phoneFromMessageAddress(remoteJid, key.remoteJidAlt);
      if (!phone && this.lidIdentity(remoteJid)) {
        phone = await this.resolveStoredLidPhone(socket, remoteJid);
        if (phone) counts.mappedLid++;
        else counts.unresolvedLid++;
      } else if (!phone) counts.unsupported++;
      if (!phone) continue;

      /* Extract text from WhatsApp message */
      const msgContent: WAMessageContent = msg.message ?? {};
      const conversation =
        msgContent.conversation ??
        msgContent.extendedTextMessage?.text ??
        msgContent.imageMessage?.caption ??
        msgContent.videoMessage?.caption ??
        '';
      const text = typeof conversation === 'string' ? conversation : '';
      const mediaContent =
        msgContent.audioMessage ??
        msgContent.imageMessage ??
        msgContent.videoMessage ??
        msgContent.documentMessage;
      const messageType = msgContent.audioMessage
        ? 'AUDIO'
        : msgContent.imageMessage || msgContent.videoMessage
          ? 'IMAGE'
          : msgContent.documentMessage
            ? 'DOCUMENT'
          : msgContent.buttonsResponseMessage || msgContent.listResponseMessage
            ? 'INTERACTIVE'
            : msgContent.locationMessage
              ? 'SYSTEM'
              : 'TEXT';
      const providerTimestamp = Number(msg.messageTimestamp ?? 0);

      /* Build inbound payload matching existing format */
      const rawPayload = {
        provider: 'qr_gateway',
        providerAccountId: binding.providerAccountId,
        businessIdentity: binding.businessIdentity,
        sessionOwner: binding.sessionOwner,
        externalMessageId: key?.id ?? `real-${Date.now()}`,
        providerEventId: `wa-${key?.id ?? Date.now()}`,
        providerMessageId: String(key?.id ?? ''),
        phone,
        text,
        messageType,
        mediaReference: mediaContent ? String(key?.id ?? '') : undefined,
        mediaMimeType: mediaContent?.mimetype ?? undefined,
        mediaSizeBytes: mediaContent?.fileLength == null ? undefined : Number(mediaContent.fileLength),
        fromMe: false,
        timestamp:
          Number.isFinite(providerTimestamp) && providerTimestamp > 0
            ? new Date(providerTimestamp * 1_000).toISOString()
            : undefined,
        receivedAt: new Date().toISOString(),
        rawSummaryJson: {
          source: 'REAL_BAILEYS_INBOUND',
          hasText: Boolean(text),
          hasMedia: Boolean(mediaContent),
          jidType: 'individual',
        },
      };

      try {
        await this.runFencedOwnerEffect(socket, fencingToken, () =>
          this.inboundConsumer.processInboundWebhook(
            'qr_gateway',
            rawPayload,
            {
              'x-sofia-whatsapp-mode': 'receive_only',
              'x-sofia-whatsapp-provider': 'qr_gateway',
            },
            { trustedBaileysTransport: true },
          ),
        );
        counts.processed++;
        this.logger.log(`Real inbound processed from ${this.maskPhone(phone)}`);
      } catch (error) {
        counts.failed++;
        this.logger.error(
          `Failed to process real inbound from ${this.maskPhone(phone)}: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error)) ?? 'UNKNOWN_ERROR'}`,
        );
      }
    }
    this.logger.log(`QR inbound batch: ${JSON.stringify(counts)}`);
  }

  private async onRealMessageUpdates(
    updates: BaileysEventMap['messages.update'],
    socket: WASocket,
    fencingToken: number,
  ) {
    if (!updates.length) return;
    const binding = this.real.verifiedBinding;
    if (!binding) {
      if (this.dropPreverifiedHandshakeEvent(socket)) return;
      await this.rejectUnverifiedInbound(socket);
      return;
    }
    for (const item of updates) {
      const messageId = item.key.id;
      const remoteJid = item.key.remoteJid ?? '';
      const status = this.normalizedDeliveryStatus(item.update.status);
      // Baileys individual receipts may carry only a LID (no remoteJidAlt).
      // Resolve through the provider-maintained reverse mapping, never guess
      // a telephone from LID digits. Journal matching still binds account,
      // canonical PN destination and exact pre-reserved message ID.
      const recipient = this.phoneFromMessageAddress(remoteJid, item.key.remoteJidAlt)
        ?? (this.lidIdentity(remoteJid) ? await this.resolveStoredLidPhone(socket, remoteJid) : null);
      // Only the authenticated socket owner may route an automatic status.
      // Automatic notices and legacy outbound messages use different ledgers.
      // A matched automatic status must never fall into the legacy inbox.
      if (item.key.fromMe === true && recipient && status && messageId && /^[A-Za-z0-9_-]{1,256}$/.test(messageId)) {
        const jid = recipient + '@s.whatsapp.net';
        try {
          const { AutomaticNoticeAuthority } = await import('../../../whatsapp-channel/automatic-notices/automatic-notice-authority.service');
          const authority = this.moduleRef?.get(AutomaticNoticeAuthority, { strict: false });
          if (authority?.isEnabled()) {
            const routed = await this.runFencedOwnerEffect(socket, fencingToken, () => {
              const live = this.connectedAccountBinding(socket, fencingToken);
              if (!live.ok || this.real.verifiedBinding !== binding || !this.sameVerifiedTransactionalBinding(live.value, binding)) return undefined;
              const accountHash = sha256(binding.providerAccountId);
              if (!authority.ownsStatus(accountHash, jid, messageId)) return false;
              if (status === 'DELIVERED' || status === 'READ') authority.recordReceipt(accountHash, jid, messageId, new Date());
              return true;
            });
            if (routed !== false) continue;
          }
        } catch {
          // An uncertain journal or stale owner must not cause legacy side effects.
          this.logger.warn('FC05_RECEIPT_PERSISTENCE_UNCONFIRMED');
          continue;
        }
      }
      if (!messageId || !recipient || !status) continue;
      try {
        await this.runFencedOwnerEffect(socket, fencingToken, () =>
          this.inboundConsumer.processInboundWebhook(
            'qr_gateway',
            {
              provider: 'qr_gateway',
              providerAccountId: binding.providerAccountId,
              businessIdentity: binding.businessIdentity,
              sessionOwner: binding.sessionOwner,
              providerEventId: `wa-status-${messageId}-${status}`,
              providerMessageId: messageId,
              recipient,
              status,
              eventType: 'status',
              receivedAt: new Date().toISOString(),
            },
            { 'x-sofia-whatsapp-mode': 'receive_only', 'x-sofia-whatsapp-provider': 'qr_gateway' },
            { trustedBaileysTransport: true },
          ),
        );
      } catch (error) {
        this.logger.warn(
          `Baileys status event rejected: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error)) ?? 'UNKNOWN_ERROR'}`,
        );
      }
    }
  }

  private async onAutomaticGroupReceipts(updates: BaileysEventMap['message-receipt.update'], socket: WASocket, fencingToken: number) {
    const binding = this.real.verifiedBinding;
    if (!binding || !updates.length) return;
    for (const item of updates) {
      const jid = item.key.remoteJid ?? '', id = item.key.id ?? '', participant = item.receipt.userJid;
      if (item.key.fromMe !== true || !/^[0-9]{5,40}(?:-[0-9]{1,20})?@g\.us$/.test(jid)
        || !/^[A-Za-z0-9_-]{1,256}$/.test(id) || typeof participant !== 'string'
        || !(Number(item.receipt.receiptTimestamp ?? 0) > 0 || Number(item.receipt.readTimestamp ?? 0) > 0)) continue;
      const phone = this.phoneFromPnJid(participant), lid = this.lidIdentity(participant);
      if ((!phone && !lid) || phone === binding.providerAccountId || lid === binding.businessIdentity) continue;
      try {
        const { AutomaticNoticeAuthority } = await import('../../../whatsapp-channel/automatic-notices/automatic-notice-authority.service');
        const authority = this.moduleRef?.get(AutomaticNoticeAuthority, { strict: false });
        if (authority?.isEnabled()) await this.runFencedOwnerEffect(socket, fencingToken, () => {
          const live = this.connectedAccountBinding(socket, fencingToken);
          if (!live.ok || this.real.verifiedBinding !== binding || !this.sameVerifiedTransactionalBinding(live.value, binding)) return;
          // A group receipt proves delivery to at least one member, not every participant.
          authority.recordReceipt(sha256(binding.providerAccountId), jid, id, new Date());
        });
      } catch { this.logger.warn('FC05_GROUP_RECEIPT_PERSISTENCE_UNCONFIRMED'); }
    }
  }

  private normalizedDeliveryStatus(status: number | null | undefined) {
    const values: Record<number, 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'> = {
      0: 'FAILED',
      1: 'ACCEPTED',
      2: 'SENT',
      3: 'DELIVERED',
      4: 'READ',
      5: 'READ',
    };
    return status == null ? null : values[status] ?? null;
  }

  private async runIfCurrentOwner(
    socket: WASocket,
    fencingToken: number,
    operation: () => Promise<unknown> | unknown,
  ): Promise<void> {
    if (
      this.intentionalShutdown ||
      this.real.socket !== socket ||
      this.activeLease?.fencingToken !== fencingToken
    ) {
      return;
    }
    try {
      await this.assertSessionOwnership();
    } catch (error) {
      const code = error instanceof Error ? error.message : 'QR_SESSION_FENCE_LOST';
      this.logger.warn(`QR owner operation blocked: ${this.sanitizeErrorMessage(code)}`);
      if (this.real.socket === socket) {
        await this.handleOwnershipLoss();
      }
      return;
    }
    try {
      if (
        this.intentionalShutdown ||
        this.real.socket !== socket ||
        this.activeLease?.fencingToken !== fencingToken
      ) {
        return;
      }
      await operation();
    } catch (error) {
      this.logger.warn(
        `QR owner callback failed: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  private async runFencedOwnerEffect<T>(
    socket: WASocket,
    fencingToken: number,
    operation: () => Promise<T> | T,
  ): Promise<T | undefined> {
    if (
      this.intentionalShutdown ||
      this.real.socket !== socket ||
      this.activeLease?.fencingToken !== fencingToken
    ) {
      return undefined;
    }

    return this.runFencedLeaseEffect(() => {
      if (
        this.intentionalShutdown ||
        this.real.socket !== socket ||
        this.activeLease?.fencingToken !== fencingToken
      ) {
        return undefined;
      }
      return operation();
    });
  }

  private async runFencedLeaseEffect<T>(
    operation: () => Promise<T> | T,
  ): Promise<T> {
    if (!this.activeLease) {
      throw new Error('QR_SESSION_OWNER_REQUIRED');
    }
    const lease = this.activeLease;
    this.fencedEffects += 1;
    try {
      const fenced = await this.ownership.runFenced(lease, operation);
      if (this.activeLease?.fencingToken === lease.fencingToken) {
        this.activeLease = fenced.lease;
      }
      return fenced.result;
    } catch (error) {
      try {
        await this.ownership.assertCurrent(lease);
      } catch {
        await this.handleOwnershipLoss();
      }
      throw error;
    } finally {
      this.fencedEffects = Math.max(0, this.fencedEffects - 1);
    }
  }

  private async assertSessionOwnership(): Promise<void> {
    if (!this.activeLease) {
      throw new Error('QR_SESSION_OWNER_REQUIRED');
    }
    await this.ownership.assertCurrent(this.activeLease);
  }

  private startLeaseHeartbeat(): void {
    this.stopLeaseHeartbeat();
    this.leaseHeartbeat = setInterval(() => {
      void this.renewSessionOwnership();
    }, QR_SESSION_HEARTBEAT_MS);
    this.leaseHeartbeat.unref();
  }

  private stopLeaseHeartbeat(): void {
    if (this.leaseHeartbeat) {
      clearInterval(this.leaseHeartbeat);
      this.leaseHeartbeat = null;
    }
  }

  private async renewSessionOwnership(): Promise<void> {
    if (!this.activeLease || this.fencedEffects > 0) return;
    try {
      this.activeLease = await this.ownership.renew(this.activeLease);
    } catch {
      await this.handleOwnershipLoss();
    }
  }

  private async handleOwnershipLoss(): Promise<void> {
    this.stopLeaseHeartbeat();
    this.cancelReconnect();
    this.activeLease = null;
    this.real.connectionStatus = 'FAILED';
    this.real.lastError = 'La propiedad exclusiva de la sesión WhatsApp se perdió.';
    this.real.lastErrorCode = 'QR_SESSION_FENCE_LOST';
    await this.teardownRealSocket(false);
  }

  private async releaseSessionOwnership(): Promise<void> {
    this.stopLeaseHeartbeat();
    const lease = this.activeLease;
    this.activeLease = null;
    if (!lease) return;
    try {
      await this.ownership.release(lease);
    } catch (error) {
      this.logger.warn(
        `QR owner release failed: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  private async scheduleReconnect(): Promise<void> {
    this.cancelReconnect();
    if (this.intentionalShutdown || this.recoveryStopped) return;
    const enabled = this.configService.get<boolean>('WHATSAPP_QR_RECONNECT_ENABLED') === true;
    const configuredMax = this.configService.get<number>('WHATSAPP_QR_MAX_RECONNECT_ATTEMPTS') ?? 5;
    const maxAttempts = Math.max(1, Math.min(10, configuredMax));
    if (!enabled || this.reconnectAttempts >= maxAttempts) {
      this.real.connectionStatus = enabled && this.autoRecoveryEnabled() ? 'RECONNECTING' : 'FAILED';
      this.real.lastErrorCode = enabled ? 'RECONNECT_ATTEMPTS_EXHAUSTED' : 'RECONNECT_DISABLED';
      await this.releaseSessionOwnership();
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs = Math.min(30_000, 1_000 * 2 ** (this.reconnectAttempts - 1));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectTask = this.performReconnect().catch(() => {
        this.logger.warn('QR reconnect deferred.');
      }).finally(() => { this.reconnectTask = null; });
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private async performReconnect(): Promise<void> {
    if (this.intentionalShutdown || this.recoveryStopped || this.manualSessionOperation) return;
    try {
      const gate = await this.getQrRuntimeGate();
      if (!gate.allowed) {
        this.real.connectionStatus = 'FAILED';
        this.real.lastErrorCode = gate.reason;
        await this.releaseSessionOwnership();
        return;
      }
      if (this.intentionalShutdown || this.recoveryStopped || this.manualSessionOperation) return;
      await this.renewSessionOwnership();
      await this.assertSessionOwnership();
      if (this.intentionalShutdown || this.recoveryStopped || this.manualSessionOperation) return;
      await this.bootstrapRealSocket(this.safeSessionName());
    } catch (error) {
      if (!this.activeLease) {
        this.real.connectionStatus = 'FAILED';
        this.real.lastErrorCode = 'QR_SESSION_FENCE_LOST';
        return;
      }
      this.real.connectionStatus = 'RECONNECTING';
      this.real.lastError = 'La reconexión acotada de WhatsApp falló.';
      this.real.lastErrorCode = this.sanitizeErrorMessage(
        error instanceof Error ? error.message : 'RECONNECT_FAILED',
      );
      await this.scheduleReconnect();
    }
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async teardownRealSocket(resetPhone: boolean) {
    const socket = this.real.socket;
    const pendingCredsSave = this.pendingCredsSave;
    this.pendingCredsSave = null;
    if (pendingCredsSave) await pendingCredsSave.catch(() => undefined);
    this.real.socket = null;
    this.real.verifiedBinding = null;

    if (!socket) return;

    try {
      socket.ev.removeAllListeners('creds.update');
      socket.ev.removeAllListeners('connection.update');
      socket.ev.removeAllListeners('messages.upsert');
      socket.ev.removeAllListeners('messages.update');
      socket.ev.removeAllListeners('message-receipt.update');
    } catch {
      // best effort
    }

    try {
      await socket.end(undefined);
    } catch {
      // best effort
    }

    if (resetPhone) {
      this.real.phoneNumber = null;
      this.real.deviceName = null;
    }

    if (!this.real.socket) {
      this.real.qrString = null;
      this.real.qrImageDataUrl = null;
      this.real.qrIssuedAt = null;
    }
  }

  private extractDisconnectCode(error: unknown): number | null {
    if (typeof error === 'object' && error !== null) {
      const candidate = error as Record<string, unknown>;
      if (typeof candidate.statusCode === 'number') return candidate.statusCode;

      const output = candidate.output;
      if (typeof output === 'object' && output !== null) {
        const outputRecord = output as Record<string, unknown>;
        if (typeof outputRecord.statusCode === 'number') return outputRecord.statusCode;
      }
    }
    return null;
  }

  private async clearAuthDir() {
    try {
      const sessionRoot = await this.resolveSessionDirectory();
      const files = await this.readDirectory(sessionRoot);
      await Promise.all(files.map((fileName) => this.unlinkSessionEntry(sessionRoot, fileName)));
    } catch {
      // directory might not exist
    }
  }

  /* ================================================================ */
  /*  PERSISTED STATE (settings table)                                 */
  /* ================================================================ */

  private async persistFromMeInbound(rawPayload: Record<string, unknown>) {
    const parsed = this.qrProvider.parseInboundWebhook(rawPayload);
    const eventHash = createHash('sha256')
      .update(
        [
          'qr_gateway',
          parsed.providerEventId,
          parsed.providerMessageId,
          parsed.phone,
          parsed.body ?? '',
          'fromMe',
        ].join('|'),
      )
      .digest('hex');

    await this.prisma.whatsappInboundEvent.upsert({
      where: { provider_eventHash: { provider: 'qr_gateway', eventHash } },
      create: {
        provider: 'qr_gateway',
        providerEventId: parsed.providerEventId,
        providerMessageId: parsed.providerMessageId,
        phone: parsed.phone,
        eventHash,
        rawPayload: {
          redacted: true,
          source: 'qr_gateway',
          fromMe: true,
        },
        processingStatus: 'FROM_ME_IGNORED',
        processedAt: new Date(),
      },
      update: {
        processingStatus: 'DUPLICATE_IGNORED',
        processedAt: new Date(),
      },
    });
  }

  private defaultStatus(): SofiaWhatsappQrConnectionStatus {
    return 'DISCONNECTED';
  }

  private async getQrRuntimeGate(_options: { skipGovernanceApproval?: boolean } = {}) {
    if (this.configService.get<boolean>('WHATSAPP_QR_ENABLED') !== true) {
      return { allowed: false, reason: 'QR_GATEWAY_DISABLED' as const };
    }
    if (this.configService.get<boolean>('WHATSAPP_QR_ALLOW_RECEIVE') !== true) {
      return { allowed: false, reason: 'QR_RECEIVE_DISABLED' as const };
    }
    if (this.configService.get<boolean>('WHATSAPP_QR_SANDBOX_ONLY') !== false) {
      return { allowed: false, reason: 'QR_SANDBOX_ONLY' as const };
    }
    if (this.configService.get<string>('WHATSAPP_MODE') !== 'receive_only') {
      return { allowed: false, reason: 'QR_RECEIVE_ONLY_MODE_REQUIRED' as const };
    }
    if (this.configService.get<string>('WHATSAPP_PROVIDER') !== 'qr_gateway') {
      return { allowed: false, reason: 'QR_PROVIDER_NOT_SELECTED' as const };
    }
    if (this.configService.get<boolean>('WHATSAPP_QR_ALLOW_REAL_SEND') === true) {
      return { allowed: false, reason: 'QR_REAL_SEND_MUST_REMAIN_DISABLED' as const };
    }
    const settings = await this.prisma.setting.findMany({
      where: { key: { in: [WHATSAPP_CHANNEL_POLICY_SETTING_KEY] } },
      select: { key: true, value: true },
    });
    const row = settings.find(setting => setting.key === WHATSAPP_CHANNEL_POLICY_SETTING_KEY);
    if (!row) return { allowed: false, reason: 'CHANNEL_DISABLED' as const };
    const policy = parseChannelPolicy(row.value);
    if (!policy) throw new ServiceUnavailableException('WHATSAPP_CHANNEL_POLICY_UNAVAILABLE');
    if (!policy.enabled) return { allowed: false, reason: 'CHANNEL_DISABLED' as const };
    if (policy.paused) return { allowed: false, reason: 'CHANNEL_PAUSED' as const };
    return { allowed: true, reason: 'CHANNEL_ENABLED' as const };
  }

  private connectedPhoneNumber(socket: WASocket): string | null {
    const user = socket.user;
    return this.phoneFromPnJid(user?.phoneNumber ?? '') ?? this.phoneFromPnJid(user?.id ?? '');
  }

  private connectedAccountBinding(
    socket: WASocket,
    fencingToken: number,
  ):
    | { ok: true; value: VerifiedQrBinding }
    | { ok: false; reason: string } {
    const providerAccountId = this.connectedPhoneNumber(socket);
    if (!providerAccountId) {
      return { ok: false, reason: 'WHATSAPP_CONNECTED_ACCOUNT_IDENTITY_MISSING' };
    }
    const businessIdentity = this.connectedBusinessIdentity(socket);
    if (!businessIdentity) {
      return { ok: false, reason: 'WHATSAPP_BUSINESS_IDENTITY_EVIDENCE_MISSING' };
    }
    const sessionOwner = this.connectedSessionOwner(fencingToken);
    if (!sessionOwner) {
      return { ok: false, reason: 'WHATSAPP_SESSION_OWNER_EVIDENCE_MISSING' };
    }
    const expectedAccount = this.expectedPhoneIdentity('WHATSAPP_EXPECTED_ACCOUNT_ID');
    const expectedBusiness = this.expectedBusinessIdentity();
    const expectedSessionOwner = this.configService
      .get<string>('WHATSAPP_EXPECTED_SESSION_OWNER')
      ?.trim();

    if (!expectedAccount || !expectedBusiness || !expectedSessionOwner) {
      return { ok: false, reason: 'WHATSAPP_EXPECTED_BINDING_INCOMPLETE' };
    }
    if (
      expectedAccount !== providerAccountId ||
      expectedBusiness !== businessIdentity ||
      expectedSessionOwner !== sessionOwner
    ) {
      return { ok: false, reason: 'WHATSAPP_PROVIDER_ACCOUNT_MISMATCH' };
    }
    return {
      ok: true,
      value: { providerAccountId, businessIdentity, sessionOwner },
    };
  }

  private connectedBusinessIdentity(socket: WASocket): string | null {
    const user = socket.user;
    return this.lidIdentity(user?.lid ?? '') ?? this.lidIdentity(user?.id ?? '');
  }

  private expectedBusinessIdentity(): string | null {
    return this.lidIdentity(
      this.configService.get<string>('WHATSAPP_EXPECTED_BUSINESS_IDENTITY')?.trim() ?? '',
    );
  }

  private connectedSessionOwner(fencingToken: number): string | null {
    const lease = this.activeLease;
    if (
      !lease ||
      lease.sessionName !== this.safeSessionName() ||
      lease.ownerHash !== this.ownership.ownerHash ||
      lease.fencingToken !== fencingToken ||
      !Number.isFinite(Date.parse(lease.leaseExpiresAt)) ||
      Date.parse(lease.leaseExpiresAt) <= Date.now()
    ) {
      return null;
    }
    return lease.sessionName;
  }

  private expectedPhoneIdentity(key: string): string | null {
    const value = this.configService.get<string>(key)?.trim();
    if (!value) return null;
    const plainPhone = value.match(/^\+?(\d{6,20})$/)?.[1] ?? null;
    return this.phoneFromPnJid(value) ?? plainPhone;
  }

  /** Resolve only provider-maintained reverse mappings, never guess a phone from LID digits. */
  private async resolveStoredLidPhone(socket: WASocket, address: string): Promise<string | null> {
    const lid = this.lidIdentity(address);
    const store = socket.signalRepository?.lidMapping;
    if (!lid || !store || typeof store.getPNForLID !== 'function') return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const mapped = await Promise.race([
        store.getPNForLID(lid),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2000); }),
      ]);
      return typeof mapped === 'string' ? this.phoneFromPnJid(mapped) : null;
    } catch {
      this.logger.warn('QR inbound identity mapping unavailable');
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private phoneFromMessageAddress(primary: string, alternate?: string | null): string | null {
    const primaryPhone = this.phoneFromPnJid(primary);
    if (primaryPhone) return primaryPhone;
    if (!/^\d{6,20}(?::\d+)?@lid$/i.test(primary.trim())) return null;
    return this.phoneFromPnJid(alternate ?? '');
  }

  private phoneFromPnJid(value: string): string | null {
    const match = value.trim().match(/^(\d{6,20})(?::\d+)?@s\.whatsapp\.net$/i);
    return match?.[1] ?? null;
  }

  private lidIdentity(value: string): string | null {
    const match = value.trim().match(/^(\d{6,20})(?::\d+)?@lid$/i);
    return match ? `${match[1]}@lid` : null;
  }

  /** Drop unauthenticated history/status events during pairing; this is not an
   * authorization to receive them. A missing binding AFTER connection=open
   * remains a fatal, fail-closed error handled by rejectUnverifiedInbound.
   */
  private dropPreverifiedHandshakeEvent(socket: WASocket): boolean {
    const beforeVerification = this.real.socket === socket && !this.real.verifiedBinding &&
      ['CONNECTING', 'WAITING_QR', 'QR_READY', 'RECONNECTING'].includes(this.real.connectionStatus);
    if (beforeVerification && !this.preverifiedHandshakeDropLogged) {
      this.preverifiedHandshakeDropLogged = true;
      this.logger.warn('WhatsApp event discarded during initial pairing; awaiting verified connection.');
    }
    return beforeVerification;
  }

  private async rejectUnverifiedInbound(_socket: WASocket): Promise<void> {
    await this.audit('SOFIA_QR_INBOUND_BLOCKED', 'system', {
      reason: 'WHATSAPP_VERIFIED_BINDING_MISSING',
      valuesSanitized: true,
    });
    this.real.connectionStatus = 'FAILED';
    this.real.lastErrorCode = 'WHATSAPP_VERIFIED_BINDING_MISSING';
    await this.teardownRealSocket(false);
    await this.releaseSessionOwnership();
  }

  private async rejectConnectedSocket(socket: WASocket, reason: string): Promise<void> {
    this.real.connectionStatus = 'FAILED';
    this.real.qrString = null;
    this.real.qrImageDataUrl = null;
    this.real.phoneNumber = null;
    this.real.verifiedBinding = null;
    this.real.lastError = 'La identidad de la cuenta WhatsApp no cumple el binding autorizado.';
    this.real.lastErrorCode = reason;
    this.cancelReconnect();
    // Hallazgo 1 (revisión independiente, 2026-10): el teardown de abajo
    // NUNCA puede depender de que esta escritura de auditoría tenga éxito —
    // si Postgres está caído/lento justo aquí, un socket real rechazado
    // quedaría vivo indefinidamente. El fallo se registra en logs locales y
    // el teardown continúa de todas formas.
    try {
      await this.audit('SOFIA_QR_CONNECTED_BINDING_REJECTED', 'system', {
        reason,
        valuesSanitized: true,
      });
    } catch (error) {
      this.logger.error(
        `SOFIA_QR_CONNECTED_BINDING_REJECTED audit write failed — continuing teardown anyway: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error))}`,
      );
    }
    try {
      await socket.logout();
    } catch {
      // Local credential cleanup still prevents reuse of a rejected binding.
    }
    await this.clearAuthDir();
    await this.teardownRealSocket(false);
    await this.releaseSessionOwnership();
  }

  /**
   * `WHATSAPP_QR_DISCOVERY_MODE` únicamente — captura la identidad real de
   * WhatsApp (cuenta + `@lid`) UNA vez, sin exigir el binding exacto (que
   * todavía no se conoce en un primer bootstrap), nunca deja el estado en
   * `CONNECTED`, y cierra la sesión de inmediato. El valor crudo vive solo
   * en memoria (`this.discoveryResult`, TTL de 5 minutos) y nunca se
   * escribe en Prisma ni en auditoría sin enmascarar.
   */
  private async completeDiscoverySession(socket: WASocket, fencingToken: number): Promise<void> {
    const providerAccountId = this.connectedPhoneNumber(socket);
    const businessIdentity = this.connectedBusinessIdentity(socket);
    const sessionOwner = this.connectedSessionOwner(fencingToken);
    const captured = Boolean(providerAccountId && businessIdentity && sessionOwner);

    this.real.connectionStatus = 'DISCOVERY_CAPTURED';
    this.real.qrString = null;
    this.real.qrImageDataUrl = null;
    this.real.lastError = captured
      ? null
      : 'No se pudo capturar la identidad completa de WhatsApp. Vuelve a escanear el QR.';
    this.real.lastErrorCode = captured ? null : 'WHATSAPP_DISCOVERY_IDENTITY_INCOMPLETE';
    this.cancelReconnect();

    if (providerAccountId && businessIdentity && sessionOwner) {
      this.discoveryResult = {
        accountId: providerAccountId,
        businessIdentity,
        sessionOwner,
        capturedAt: new Date().toISOString(),
      };
      setTimeout(() => {
        this.discoveryResult = null;
      }, QR_DISCOVERY_RESULT_TTL_MS).unref();
    }

    // Hallazgo 1 (revisión independiente, 2026-10): esta escritura de
    // auditoría NUNCA puede bloquear el teardown de abajo. El docstring de
    // esta función promete "cierra la sesión de inmediato" — si Postgres
    // falla justo aquí (el momento de mayor estrés durante un bootstrap
    // manual), logout/clearAuthDir/teardownRealSocket/releaseSessionOwnership
    // deben ejecutarse de todas formas. El fallo se registra en logs locales.
    try {
      await this.audit('SOFIA_QR_DISCOVERY_SESSION_RAN', 'system', {
        captured,
        valuesSanitized: true,
      });
    } catch (error) {
      this.logger.error(
        `SOFIA_QR_DISCOVERY_SESSION_RAN audit write failed — continuing teardown anyway: ${this.sanitizeErrorMessage(error instanceof Error ? error.message : String(error))}`,
      );
    }

    try {
      await socket.logout();
    } catch {
      // Local credential cleanup below still prevents reuse of the discovery session.
    }
    await this.clearAuthDir();
    await this.teardownRealSocket(true);
    await this.releaseSessionOwnership();
  }

  /**
   * Lectura única del resultado de `WHATSAPP_QR_DISCOVERY_MODE` — se borra
   * de memoria al leerse (o expira solo a los 5 minutos). Nunca aparece en
   * `getStatus()` ni en ningún otro endpoint/reporte.
   *
   * Hallazgo 2 (revisión independiente, 2026-10): este es el único método
   * sensible del servicio que leía la identidad real capturada sin defensa
   * en profundidad de RBAC ni auditoría (CLAUDE.md §4.A auditoría es
   * PERMANENT_SAFETY_INVARIANT; §17 exige audit para accesos a identidad).
   * El controlador ya exige rol+permiso vía decoradores, pero esta
   * verificación explícita + el registro de auditoría quedan aquí también,
   * igual que en connect/disconnect/logout. Nunca se audita el valor crudo
   * (`@lid`/teléfono) — solo que se leyó, quién y si había algo disponible.
   */
  async getDiscoveryResult(actor: AuthUser): Promise<SofiaWhatsappQrDiscoveryResult | { available: false }> {
    this.assertSessionMutationAccess(actor);
    const result = this.discoveryResult;
    this.discoveryResult = null;
    await this.audit('SOFIA_QR_DISCOVERY_RESULT_READ', actor.sub, {
      available: Boolean(result),
      valuesSanitized: true,
    });
    return result ?? { available: false };
  }

  private safePersistedStatus(status?: SofiaWhatsappQrConnectionStatus): SofiaWhatsappQrConnectionStatus {
    if (status === 'FAILED' || status === 'LOGGED_OUT' || status === 'DISABLED') return status;
    return this.defaultStatus();
  }

  private statusReason(input: {
    status: SofiaWhatsappQrConnectionStatus;
    adapterReal: boolean;
    qrAvailable: boolean;
    connected: boolean;
  }) {
    if (input.status === 'DISABLED') return 'QR_GATEWAY_DISABLED';
    if (input.connected) return 'CONNECTED_REAL';
    if (input.adapterReal && input.qrAvailable && input.status === 'QR_READY') return 'BAILEYS_QR_READY';
    if (input.adapterReal && (input.status === 'WAITING_QR' || input.status === 'CONNECTING')) return 'WAITING_FOR_BAILEYS_QR';
    if (input.status === 'FAILED' && this.real.lastErrorCode === 'QR_SESSION_STORAGE_NOT_WRITABLE') {
      return 'QR_SESSION_STORAGE_NOT_WRITABLE';
    }
    if (input.status === 'RECONNECTING') return 'AUTO_RECONNECT_PENDING';
    if (input.status === 'FAILED') return 'REAL_ADAPTER_FAILED';
    if (input.status === 'LOGGED_OUT') return 'LOGGED_OUT';
    if (!input.adapterReal) return 'REAL_ADAPTER_NOT_AVAILABLE';
    return 'QR_NOT_AVAILABLE';
  }

  private operatorMessage(input: {
    status: SofiaWhatsappQrConnectionStatus;
    adapterReal: boolean;
    qrAvailable: boolean;
    connected: boolean;
  }) {
    if (input.status === 'DISABLED') return 'WhatsApp QR está deshabilitado por configuración.';
    if (input.connected) return 'WhatsApp Business conectado en receive-only.';
    if (input.adapterReal && input.qrAvailable && input.status === 'QR_READY') {
      return 'QR real de WhatsApp disponible para escanear.';
    }
    if (input.adapterReal && (input.status === 'WAITING_QR' || input.status === 'CONNECTING')) {
      return 'Esperando QR real de WhatsApp.';
    }
    if (input.status === 'FAILED' && this.real.lastErrorCode === 'QR_SESSION_STORAGE_NOT_WRITABLE') {
      return 'La sesión QR no puede escribirse. Revisa permisos del storage.';
    }
    if (input.status === 'RECONNECTING') return 'Reconectando automáticamente a WhatsApp.';
    if (input.status === 'FAILED') return 'Adapter real falló. Revisa logs backend sanitizados.';
    if (input.status === 'LOGGED_OUT') return 'Sesión cerrada. Genera un nuevo QR real.';
    return 'Adapter real no disponible. No se generó QR de WhatsApp.';
  }

  private sanitizeErrorMessage(message: string | null) {
    if (!message) return null;
    return (redactSensitiveText(message) ?? '')
      .replace(/sk-[A-Za-z0-9_-]+/g, '[REDACTED_SECRET]')
      .replace(/AIza[A-Za-z0-9_-]+/g, '[REDACTED_SECRET]')
      .replace(/\/app\/storage/g, '[REDACTED_STORAGE_PATH]')
      .replace(/\/[^\s]+whatsapp-sessions\/[^\s]+/g, '[REDACTED_SESSION_PATH]')
      .slice(0, 240);
  }

  private resolveMode(
    _state: QrSessionState,
  ): 'disabled' | 'receive_only' | 'supervised' | 'auto_safe' {
    return 'receive_only';
  }

  private sessionName(state?: QrSessionState) {
    return (
      state?.sessionName ||
      this.configService.get<string>('WHATSAPP_QR_SESSION_NAME') ||
      'sofia-main'
    );
  }

  private sessionPathSanitized() {
    const configured =
      this.configService.get<string>('WHATSAPP_QR_SESSION_PATH') || './storage/whatsapp-sessions';
    const withoutAppPrefix = configured.replace(/^\/app\//, '').replace(/^\.\//, '');
    return `${withoutAppPrefix}/${this.configService.get<string>('WHATSAPP_QR_SESSION_NAME') || 'sofia-main'}`;
  }

  private async ensureSessionStorageReady(writeTest: boolean) {
    try {
      const sessionPath = await this.resolveSessionDirectory();
      if (writeTest) {
        const testFile = this.resolveChildPath(
          sessionPath,
          `.write-test-${process.pid}-${Date.now()}`,
        );
        const content = await this.writeReadAndRemoveTestFile(testFile);
        if (content !== 'ok') {
          return { ok: false, error: 'QR_SESSION_STORAGE_WRITE_TEST_FAILED' };
        }
      }
      return { ok: true, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'QR session storage is not writable.';
      return { ok: false, error: message };
    }
  }

  private sessionRootPath(): string {
    const configured =
      this.configService.get<string>('WHATSAPP_QR_SESSION_PATH') || './storage/whatsapp-sessions';
    return path.isAbsolute(configured)
      ? path.normalize(configured)
      : path.resolve(process.cwd(), configured);
  }

  private safeSessionName(): string {
    const sessionName =
      this.configService.get<string>('WHATSAPP_QR_SESSION_NAME') || 'sofia-main';
    if (
      sessionName.length > 80 ||
      sessionName === '.' ||
      sessionName === '..' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sessionName)
    ) {
      throw new Error('QR_SESSION_NAME_INVALID');
    }
    return sessionName;
  }

  private resolveChildPath(root: string, childName: string): string {
    if (!childName || childName === '.' || childName === '..' || path.basename(childName) !== childName) {
      throw new Error('QR_SESSION_PATH_OUTSIDE_ROOT');
    }
    const normalizedRoot = path.resolve(root);
    const candidate = path.resolve(normalizedRoot, childName);
    const relative = path.relative(normalizedRoot, candidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('QR_SESSION_PATH_OUTSIDE_ROOT');
    }
    return candidate;
  }

  private async resolveSessionDirectory(): Promise<string> {
    const configuredRoot = this.sessionRootPath();
    await this.createDirectory(configuredRoot);
    const canonicalRoot = await this.realPath(configuredRoot);
    const sessionDirectory = this.resolveChildPath(canonicalRoot, this.safeSessionName());
    await this.createDirectory(sessionDirectory);
    const canonicalSessionDirectory = await this.realPath(sessionDirectory);
    const relative = path.relative(canonicalRoot, canonicalSessionDirectory);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('QR_SESSION_PATH_OUTSIDE_ROOT');
    }
    return canonicalSessionDirectory;
  }

  private async unlinkSessionEntry(sessionRoot: string, fileName: string): Promise<void> {
    const targetPath = this.resolveChildPath(sessionRoot, fileName);
    // unlink removes a symlink itself and never follows it to an external target.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await fs.unlink(targetPath);
  }

  private async writeReadAndRemoveTestFile(testFile: string): Promise<string> {
    let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
    try {
      // The exclusive create prevents replacing or following an existing entry.
      // 'wx+' (not 'wx'): the handle is read back below to prove the bytes
      // round-trip through the filesystem, and a write-only fd cannot be
      // read from (Node throws EBADF) — this always failed for real before,
      // it just never ran end-to-end until a genuine QR connect attempt did.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      handle = await fs.open(testFile, 'wx+', 0o600);
      await handle.writeFile('ok', 'utf8');
      const content = Buffer.alloc(2);
      const { bytesRead } = await handle.read(content, 0, content.length, 0);
      return content.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle?.close();
      try {
        // testFile is generated internally and resolved inside the canonical session root.
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        await fs.unlink(testFile);
      } catch {
        // The storage readiness result is determined by the primary operation.
      }
    }
  }

  private async createDirectory(directory: string): Promise<void> {
    // Callers provide either the configured root or a child validated by resolveChildPath().
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  }

  private async realPath(directory: string): Promise<string> {
    // Canonicalization is required to reject directory symlink escapes.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return fs.realpath(directory);
  }

  private async readDirectory(directory: string): Promise<string[]> {
    // directory is the canonical session root returned by resolveSessionDirectory().
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return fs.readdir(directory);
  }

  private blockers() {
    return ['REAL_SEND_DISABLED', 'AUTO_SAFE_PRODUCTION_DISABLED', 'DEEPSEEK_REAL_DISABLED'];
  }

  private maskPhone(phone: string) {
    const digits = phone.replace(/\D/g, '');
    if (digits.length <= 4) return digits;
    return `${digits.slice(0, 4)}****${digits.slice(-2)}`;
  }

  private async getSessionState(): Promise<QrSessionState> {
    const setting = await this.prisma.setting.findUnique({
      where: { key: QR_SESSION_SETTING_KEY },
    });
    if (
      !setting ||
      !setting.value ||
      typeof setting.value !== 'object' ||
      Array.isArray(setting.value)
    ) {
      return {
        status: this.defaultStatus(),
        mode: 'receive_only',
        sessionName:
          this.configService.get<string>('WHATSAPP_QR_SESSION_NAME') || 'sofia-main',
      };
    }
    return setting.value as QrSessionState;
  }

  private async saveSessionState(
    state: QrSessionState,
    actorId: string,
    action: string,
  ) {
    await this.prisma.setting.upsert({
      where: { key: QR_SESSION_SETTING_KEY },
      create: {
        key: QR_SESSION_SETTING_KEY,
        value: state as Prisma.InputJsonValue,
        category: 'sofia_whatsapp_qr',
        description: 'Estado sanitizado del WhatsApp QR Gateway de Sofía (8B.2 real adapter)',
      },
      update: {
        value: state as Prisma.InputJsonValue,
        category: 'sofia_whatsapp_qr',
        description: 'Estado sanitizado del WhatsApp QR Gateway de Sofía (8B.2 real adapter)',
      },
    });
    await this.audit(action, actorId, {
      status: state.status,
      mode: state.mode,
      sessionName: state.sessionName,
      adapterReal: Boolean(this.real.socket),
    });
  }

  private async audit(
    action: string,
    actorId: string,
    details: Record<string, unknown>,
  ) {
    await this.auditService.log({
      action,
      module: 'SofiaWhatsappQrGateway',
      entity: 'qr_gateway',
      entityId:
        this.configService.get<string>('WHATSAPP_QR_SESSION_NAME') || 'sofia-main',
      userId: actorId === 'system' ? null : actorId,
      actorType: actorId === 'system' ? 'SYSTEM' : 'USER',
      newValues: details as Prisma.InputJsonValue,
    });
  }
}

export type OfflineBatchGatewayNode = BinaryNode;
export type OfflineBatchGatewaySocket = Pick<WASocket, 'ws' | 'registerSocketEndHandler'>;
