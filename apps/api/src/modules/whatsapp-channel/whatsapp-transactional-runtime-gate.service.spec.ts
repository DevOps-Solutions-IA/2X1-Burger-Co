import { WhatsappTransactionalRuntimeGate } from './whatsapp-transactional-runtime-gate.service';
import type { WhatsappEffectiveCapability } from '../whatsapp-control-plane/whatsapp-control-plane.types';

const ready: WhatsappEffectiveCapability = { enabled: true, state: 'READY', blockers: [] };
const blocked: WhatsappEffectiveCapability = { enabled: false, state: 'BLOCKED', blockers: ['binding'] };
const usages = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch'] as const;

function gate(usage: string, effective: unknown = ready, options: {
  requested?: boolean; channel?: boolean; authorization?: boolean; unavailable?: boolean;
} = {}) {
  return new WhatsappTransactionalRuntimeGate(
    { runtimeGate: async () => ({ allowed: options.channel ?? true }) } as never,
    { getSettings: async () => {
      if (options.unavailable) throw new Error('control plane unavailable');
      return { requested: { [usage]: options.requested ?? true, sofia: false }, effective: { [usage]: effective } };
    } } as never,
    { inspect: async () => ({ allowed: options.authorization ?? true }) } as never,
  );
}

describe('system WhatsApp execution gate', () => {
  it.each(usages)('checks the effective %s capability independently of Sofia', async usage => {
    const scope = 'whatsapp_transactional:' + usage;
    await expect(gate(usage, blocked).assertAllowed(scope)).rejects.toThrow();
    await expect(gate(usage).assertAllowed(scope)).resolves.toBeUndefined();
  });
  it('refuses cash close while group authority is blocked', async () => {
    await expect(gate('cashClose', blocked).assertAllowed('whatsapp_transactional:cashClose')).rejects.toThrow();
  });
  it.each([null, {}, { ...ready, enabled: false }, { ...ready, state: 'BLOCKED' },
    { ...ready, blockers: ['binding'] }, { ...ready, blockers: null }])('fails closed for incomplete or inconsistent effective state %j', async effective => {
      await expect(gate('invoice', effective).assertAllowed('whatsapp_transactional:invoice')).rejects.toThrow();
    });
  it.each([{ requested: false }, { channel: false }, { authorization: false }, { unavailable: true }])('preserves independent gates %j', async options => {
      await expect(gate('invoice', ready, options).assertAllowed('whatsapp_transactional:invoice')).rejects.toThrow();
    });
  it('does not expand the scope to Sofia', async () => {
    await expect(gate('sofia').assertAllowed('whatsapp_transactional:sofia')).rejects.toThrow();
  });
});
