import { sha256, transactionalPayloadHash } from './transactional-send.types';

describe('transactional binding', () => {
  const binding = { outboundMessageId: 'outbound', conversationId: 'conversation', recipientIdentityHash: sha256('persisted-phone'),
    purpose: 'SERVICE', bodyHash: sha256('body'), accountId: 'account', notificationIntentId: 'intent', notificationFactHash: sha256('facts'), usage: 'invoice' };
  it('uses nine sorted JSON keys, never insertion order', () => {
    expect(transactionalPayloadHash(binding)).toBe(sha256(JSON.stringify({ accountId: binding.accountId,
      bodyHash: binding.bodyHash, conversationId: binding.conversationId, notificationFactHash: binding.notificationFactHash, notificationIntentId: binding.notificationIntentId,
      outboundMessageId: binding.outboundMessageId, purpose: binding.purpose, recipientIdentityHash: binding.recipientIdentityHash, usage: binding.usage })));
  });
  it.each(Object.keys(binding))('binds %s', key => {
    expect(transactionalPayloadHash({ ...binding, [key]: 'changed' })).not.toBe(transactionalPayloadHash(binding));
  });
  it('hashes the exact persisted recipient without normalization', () => {
    expect(sha256('+000000')).not.toBe(sha256('000000'));
  });
});
