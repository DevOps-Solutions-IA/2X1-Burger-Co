import { UnknownCommandResultError } from '../../secure-command/secure-command.errors';
import type { CommandRecord } from '../../secure-command/secure-command.types';
import { deterministicNotificationHash } from '../../notifications/domain';
import { sha256, transactionalPayloadHash } from './transactional-send.types';
import { WhatsappTransactionalCommandHandler } from './whatsapp-transactional-command.handler';

function harness() {
  const future = new Date(Date.now() + 60_000);
  const facts = { conversationId: 'conversation-1', accountId: 'account-1', recipientIdentityHash: sha256('+000000000'),
    body: 'Ready', bodyHash: sha256('Ready'), expectedConversationVersion: 3, usage: 'orderReady' };
  const payloadHash = transactionalPayloadHash({ outboundMessageId: 'outbound-1', conversationId: facts.conversationId,
    accountId: facts.accountId, recipientIdentityHash: facts.recipientIdentityHash, purpose: 'SERVICE',
    bodyHash: facts.bodyHash, notificationIntentId: 'intent-1', notificationFactHash: deterministicNotificationHash(facts), usage: facts.usage });
  const command = { id: 'command-1', commandType: 'WHATSAPP_SEND_TRANSACTIONAL', status: 'EXECUTING', version: 4,
    claimOwnerHash: sha256('owner'), leaseExpiresAt: future, expiresAt: future, targetId: 'outbound-1',
    targetType: 'WhatsappOutboundMessage', payloadHash, expectedVersion: '3', source: 'notifications',
    actorId: 'requester-1', actorType: 'USER', policyHash: 'policy-hash', releaseVersion: 'release-1', correlationId: null };
  const approval = { commandId: command.id, approverActorId: 'approver-1', status: 'APPROVED', revokedAt: null,
    expiresAt: future, grantedAt: new Date(Date.now() - 1000), payloadHash, expectedVersion: '3',
    targetId: command.targetId, targetType: command.targetType, source: command.source };
  const attempt = { outcome: 'CLAIMED', finishedAt: null, claimOwnerHash: command.claimOwnerHash, leaseExpiresAt: future, approval };
  const conversation = { phone: '+000000000', customerId: 'customer-1', handoffVersion: 3,
    provider: 'qr_gateway', sofiaEnabled: false, humanStatus: 'SOFIA_PAUSED' };
  const outbound = { id: 'outbound-1', conversationId: facts.conversationId, accountId: facts.accountId,
    recipientIdentityHash: facts.recipientIdentityHash, purpose: 'SERVICE', provider: 'qr_gateway',
    status: 'APPROVAL_PENDING', mediaUrl: null, body: facts.body, secureCommandId: command.id,
    unknownResult: false, sentAt: null, providerMessageId: null,
    account: { provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' }, conversation };
  const intent = { id: 'intent-1', secureCommandId: command.id, outboundMessageId: outbound.id,
    conversationId: outbound.conversationId, customerId: conversation.customerId, channel: 'WHATSAPP', purpose: 'SERVICE',
    eventType: 'READY_FOR_PICKUP', status: 'COMMAND_PENDING', factEnvelope: facts, factHash: deterministicNotificationHash(facts),
    consentVersion: 2, handoffVersion: 3, expiresAt: future };
  const stored = { ...command, attempts: [attempt], notificationIntent: intent, whatsappOutboundMessage: outbound };
  const settings = [ { key: 'whatsapp.channel.v1', value: { schemaVersion: 1, revision: 1, enabled: true, paused: false } },
    { key: 'whatsapp.control-plane.v1', value: { schemaVersion: 1, revision: 1,
      requested: { invoice: true, paymentReceipt: true, orderReady: true, deliveryDispatch: true, cashClose: true, sofia: false } } } ];
  const tx = { whatsappOutboundMessage: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
  const prisma = { sofiaCommand: { findUnique: jest.fn().mockImplementation(async () => stored) },
    setting: { findMany: jest.fn().mockImplementation(async () => settings) },
    $transaction: jest.fn(async callback => callback(tx)) };
  const audit = { log: jest.fn().mockResolvedValue({}) };
  const qr = { sendApproved: jest.fn().mockResolvedValue({ code: 'WHATSAPP_SENT', providerMessageId: 'provider-1',
    acceptedAt: new Date(), unknownResult: false, retryable: false }) };
  const policy = { evaluate: jest.fn().mockResolvedValue({ allowed: true, reasonCode: 'ALLOWED', consentVersion: 2, handoffVersion: 3 }) };
  const permit = Object.freeze({});
  const auth = { runOnce: jest.fn(async (_context, callback) => callback(permit)) };
  const documents = { generateForIntent: jest.fn().mockResolvedValue(null) };
  const service = new WhatsappTransactionalCommandHandler(prisma as never, audit as never, qr as never,
    policy as never, auth as never, documents as never);
  const execute = () => service.execute(command as unknown as CommandRecord);
  return { execute, command, stored, approval, attempt, outbound, intent, facts, conversation, prisma, settings,
    audit, qr, policy, auth, documents, tx, permit };
}

describe('WhatsappTransactionalCommandHandler (no DB/network)', () => {
  it('uses trusted persisted rows and approved transport even when Sofia is paused', async () => {
    const h = harness();
    await expect(h.execute()).resolves.toMatchObject({ resultCode: 'WHATSAPP_SENT', domainReferenceIds: ['outbound-1', 'intent-1'] });
    expect(h.qr.sendApproved).toHaveBeenCalledWith({ commandId: 'command-1', outboundMessageId: 'outbound-1', to: h.conversation.phone, body: 'Ready' }, h.permit);
    expect(h.auth.runOnce.mock.calls[0]![0]).toMatchObject({ usage: 'orderReady', payloadHash: h.command.payloadHash,
      executionVersion: h.command.version, claimOwnerHash: h.command.claimOwnerHash });
    expect(h.tx.whatsappOutboundMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'SENT', nextRetryAt: null }) }));
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'WHATSAPP_TRANSACTIONAL_RESULT' }), h.tx);
  });
  it.each(['SOFIA_SEND_WHATSAPP', 'SOFIA_CUSTOMER_AUTO_RESPONSE', 'unknown'])('rejects command type %s', async type => {
    const h = harness(); h.command.commandType = type;
    await expect(h.execute()).rejects.toThrow('WHATSAPP_TRANSACTIONAL_COMMAND_INVALID');
    expect(h.qr.sendApproved).not.toHaveBeenCalled();
  });
  it.each(['payloadHash', 'targetId', 'claimOwnerHash', 'policyHash', 'releaseVersion'] as const)('rejects caller forged %s', async key => {
    const h = harness(); h.command[key] = 'forged';
    await expect(h.execute()).rejects.toThrow('WHATSAPP_TRANSACTIONAL_LEASE_INVALID');
    expect(h.auth.runOnce).not.toHaveBeenCalled();
  });
  it.each(['lease', 'approval', 'revoked', 'outbound', 'intent', 'binding', 'handoff', 'customer', 'media', 'unknown'] as const)('rejects %s authority mismatch', async kind => {
    const h = harness();
    if (kind === 'lease') h.stored.leaseExpiresAt = new Date(0);
    if (kind === 'approval') h.approval.payloadHash = 'changed';
    if (kind === 'revoked') h.approval.status = 'REVOKED';
    if (kind === 'outbound') h.outbound.secureCommandId = 'other';
    if (kind === 'intent') h.intent.outboundMessageId = 'other';
    if (kind === 'binding') h.outbound.recipientIdentityHash = sha256('another');
    if (kind === 'handoff') h.conversation.handoffVersion++;
    if (kind === 'customer') h.intent.customerId = 'other';
    if (kind === 'media') Object.assign(h.outbound, { mediaUrl: 'https://invalid.test/private' });
    if (kind === 'unknown') h.outbound.unknownResult = true;
    await expect(h.execute()).rejects.toThrow();
    expect(h.qr.sendApproved).not.toHaveBeenCalled();
  });
  it('rejects facts tampering, including usage/event mismatch with a fresh hash', async () => {
    const h = harness(); h.facts.usage = 'invoice'; h.intent.factHash = deterministicNotificationHash(h.facts);
    await expect(h.execute()).rejects.toThrow('WHATSAPP_TRANSACTIONAL_BINDING_INVALID');
  });
  it('rechecks cancellation after authorization and before transport', async () => {
    const h = harness(); h.auth.runOnce.mockImplementation(async (_ctx, callback) => { h.intent.status = 'CANCELLED'; return callback(h.permit); });
    await expect(h.execute()).rejects.toThrow('WHATSAPP_TRANSACTIONAL_INTENT_INVALID');
    expect(h.qr.sendApproved).not.toHaveBeenCalled();
  });
  it.each(['channel', 'requested', 'policy', 'version'] as const)('rechecks %s before transport', async kind => {
    const h = harness(); h.auth.runOnce.mockImplementation(async (_ctx, callback) => {
      if (kind === 'channel') Object.assign(h.settings[0]!.value, { paused: true });
      if (kind === 'requested') h.settings[1]!.value.requested!.orderReady = false;
      if (kind === 'policy') h.policy.evaluate.mockResolvedValue({ allowed: false } as never);
      if (kind === 'version') h.policy.evaluate.mockResolvedValue({ allowed: true, handoffVersion: 4, consentVersion: 2 } as never);
      return callback(h.permit);
    });
    await expect(h.execute()).rejects.toThrow(); expect(h.qr.sendApproved).not.toHaveBeenCalled();
  });
  it('persists unknown result and throws the engine non-retryable error', async () => {
    const h = harness(); h.qr.sendApproved.mockResolvedValue({ code: 'WHATSAPP_UNKNOWN_RESULT', providerMessageId: null,
      acceptedAt: null, unknownResult: true, retryable: false } as never);
    await expect(h.execute()).rejects.toBeInstanceOf(UnknownCommandResultError);
    expect(h.tx.whatsappOutboundMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'UNKNOWN_RESULT', unknownResult: true, nextRetryAt: null }) }));
    expect(h.qr.sendApproved).toHaveBeenCalledTimes(1);
  });
  it.each(['persistence', 'audit'])('does not retry acceptance after %s failure', async failure => {
    const h = harness();
    if (failure === 'persistence') h.tx.whatsappOutboundMessage.updateMany.mockRejectedValue(new Error('private database detail'));
    else h.audit.log.mockRejectedValue(new Error('private audit detail'));
    await expect(h.execute()).rejects.toThrow('WHATSAPP_RESULT_PERSISTENCE_UNKNOWN');
    expect(h.qr.sendApproved).toHaveBeenCalledTimes(1);
  });
});
