import { WhatsappConsentService } from '../../sofia/whatsapp/production/whatsapp-consent.service';
import { WhatsappTransactionalPolicyService } from './whatsapp-transactional-policy.service';

function harness() {
  const conversation = { customerId: 'customer-1', status: 'ACTIVE', humanStatus: 'SOFIA_ACTIVE', handoffVersion: 7, assignedToUserId: null, sofiaEnabled: false };
  const prisma = { whatsappConversation: { findUnique: jest.fn().mockResolvedValue(conversation) } };
  const channel = { runtimeGate: jest.fn().mockResolvedValue({ allowed: true, reason: 'CHANNEL_ENABLED' }) };
  const settings = { getSettings: jest.fn().mockResolvedValue({ requested: { invoice: true, paymentReceipt: true, orderReady: true, deliveryDispatch: true, cashClose: true, sofia: false } }) };
  const authorization = { inspect: jest.fn().mockResolvedValue({ allowed: true, blockers: [] }) };
  const consent = { evaluate: jest.fn().mockResolvedValue({ allowed: true, purpose: 'SERVICE', version: 3, reasonCode: 'CONSENT_GRANTED' }) };
  const moduleRef = { get: jest.fn().mockReturnValue(consent) };
  const service = new WhatsappTransactionalPolicyService(prisma as never, channel as never, settings as never, authorization as never, moduleRef as never);
  return { service, prisma, channel, settings, authorization, consent, moduleRef, conversation };
}

const input = { conversationId: 'conversation-1', customerId: 'customer-1', usage: 'orderReady' as const };

describe('WhatsappTransactionalPolicyService', () => {
  it.each(['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose'] as const)('allows %s independently of the Sofia agent', async usage => {
    const h = harness();
    await expect(h.service.evaluate({ ...input, usage })).resolves.toEqual({ allowed: true, reasonCode: 'TRANSACTIONAL_POLICY_ALLOWED', consentVersion: 3, handoffVersion: 7 });
    expect(h.authorization.inspect).toHaveBeenCalledWith(usage);
    expect(h.moduleRef.get).toHaveBeenCalledWith(WhatsappConsentService, { strict: false });
    expect(h.consent.evaluate).toHaveBeenCalledWith('customer-1', 'SERVICE');
  });

  it.each(['SOFIA_ACTIVE', 'SOFIA_PAUSED'])('allows agent state %s without requiring sofiaEnabled', async humanStatus => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, status: humanStatus === 'SOFIA_PAUSED' ? 'SOFIA_PAUSED' : 'ACTIVE', humanStatus });
    expect((await h.service.evaluate(input)).allowed).toBe(true);
  });

  it.each([
    ['invoice', true], ['paymentReceipt', true], ['orderReady', false], ['deliveryDispatch', false], ['cashClose', false],
  ] as const)('allows resolved conversations for %s only when a post-close receipt is appropriate', async (usage, allowed) => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, status: 'RESOLVED', humanStatus: 'RESOLVED' });
    expect((await h.service.evaluate({ ...input, usage })).allowed).toBe(allowed);
  });

  it.each(['HUMAN_REQUIRED', 'HUMAN_TAKEN', 'ARCHIVED'])('does not let receipt usage bypass %s', async state => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, status: state, humanStatus: 'RESOLVED' });
    expect((await h.service.evaluate({ ...input, usage: 'invoice' })).allowed).toBe(false);
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, status: 'RESOLVED', humanStatus: state });
    expect((await h.service.evaluate({ ...input, usage: 'paymentReceipt' })).allowed).toBe(false);
  });

  it.each(['marketing', 'sofia', '', '__proto__', 'constructor'])('rejects unknown usage %s', async usage => {
    const h = harness();
    await expect(h.service.evaluate({ ...input, usage } as never)).resolves.toMatchObject({ allowed: false, reasonCode: 'TRANSACTIONAL_USAGE_UNSUPPORTED' });
    expect(h.channel.runtimeGate).not.toHaveBeenCalled();
  });

  it('honors the global channel gate before inspecting other authorities', async () => {
    const h = harness();
    h.channel.runtimeGate.mockResolvedValue({ allowed: false, reason: 'CHANNEL_PAUSED' });
    await expect(h.service.evaluate(input)).resolves.toMatchObject({ allowed: false, reasonCode: 'CHANNEL_PAUSED' });
    expect(h.authorization.inspect).not.toHaveBeenCalled();
  });

  it('requires explicit requested usage and external authorization', async () => {
    const h = harness();
    h.settings.getSettings.mockResolvedValue({ requested: { orderReady: false } } as never);
    await expect(h.service.evaluate(input)).resolves.toMatchObject({ allowed: false, reasonCode: 'TRANSACTIONAL_USAGE_DISABLED' });
    h.settings.getSettings.mockResolvedValue({ requested: { orderReady: true } } as never);
    h.authorization.inspect.mockResolvedValue({ allowed: false, blockers: ['AUTHORIZATION_MISSING'] } as never);
    await expect(h.service.evaluate(input)).resolves.toMatchObject({ allowed: false, reasonCode: 'TRANSACTIONAL_AUTHORIZATION_BLOCKED' });
  });

  it.each([null, 'other-customer'])('rejects identity mismatch %s even when consent would allow it', async customerId => {
    const h = harness();
    await expect(h.service.evaluate({ ...input, customerId })).resolves.toMatchObject({ allowed: false, reasonCode: 'TRANSACTIONAL_CUSTOMER_MISMATCH' });
    expect(h.consent.evaluate).not.toHaveBeenCalled();
  });

  it('preserves canonical anonymous SERVICE context only with exact null identity', async () => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, customerId: null } as never);
    h.consent.evaluate.mockResolvedValue({ allowed: true, purpose: 'SERVICE', version: null, reasonCode: 'SERVICE_CONTEXT_ALLOWED' } as never);
    await expect(h.service.evaluate({ ...input, customerId: null })).resolves.toMatchObject({ allowed: true, consentVersion: null });
  });

  it.each(['HUMAN_REQUIRED', 'HUMAN_TAKEN', 'ARCHIVED', 'PILOT_NOT_ALLOWED', 'UNKNOWN'])('preserves blocking human status %s', async humanStatus => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, humanStatus });
    await expect(h.service.evaluate(input)).resolves.toMatchObject({ allowed: false, reasonCode: 'TRANSACTIONAL_HANDOFF_BLOCKED', handoffVersion: 7 });
  });

  it.each(['HUMAN_REQUIRED', 'HUMAN_TAKEN', 'ARCHIVED'])('preserves blocking conversation status %s', async status => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, status });
    expect((await h.service.evaluate(input)).allowed).toBe(false);
  });

  it('blocks a human assignment even if status has drifted', async () => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, assignedToUserId: 'operator-1' } as never);
    expect((await h.service.evaluate(input)).allowed).toBe(false);
  });

  it('preserves canonical revoked/opted-out decisions and versions', async () => {
    const h = harness();
    h.consent.evaluate.mockResolvedValue({ allowed: false, purpose: 'SERVICE', version: 4, reasonCode: 'CUSTOMER_OPTED_OUT' });
    await expect(h.service.evaluate(input)).resolves.toEqual({ allowed: false, reasonCode: 'CUSTOMER_OPTED_OUT', consentVersion: 4, handoffVersion: 7 });
  });

  it('delegates to the real canonical consent service rather than evaluating consent records itself', async () => {
    const h = harness();
    const repository = { consentDecision: jest.fn().mockResolvedValue({ allowed: false, purpose: 'SERVICE', version: 9, reasonCode: 'CONSENT_REVOKED' }) };
    h.moduleRef.get.mockReturnValue(new WhatsappConsentService(repository as never) as never);
    await expect(h.service.evaluate(input)).resolves.toEqual({ allowed: false, reasonCode: 'CONSENT_REVOKED', consentVersion: 9, handoffVersion: 7 });
    expect(repository.consentDecision).toHaveBeenCalledWith('customer-1', 'SERVICE');
  });

  it.each([
    { purpose: 'MARKETING', version: 3 },
    { purpose: 'SERVICE', version: -1 },
    { purpose: 'SERVICE', version: Number.NaN },
  ])('fails closed on malformed canonical consent %j', async overrides => {
    const h = harness();
    h.consent.evaluate.mockResolvedValue({ allowed: true, reasonCode: 'CONSENT_GRANTED', ...overrides });
    expect((await h.service.evaluate(input)).allowed).toBe(false);
  });

  it('requires a coherent external authorization result', async () => {
    const h = harness();
    h.authorization.inspect.mockResolvedValue({ allowed: true, blockers: ['BLOCKED'] } as never);
    expect((await h.service.evaluate(input)).allowed).toBe(false);
  });

  it.each([
    { conversationId: '' }, { conversationId: ' ' }, { customerId: '' }, { customerId: undefined },
  ])('rejects invalid identity input %j before consulting dependencies', async overrides => {
    const h = harness();
    expect((await h.service.evaluate({ ...input, ...overrides } as never)).allowed).toBe(false);
    expect(h.channel.runtimeGate).not.toHaveBeenCalled();
  });

  it('fails closed when the consent provider is absent or throws', async () => {
    const h = harness();
    h.moduleRef.get.mockReturnValue(undefined);
    expect((await h.service.evaluate(input)).allowed).toBe(false);
    h.moduleRef.get.mockImplementation(() => { throw new Error('unavailable'); });
    expect((await h.service.evaluate(input)).allowed).toBe(false);
  });

  it('fails closed on missing conversation and invalid handoff versions', async () => {
    const h = harness();
    h.prisma.whatsappConversation.findUnique.mockResolvedValue(null as never);
    expect((await h.service.evaluate(input)).allowed).toBe(false);
    h.prisma.whatsappConversation.findUnique.mockResolvedValue({ ...h.conversation, handoffVersion: -1 });
    expect((await h.service.evaluate(input)).allowed).toBe(false);
  });

  it.each(['channel', 'settings', 'authorization', 'prisma', 'consent'] as const)('fails closed when %s is unavailable', async dependency => {
    const h = harness();
    const methods = { channel: h.channel.runtimeGate, settings: h.settings.getSettings, authorization: h.authorization.inspect, prisma: h.prisma.whatsappConversation.findUnique, consent: h.consent.evaluate };
    methods[dependency].mockRejectedValue(new Error('private dependency detail'));
    await expect(h.service.evaluate(input)).resolves.toMatchObject({ allowed: false, reasonCode: 'TRANSACTIONAL_POLICY_UNAVAILABLE' });
  });
});
