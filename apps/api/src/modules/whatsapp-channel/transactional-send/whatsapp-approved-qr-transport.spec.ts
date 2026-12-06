import type { ConfigService } from '@nestjs/config';
import type { ModuleRef } from '@nestjs/core';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { AuditService } from '../../audit/audit.service';
import type { WhatsappInboundConsumer } from '../whatsapp-inbound-consumer';
import type { SofiaWhatsappQrGatewayProvider } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.provider';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { assertTransactionalPermit, peekTransactionalPermit, peekGroupTransactionalPermit, type TransactionalSendPermit } from '../transactional-authorization';
import { sha256 } from './transactional-send.types';
import { transactionalPayloadHash } from './transactional-send.types';
import { deterministicNotificationHash } from '../../notifications/domain';

jest.mock('../transactional-authorization', () => ({ ...jest.requireActual('../transactional-authorization'),
  peekTransactionalPermit: jest.fn(), peekGroupTransactionalPermit: jest.fn(), assertTransactionalPermit: jest.fn() }));

function harness() {
  const future = new Date(Date.now() + 60_000);
  const context = { commandId: 'command-1', outboundMessageId: 'outbound-1', usage: 'orderReady', accountId: 'account-1',
    recipientIdentityHash: sha256('+000000000'), bodyHash: sha256('Ready'), payloadHash: 'payload-hash', documentHash: null,
    executionVersion: 4, claimOwnerHash: sha256('owner') };
  const input = { commandId: context.commandId, outboundMessageId: context.outboundMessageId, to: '+000000000', body: 'Ready' };
  const facts = { usage: context.usage };
  const intent = { id: 'intent-1', status: 'COMMAND_PENDING', secureCommandId: context.commandId,
    outboundMessageId: context.outboundMessageId, conversationId: 'conversation-1', channel: 'WHATSAPP', purpose: 'SERVICE',
    factEnvelope: facts, factHash: deterministicNotificationHash(facts), expiresAt: future, consentVersion: 2 };
  context.payloadHash = transactionalPayloadHash({ outboundMessageId: context.outboundMessageId, conversationId: intent.conversationId,
    recipientIdentityHash: context.recipientIdentityHash, purpose: 'SERVICE', bodyHash: context.bodyHash,
    accountId: context.accountId, notificationIntentId: intent.id, notificationFactHash: intent.factHash, usage: context.usage });
  const permit = Object.freeze({}) as TransactionalSendPermit;
  jest.mocked(peekTransactionalPermit).mockReturnValue(context as never);
  jest.mocked(assertTransactionalPermit).mockResolvedValue(context as never);
  const verifiedBinding = { providerAccountId: 'test-account', businessIdentity: 'test-business', sessionOwner: 'test-session' };
  const account = { provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY', externalAccountHash: sha256(verifiedBinding.providerAccountId),
    businessIdentityHash: sha256(verifiedBinding.businessIdentity), sessionOwnerHash: sha256(verifiedBinding.sessionOwner) };
  const approval = { id: 'approval-1', status: 'APPROVED', revokedAt: null, expiresAt: future, payloadHash: context.payloadHash,
    expectedVersion: '3', targetId: context.outboundMessageId, targetType: 'WhatsappOutboundMessage', source: 'notifications' };
  const command = { commandType: 'WHATSAPP_SEND_TRANSACTIONAL', status: 'EXECUTING', targetId: context.outboundMessageId,
    payloadHash: context.payloadHash, expectedVersion: '3', expiresAt: future, leaseExpiresAt: future,
    version: context.executionVersion, claimOwnerHash: context.claimOwnerHash, targetType: approval.targetType, source: approval.source,
    attempts: [{ outcome: 'CLAIMED', finishedAt: null, leaseExpiresAt: future, claimOwnerHash: context.claimOwnerHash, approval }] };
  const outbound = { id: context.outboundMessageId, accountId: context.accountId, secureCommandId: context.commandId,
    recipientIdentityHash: context.recipientIdentityHash, body: input.body, conversation: { phone: input.to, handoffVersion: 3, customerId: 'customer-1' },
    mediaUrl: null, purpose: 'SERVICE', provider: 'qr_gateway', unknownResult: false, providerMessageId: null, sentAt: null,
    status: 'APPROVAL_PENDING', account, secureCommand: { id: context.commandId, ...command },
    notificationIntent: intent, conversationId: intent.conversationId };
  const settings = [ { key: 'whatsapp.channel.v1', value: { schemaVersion: 1, revision: 1, enabled: true, paused: false } },
    { key: 'whatsapp.control-plane.v1', value: { schemaVersion: 1, revision: 1,
      requested: { invoice: true, paymentReceipt: true, orderReady: true, deliveryDispatch: true, cashClose: true, sofia: false } } } ];
  const prisma = { whatsappOutboundMessage: { findUnique: jest.fn().mockResolvedValue(outbound) },
    whatsappProviderAccount: { findUnique: jest.fn().mockResolvedValue({ id: context.accountId, ...account }) },
    setting: { findMany: jest.fn().mockResolvedValue(settings) },
    $queryRaw: jest.fn().mockResolvedValue([{ id: approval.id }]),
    $transaction: jest.fn() };
  prisma.$transaction.mockImplementation(async callback => callback(prisma));
  const documents = { assertCurrentForIntent: jest.fn().mockResolvedValue(undefined) };
  const policy = { assertExecutionState: jest.fn().mockResolvedValue(undefined) };
  const modules = { get: jest.fn().mockImplementation((provider: { name: string }) =>
    provider.name === 'WhatsappTransactionalDocumentService' ? documents : policy) };
  const service = new SofiaWhatsappQrGatewayService(prisma as unknown as PrismaService, {} as AuditService,
    {} as ConfigService, {} as WhatsappInboundConsumer, {} as SofiaWhatsappQrGatewayProvider, modules as unknown as ModuleRef);
  const socket = { sendMessage: jest.fn().mockResolvedValue({ key: { id: 'provider-id' } }) };
  const lease = { sessionName: 'test-session', ownerHash: 'owner-hash', fencingToken: 7, leaseExpiresAt: future.toISOString() };
  const internals = service as unknown as {
    intentionalShutdown: boolean; activeLease: typeof lease;
    real: { socket: typeof socket | null; verifiedBinding: typeof verifiedBinding; connectionStatus: string };
    ownership: { runFenced: jest.Mock; assertCurrent: jest.Mock };
    getQrRuntimeGate(): Promise<{ allowed: boolean }>;
    connectedAccountBinding(): { ok: true; value: typeof verifiedBinding };
  };
  internals.activeLease = lease;
  Object.assign(internals.real, { socket, verifiedBinding, connectionStatus: 'CONNECTED' });
  internals.ownership.runFenced = jest.fn(async (_lease, operation) => ({ lease, result: await operation() }));
  internals.ownership.assertCurrent = jest.fn().mockResolvedValue(undefined);
  jest.spyOn(internals, 'getQrRuntimeGate').mockResolvedValue({ allowed: true });
  jest.spyOn(internals, 'connectedAccountBinding').mockReturnValue({ ok: true, value: verifiedBinding });
  const execute = () => service.sendApproved(input, permit);
  return { service, internals, execute, input, context, permit, socket, outbound, account, command: outbound.secureCommand, approval, settings, prisma, intent, documents, modules, policy };
}

describe('approved QR transport (mock socket only)', () => {
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('checks proof inside owner fence and invokes only the bound socket', async () => {
    const h = harness();
    await expect(h.execute()).resolves.toMatchObject({ code: 'WHATSAPP_SENT', providerMessageId: 'provider-id', unknownResult: false, retryable: false });
    expect(h.internals.ownership.runFenced).toHaveBeenCalledTimes(1);
    expect(assertTransactionalPermit).toHaveBeenCalledWith(h.permit, { commandId: h.input.commandId,
      outboundMessageId: h.input.outboundMessageId, recipientIdentityHash: h.context.recipientIdentityHash,
      bodyHash: h.context.bodyHash, documentHash: null });
    expect(h.socket.sendMessage).toHaveBeenCalledWith('000000000@s.whatsapp.net', { text: 'Ready' });
  });
  it('rejects forged proof before querying trusted state', async () => {
    const h = harness(); jest.mocked(peekTransactionalPermit).mockImplementation(() => { throw new Error('TRANSACTIONAL_PERMIT_INVALID'); });
    await expect(h.execute()).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    expect(h.prisma.whatsappOutboundMessage.findUnique).not.toHaveBeenCalled();
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it('snapshots all caller fields and document bytes before awaiting gates', async () => {
    const h = harness(); const bytes = Buffer.from('%PDF-test');
    const input = { ...h.input, document: { bytes, fileName: 'receipt.pdf', sha256: sha256(bytes) } };
    const originalHash = input.document.sha256;
    h.prisma.setting.findMany.mockImplementation(async () => {
      Object.assign(input, { commandId: 'forged-command', outboundMessageId: 'forged-outbound', to: '+000000001', body: 'forged-body' });
      input.document.bytes.fill(0); input.document.fileName = 'forged.pdf'; input.document.sha256 = sha256('forged');
      return h.settings;
    });
    await expect(h.service.sendApproved(input, h.permit)).resolves.toMatchObject({ code: 'WHATSAPP_SENT' });
    expect(assertTransactionalPermit).toHaveBeenCalledWith(h.permit, expect.objectContaining({ commandId: 'command-1', documentHash: originalHash }));
    expect(h.socket.sendMessage).toHaveBeenCalledWith('000000000@s.whatsapp.net', {
      document: Buffer.from('%PDF-test'), caption: 'Ready', fileName: 'receipt.pdf', mimetype: 'application/pdf' });
  });
  it('locks approval before command before reading outbound authority', async () => {
    const h = harness(); await h.execute();
    expect(h.prisma.$queryRaw.mock.calls[0]![0].join('')).toContain('FOR UPDATE OF a');
    expect(h.prisma.$queryRaw.mock.calls[1]![0].join('')).toContain('sofia_commands');
    expect(h.prisma.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(h.prisma.whatsappOutboundMessage.findUnique.mock.invocationCallOrder[0]!);
  });
  it.each(['revocation', 'reclaim'] as const)('blocks competing %s that commits before row locks are acquired', async kind => {
    const h = harness(); h.prisma.$queryRaw.mockImplementationOnce(async () => {
      if (kind === 'revocation') h.approval.status = 'REVOKED';
      else h.command.claimOwnerHash = 'new-owner';
      return [{ id: h.approval.id }];
    });
    await expect(h.execute()).rejects.toThrow('WHATSAPP_APPROVED_BINDING_INVALID');
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['owner', 'version', 'both'] as const)('rejects a coherent replacement claim changing %s before locks', async kind => {
    const h = harness(); h.prisma.$queryRaw.mockImplementationOnce(async () => {
      if (kind !== 'version') {
        h.command.claimOwnerHash = sha256('replacement-owner');
        h.command.attempts[0]!.claimOwnerHash = h.command.claimOwnerHash;
      }
      if (kind !== 'owner') h.command.version++;
      return [{ id: h.approval.id }];
    });
    await expect(h.execute()).rejects.toThrow('WHATSAPP_APPROVED_BINDING_INVALID');
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it('holds row lock transaction through provider outcome and maps commit failure to unknown', async () => {
    const h = harness(); const order: string[] = [];
    h.prisma.$transaction.mockImplementation(async callback => {
      order.push('tx-start'); await callback(h.prisma); order.push('commit-failed'); throw new Error('commit');
    });
    h.socket.sendMessage.mockImplementation(async () => { order.push('provider'); return { key: { id: 'provider-id' } }; });
    await expect(h.execute()).resolves.toMatchObject({ unknownResult: true, retryable: false });
    expect(order).toEqual(['tx-start', 'provider', 'commit-failed']);
  });
  it('resolves the canonical source authority lazily and validates inside the locked transaction', async () => {
    const h = harness(); await h.execute();
    expect(h.modules.get).toHaveBeenCalledWith(expect.any(Function), { strict: false });
    expect(h.documents.assertCurrentForIntent).toHaveBeenCalledWith(h.intent, h.prisma);
    expect(h.prisma.$queryRaw.mock.invocationCallOrder[3]!).toBeLessThan(h.documents.assertCurrentForIntent.mock.invocationCallOrder[0]!);
    expect(h.documents.assertCurrentForIntent.mock.invocationCallOrder[0]!).toBeLessThan(jest.mocked(assertTransactionalPermit).mock.invocationCallOrder[0]!);
  });
  it('revalidates execution policy in the same transaction after source locks and before permit', async () => {
    const h = harness(); await h.execute();
    expect(h.policy.assertExecutionState).toHaveBeenCalledWith({ conversationId: h.outbound.conversationId,
      customerId: h.outbound.conversation.customerId, usage: h.context.usage,
      consentVersion: h.intent.consentVersion, handoffVersion: h.outbound.conversation.handoffVersion }, h.prisma);
    expect(h.documents.assertCurrentForIntent.mock.invocationCallOrder[0]!).toBeLessThan(h.policy.assertExecutionState.mock.invocationCallOrder[0]!);
    expect(h.policy.assertExecutionState.mock.invocationCallOrder[0]!).toBeLessThan(jest.mocked(assertTransactionalPermit).mock.invocationCallOrder[0]!);
    expect(h.prisma.$queryRaw.mock.calls[4]![0].join('')).toContain('whatsapp_provider_accounts');
    expect(h.prisma.$queryRaw.mock.calls[4]![0].join('')).toContain('FOR SHARE NOWAIT');
  });
  it.each(['channel-paused', 'usage-disabled', 'customer-opted-out', 'consent-revoked', 'human-handoff', 'version-changed', 'lock-busy'] as const)('blocks final policy race %s before consuming permit', async race => {
    const h = harness(); h.policy.assertExecutionState.mockRejectedValue(new Error(`EXECUTION_${race}`));
    await expect(h.execute()).rejects.toThrow(`EXECUTION_${race}`);
    expect(assertTransactionalPermit).not.toHaveBeenCalled(); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['missing', 'no-contract'])('blocks missing final policy authority %s', async kind => {
    const h = harness(); h.modules.get.mockImplementation((provider: { name: string }) =>
      provider.name === 'WhatsappTransactionalDocumentService' ? h.documents : kind === 'missing' ? undefined : {});
    await expect(h.execute()).rejects.toThrow('WHATSAPP_EXECUTION_STATE_AUTHORITY_UNAVAILABLE');
    expect(assertTransactionalPermit).not.toHaveBeenCalled(); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['sale-reopened', 'delivery-edited', 'ready-reverted', 'delivery-cancelled'] as const)('rejects canonical %s committed after render and before source lock', async change => {
    const h = harness(); h.documents.assertCurrentForIntent.mockRejectedValue(new Error(`CANONICAL_${change}`));
    await expect(h.execute()).rejects.toThrow(`CANONICAL_${change}`);
    expect(assertTransactionalPermit).not.toHaveBeenCalled();
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['missing', 'no-contract', 'lookup-error'] as const)('fails closed for canonical service %s', async reason => {
    const h = harness();
    if (reason === 'missing') h.modules.get.mockReturnValue(undefined as never);
    if (reason === 'no-contract') h.modules.get.mockReturnValue({} as never);
    if (reason === 'lookup-error') h.modules.get.mockImplementation(() => { throw new Error('authority unavailable'); });
    await expect(h.execute()).rejects.toThrow(); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it('retains the source lock boundary until the socket attempt settles', async () => {
    const h = harness(); const order: string[] = [];
    let sourceLocked = false;
    h.prisma.$transaction.mockImplementation(async callback => {
      const result = await callback(h.prisma); sourceLocked = false; order.push('source-release'); return result;
    });
    h.documents.assertCurrentForIntent.mockImplementation(async () => { sourceLocked = true; order.push('source-lock'); });
    h.socket.sendMessage.mockImplementation(async () => {
      expect(sourceLocked).toBe(true); order.push('provider'); return { key: { id: 'provider-id' } };
    });
    await expect(h.execute()).resolves.toMatchObject({ code: 'WHATSAPP_SENT' });
    expect(order).toEqual(['source-lock', 'provider', 'source-release']);
  });
  it.each(['externalAccountHash', 'businessIdentityHash', 'sessionOwnerHash', 'status'] as const)('blocks account %s mismatch', async key => {
    const h = harness(); h.account[key] = 'changed';
    await expect(h.execute()).rejects.toThrow('WHATSAPP_APPROVED_BINDING_INVALID'); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['approval', 'lease', 'handoff', 'recipient', 'body', 'outbound'] as const)('rechecks %s binding before I/O', async kind => {
    const h = harness();
    if (kind === 'approval') h.approval.status = 'REVOKED';
    if (kind === 'lease') h.command.leaseExpiresAt = new Date(0);
    if (kind === 'handoff') h.outbound.conversation.handoffVersion++;
    if (kind === 'recipient') h.outbound.conversation.phone = '+000000001';
    if (kind === 'body') h.outbound.body = 'changed';
    if (kind === 'outbound') h.outbound.status = 'CANCELLED';
    await expect(h.execute()).rejects.toThrow('WHATSAPP_APPROVED_BINDING_INVALID'); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['channel', 'requested'] as const)('rechecks %s at transport boundary', async gate => {
    const h = harness();
    if (gate === 'channel') Object.assign(h.settings[0]!.value, { paused: true });
    else h.settings[1]!.value.requested!.orderReady = false;
    await expect(h.execute()).rejects.toThrow('WHATSAPP_TRANSACTIONAL_CHANNEL_BLOCKED'); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['cancelled', 'facts', 'binding'] as const)('blocks intent %s after handler validation', async kind => {
    const h = harness();
    if (kind === 'cancelled') h.intent.status = 'CANCELLED';
    if (kind === 'facts') h.intent.factHash = sha256('changed-facts');
    if (kind === 'binding') h.intent.secureCommandId = 'other-command';
    await expect(h.execute()).rejects.toThrow('WHATSAPP_APPROVED_INTENT_INVALID');
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['epoch', 'shutdown', 'socket', 'fence', 'lease-expired', 'approval-expired', 'attempt-expired', 'intent-expired'] as const)('blocks late %s invalidation during final proof check', async kind => {
    const h = harness(); jest.mocked(assertTransactionalPermit).mockImplementation(async () => {
      if (kind === 'epoch') throw new Error('TRANSACTIONAL_EPOCH_CHANGED');
      if (kind === 'shutdown') h.internals.intentionalShutdown = true;
      if (kind === 'socket') h.internals.real.socket = null;
      if (kind === 'fence') h.internals.activeLease.fencingToken++;
      if (kind === 'lease-expired') h.command.leaseExpiresAt = new Date(0);
      if (kind === 'approval-expired') h.approval.expiresAt = new Date(0);
      if (kind === 'attempt-expired') h.command.attempts[0]!.leaseExpiresAt = new Date(0);
      if (kind === 'intent-expired') h.intent.expiresAt = new Date(0);
      return h.context as never;
    });
    await expect(h.execute()).rejects.toThrow(); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it('does not claim success when owner fence skips the operation', async () => {
    const h = harness(); h.internals.intentionalShutdown = true;
    await expect(h.execute()).rejects.toThrow('WHATSAPP_APPROVED_SOCKET_UNAVAILABLE'); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['provider', 'missing-id', 'fence-commit'] as const)('returns nonretryable UNKNOWN_RESULT after %s ambiguity', async kind => {
    const h = harness();
    if (kind === 'provider') h.socket.sendMessage.mockRejectedValue(new Error('private provider detail'));
    if (kind === 'missing-id') h.socket.sendMessage.mockResolvedValue({ key: {} } as never);
    if (kind === 'fence-commit') h.internals.ownership.runFenced.mockImplementation(async (_lease, operation) => { await operation(); throw new Error('commit failed'); });
    await expect(h.execute()).resolves.toEqual({ code: 'WHATSAPP_UNKNOWN_RESULT', providerMessageId: null,
      acceptedAt: null, retryable: false, unknownResult: true });
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });
  it('times out without retry even if the socket later settles', async () => {
    jest.useFakeTimers(); const h = harness(); h.socket.sendMessage.mockImplementation(() => new Promise(() => {}));
    const pending = h.execute(); await jest.advanceTimersByTimeAsync(15_001);
    await expect(pending).resolves.toMatchObject({ code: 'WHATSAPP_UNKNOWN_RESULT', retryable: false });
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });
  it('binds copied private PDF bytes to proof and never fetches URLs', async () => {
    const h = harness(); const bytes = Buffer.from('%PDF-test');
    const document = { bytes, fileName: 'receipt.pdf', sha256: sha256(bytes) };
    await expect(h.service.sendApproved({ ...h.input, document }, h.permit)).resolves.toMatchObject({ code: 'WHATSAPP_SENT' });
    expect(assertTransactionalPermit).toHaveBeenCalledWith(h.permit, expect.objectContaining({ documentHash: document.sha256 }));
    expect(h.socket.sendMessage.mock.calls[0]![1].document).not.toBe(bytes);
  });
  it('rejects corrupt document bytes before I/O', async () => {
    const h = harness(); await expect(h.service.sendApproved({ ...h.input,
      document: { bytes: Buffer.from('%PDF-test'), fileName: 'receipt.pdf', sha256: sha256('different') } }, h.permit))
      .rejects.toThrow('WHATSAPP_APPROVED_DOCUMENT_INVALID'); expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });

  it('reads only the verified internal account ID without connect or lease renewal', async () => {
    const h = harness();
    await expect(h.service.getVerifiedTransactionalAccountId()).resolves.toBe('account-1');
    expect(h.internals.ownership.assertCurrent).toHaveBeenCalledTimes(2);
    expect(h.internals.ownership.runFenced).not.toHaveBeenCalled();
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['paused', 'disconnected', 'owner-lost', 'account-mismatch'] as const)('account inspector fails closed for %s', async reason => {
    const h = harness();
    if (reason === 'paused') jest.spyOn(h.internals, 'getQrRuntimeGate').mockResolvedValue({ allowed: false });
    if (reason === 'disconnected') h.internals.real.connectionStatus = 'DISCONNECTED';
    if (reason === 'owner-lost') h.internals.ownership.assertCurrent.mockRejectedValue(new Error('lost'));
    if (reason === 'account-mismatch') h.prisma.whatsappProviderAccount.findUnique.mockResolvedValue({ ...h.account, id: 'other', businessIdentityHash: 'wrong' });
    await expect(h.service.getVerifiedTransactionalAccountId()).resolves.toBeNull();
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
});


import { cashCloseGroupCommandPayload, CASH_CLOSE_GROUP_AGGREGATE, CASH_CLOSE_GROUP_SCOPE, CASH_CLOSE_GROUP_TARGET } from './whatsapp-cash-close-group.contract';
import { CASH_CLOSE_GROUP_BODY } from '../transactional-documents/whatsapp-cash-close-source.service';
import { CommandRedactionService } from '../../secure-command/command-redaction.service';
import type { NotificationIntent } from '@prisma/client';

function groupHarness() {
  const h=harness(); const groupJid='120363000111222@g.us'; const groupHash=sha256(groupJid);
  const document={bytes:Buffer.from('%PDF-fixture'),fileName:'cierre-fixture.pdf',sha256:sha256('%PDF-fixture')};
  const selection={revision:1,groupHash,accountHash:h.account.externalAccountHash};
  const facts={schemaVersion:1,usage:'cashClose',source:{cashSessionId:'fixture',snapshotId:'cash-close-fixture',snapshotHash:sha256('snapshot'),closedAt:new Date().toISOString()},selection,accountId:h.context.accountId,body:CASH_CLOSE_GROUP_BODY};
  const intent={id:'group-intent',aggregateType:CASH_CLOSE_GROUP_AGGREGATE,aggregateId:'fixture',aggregateVersion:1,eventType:'CASH_CLOSE',sourceEventId:'cash-close:fixture',channel:'WHATSAPP',purpose:'SERVICE',policyOutcome:'ALLOWED',customerId:null,conversationId:null,outboundMessageId:null,consentVersion:null,handoffVersion:null,status:'COMMAND_PENDING',secureCommandId:h.context.commandId,expiresAt:h.intent.expiresAt,factEnvelope:facts,factHash:deterministicNotificationHash(facts),version:1};
  const payloadHash=new CommandRedactionService().payloadHash(cashCloseGroupCommandPayload(intent as unknown as NotificationIntent));
  const context={...h.context,outboundMessageId:intent.id,usage:'cashClose',recipientIdentityHash:groupHash,bodyHash:sha256(CASH_CLOSE_GROUP_BODY),documentHash:document.sha256,payloadHash};
  const approval={...h.approval,targetId:intent.id,targetType:CASH_CLOSE_GROUP_TARGET,source:'notification_outbox',expectedVersion:'1',payloadHash,grantedAt:new Date(),approverActorId:'owner-approver'};
  const command={...h.command,scope:CASH_CLOSE_GROUP_SCOPE,targetId:intent.id,targetType:CASH_CLOSE_GROUP_TARGET,source:'notification_outbox',actorId:'notification-outbox',actorType:'SYSTEM',expectedVersion:'1',payloadHash,attempts:[{...h.command.attempts[0],approval}]};
  const source={assertCurrent:jest.fn().mockResolvedValue(undefined)};
  const groups={assertSelectionForTransport:jest.fn().mockResolvedValue({groupJid,groupHash})};
  const audit={log:jest.fn().mockResolvedValue(undefined)};
  const updateMany=jest.fn().mockImplementation(async ({data})=>{intent.status=data.status;return {count:1};});
  Object.assign(h.prisma,{notificationIntent:{findUnique:jest.fn().mockResolvedValue(intent),updateMany},sofiaCommand:{findUnique:jest.fn().mockResolvedValue(command)}});
  h.prisma.$queryRaw.mockImplementation(async (sql:TemplateStringsArray)=>sql.join('').includes('FROM settings')?[{key:'whatsapp.channel.v1'},{key:'whatsapp.control-plane.v1'}]:[{id:approval.id}]);
  h.modules.get.mockImplementation((provider:{name:string})=> (provider.name==='WhatsappCashCloseSourceService'?source:groups) as never);
  Object.assign(h.service,{auditService:audit});
  jest.mocked(peekGroupTransactionalPermit).mockReturnValue(context as never);
  jest.mocked(assertTransactionalPermit).mockResolvedValue(context as never);
  const input={commandId:context.commandId,intentId:intent.id,groupHash,document};
  return {...h,execute:()=>h.service.sendApprovedCashClose(input,h.permit),groupJid,groupHash,document,selection,facts,intent,command,approval,source,groups,audit,updateMany,context};
}

describe('approved cash close group transport (mock socket only)',()=>{
  beforeEach(()=>jest.clearAllMocks());
  afterEach(()=>jest.restoreAllMocks());
  it('sends only the canonical document to the locked verified group',async()=>{
    const h=groupHarness();await expect(h.execute()).resolves.toMatchObject({code:'WHATSAPP_SENT',retryable:false});
    expect(h.source.assertCurrent).toHaveBeenCalledWith(h.facts.source,h.prisma);
    expect(h.groups.assertSelectionForTransport).toHaveBeenCalledWith(h.selection,h.prisma);
    expect(h.socket.sendMessage).toHaveBeenCalledWith(h.groupJid,{document:h.document.bytes,fileName:h.document.fileName,mimetype:'application/pdf',caption:CASH_CLOSE_GROUP_BODY});
    expect(h.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'DISPATCHED'})}));
    await expect(h.execute()).rejects.toThrow();expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });
  it.each(['revoked','wrong-group','membership','source','tamper','grant','claim','pause','fence'] as const)('rejects %s before network effect',async kind=>{
    const h=groupHarness();
    if(kind==='revoked')h.approval.status='REVOKED';
    if(kind==='wrong-group')h.groups.assertSelectionForTransport.mockResolvedValue({groupJid:'120363999999999@g.us',groupHash:h.groupHash});
    if(kind==='membership')h.groups.assertSelectionForTransport.mockRejectedValue(Error('membership lost'));
    if(kind==='source')h.source.assertCurrent.mockRejectedValue(Error('source changed'));
    if(kind==='tamper')h.facts.selection.revision++;
    if(kind==='grant')jest.mocked(peekGroupTransactionalPermit).mockImplementation(()=>{throw Error('invalid grant');});
    if(kind==='claim')h.command.claimOwnerHash='changed';
    if(kind==='pause')Object.assign(h.settings[0]!.value,{paused:true});
    if(kind==='fence')jest.mocked(assertTransactionalPermit).mockImplementation(async()=>{h.internals.activeLease.fencingToken++;return h.context as never;});
    await expect(h.execute()).rejects.toThrow();expect(h.socket.sendMessage).not.toHaveBeenCalled();
  });
  it.each(['provider','commit','missing-id'] as const)('keeps %s ambiguity nonretryable',async kind=>{
    const h=groupHarness();
    if(kind==='provider')h.socket.sendMessage.mockRejectedValue(Error('provider unavailable'));
    if(kind==='missing-id')h.socket.sendMessage.mockResolvedValue({key:{}} as never);
    if(kind==='commit')h.prisma.$transaction.mockImplementation(async callback=>{await callback(h.prisma);throw Error('commit failed');});
    await expect(h.execute()).resolves.toMatchObject({code:'WHATSAPP_UNKNOWN_RESULT',retryable:false,unknownResult:true});
    expect(h.socket.sendMessage).toHaveBeenCalledTimes(1);
  });
});
