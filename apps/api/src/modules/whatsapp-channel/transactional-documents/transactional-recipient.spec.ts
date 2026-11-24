import { resolveTransactionalRecipient } from './transactional-recipient';

function setup() {
  const conversation = { id: 'conv-1', phone: '573000001999', customerId: 'customer-1',
    provider: 'qr_gateway', handoffVersion: 3,
    outboundMessages: [] as { account: { id: string; provider: string; status: string } }[],
    messages: [{ providerMessageId: 'inbound-1', provider: 'qr_gateway' }] };
  const account = { id: 'account-1', provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY' };
  const client = { whatsappConversation: { findUnique: jest.fn().mockResolvedValue(conversation),
    findMany: jest.fn().mockResolvedValue([conversation]) },
    whatsappInboundEvent: { findMany: jest.fn().mockResolvedValue([{ account }]) } };
  const input = { conversationIds: ['conv-1'], customerId: 'customer-1', phone: '3000001999' };
  return { client, input, conversation, account };
}

describe('canonical transactional recipient (no database)', () => {
  it('binds account from actual inbound message evidence without a global account search', async () => {
    const h = setup();
    expect(await resolveTransactionalRecipient(h.client as never, h.input)).toMatchObject({ allowed: true,
      conversationId: 'conv-1', accountId: 'account-1', expectedConversationVersion: 3 });
    expect(h.client.whatsappInboundEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      provider: 'qr_gateway', phone: '573000001999', providerMessageId: { in: ['inbound-1'] },
      accountId: { not: null }, eventKind: 'INBOUND_MESSAGE', processedAt: { not: null },
    } }));
  });
  it('fails closed for multiple persisted conversation links', async () => {
    const h = setup(); h.input.conversationIds.push('conv-2');
    expect(await resolveTransactionalRecipient(h.client as never, h.input)).toMatchObject({
      allowed: false, reasonCode: 'WHATSAPP_BINDING_AMBIGUOUS' });
    expect(h.client.whatsappConversation.findUnique).not.toHaveBeenCalled();
  });
  it('requires unique phone conversation for direct sales and never picks latest', async () => {
    const h = setup(); h.input.conversationIds = [];
    expect(await resolveTransactionalRecipient(h.client as never, h.input, true)).toMatchObject({ allowed: true });
    h.client.whatsappConversation.findMany.mockResolvedValue([h.conversation, { ...h.conversation, id: 'conv-2' }]);
    expect(await resolveTransactionalRecipient(h.client as never, h.input, true)).toMatchObject({
      allowed: false, reasonCode: 'WHATSAPP_BINDING_AMBIGUOUS' });
  });
  it('blocks conflicting inbound/outbound accounts rather than choosing newest', async () => {
    const h = setup(); h.conversation.outboundMessages = [{ account: { ...h.account, id: 'account-2' } }];
    expect(await resolveTransactionalRecipient(h.client as never, h.input)).toMatchObject({
      allowed: false, reasonCode: 'WHATSAPP_ACCOUNT_BINDING_AMBIGUOUS' });
  });
  it.each(['phone', 'customerId'])('rejects mismatched canonical identity %s', async field => {
    const h = setup(); h.conversation[field as 'phone' | 'customerId'] = 'other';
    expect(await resolveTransactionalRecipient(h.client as never, h.input)).toMatchObject({
      allowed: false, reasonCode: 'WHATSAPP_RECIPIENT_BINDING_INVALID' });
  });
  it('requires actual verified account evidence', async () => {
    const h = setup(); h.client.whatsappInboundEvent.findMany.mockResolvedValue([]);
    expect(await resolveTransactionalRecipient(h.client as never, h.input)).toMatchObject({
      allowed: false, reasonCode: 'WHATSAPP_ACCOUNT_BINDING_REQUIRED' });
    h.client.whatsappInboundEvent.findMany.mockResolvedValue([{ account: { ...h.account, status: 'DISABLED' } }]);
    expect(await resolveTransactionalRecipient(h.client as never, h.input)).toMatchObject({ allowed: false });
  });
});
