import { WhatsappControlPlaneService } from './whatsapp-control-plane.service';
import { WhatsappChannelPolicyService } from './channel-policy/whatsapp-channel-policy.service';
import { WhatsappTransactionalAuthorizationService } from '../whatsapp-channel/transactional-authorization';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

describe('Effective transaction capability is evidence, not the requested toggle', () => {
  const requested = { invoice: true, paymentReceipt: true, orderReady: true, deliveryDispatch: true, cashClose: true, sofia: true };
  const prisma = { setting: { findUnique: jest.fn().mockResolvedValue({ value: { schemaVersion: 1, revision: 2, requested } }) } };
  const channel = { runtimeGate: jest.fn() };
  const authorization = { inspect: jest.fn() };
  const qr = { getVerifiedTransactionalAccountId: jest.fn() };
  const modules = { get: (token: unknown) => token === WhatsappChannelPolicyService ? channel :
    token === WhatsappTransactionalAuthorizationService ? authorization : token === SofiaWhatsappQrGatewayService ? qr : undefined };
  const service = new WhatsappControlPlaneService(prisma as never, {} as never, modules as never);
  beforeEach(() => { channel.runtimeGate.mockResolvedValue({ allowed: true });
    authorization.inspect.mockResolvedValue({ allowed: true, blockers: [], accountId: 'verified-account' });
    qr.getVerifiedTransactionalAccountId.mockResolvedValue('verified-account'); });
  it('supports ready only for implemented individual transactions with matching evidence', async () => {
    const state = await service.getSettings();
    for (const key of ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch'] as const)
      expect(state.effective[key]).toEqual({ enabled: true, state: 'READY', blockers: [] });
    expect(state.effective.cashClose.enabled).toBe(false);
    expect(state.effective.sofia.enabled).toBe(false);
  });
  it('admin preference without deployment evidence can never be effective', async () => {
    authorization.inspect.mockResolvedValue({ allowed: false, blockers: ['OWNER_AUTHORIZATION_EVIDENCE_REQUIRED'] });
    const state = await service.getSettings();
    expect(Object.values(state.effective).every(value => !value.enabled)).toBe(true);
  });
  it('blocks a grant for another account', async () => {
    qr.getVerifiedTransactionalAccountId.mockResolvedValue('another-account');
    expect((await service.getSettings()).effective.invoice.blockers).toContain('WHATSAPP_VERIFIED_BINDING_REQUIRED');
  });
  it('global pause overrides valid owner evidence', async () => {
    channel.runtimeGate.mockResolvedValue({ allowed: false, reason: 'CHANNEL_PAUSED' });
    expect((await service.getSettings()).effective.invoice).toMatchObject({ enabled: false, blockers: ['CHANNEL_PAUSED'] });
  });
});
