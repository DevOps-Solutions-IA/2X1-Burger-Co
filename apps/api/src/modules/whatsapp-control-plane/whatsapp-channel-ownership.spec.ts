import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { SofiaWhatsappService } from '../sofia/sofia-whatsapp.service';
import type { SofiaWhatsappQrGatewayProvider } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.provider';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

describe('global WhatsApp channel ownership, independent of SOFIA', () => {
  function subject(rows: Array<{key: string; value: unknown}>, overrides: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = {
      WHATSAPP_QR_ENABLED: true, WHATSAPP_QR_ALLOW_RECEIVE: true,
      WHATSAPP_QR_SANDBOX_ONLY: false, WHATSAPP_QR_ALLOW_REAL_SEND: false,
      WHATSAPP_MODE: 'receive_only', WHATSAPP_PROVIDER: 'qr_gateway', ...overrides,
    };
    const findMany = jest.fn().mockResolvedValue(rows);
    const gateway = new SofiaWhatsappQrGatewayService(
      {setting: {findMany}} as unknown as PrismaService,
      {} as AuditService, {get: (key: string) => values[key]} as ConfigService,
      {} as SofiaWhatsappService, {} as SofiaWhatsappQrGatewayProvider,
    ) as unknown as {getQrRuntimeGate(options?: {skipGovernanceApproval?: boolean}): Promise<{allowed: boolean; reason: string}>};
    return {gate: (options?: {skipGovernanceApproval?: boolean}) => gateway.getQrRuntimeGate(options), findMany};
  }
  const policy = (enabled = true, paused = false) => ({
    key: 'whatsapp.channel.v1', value: {schemaVersion: 1, revision: 1, enabled, paused},
  });

  it('receives with a valid global policy even when the SOFIA agent is paused or disabled', async () => {
    const service = subject([policy(), {key:'SOFIA_GLOBAL_PAUSED',value:{paused:true}},
      {key:'SOFIA_KILL_SWITCH',value:{active:true}}], {SOFIA_AUTO_REPLY_ENABLED:true, SOFIA_PRODUCTION_ENABLED:false});
    await expect(service.gate()).resolves.toMatchObject({allowed:true, reason:'CHANNEL_ENABLED'});
    expect(service.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {key: {in: ['whatsapp.channel.v1']}},
    }));
  });
  it('does not promote an old SOFIA approval into a global channel authorization', async () => {
    await expect(subject([{key:'SOFIA_QR_REAL_ALLOWED',value:{allowed:true}}]).gate())
      .resolves.toMatchObject({allowed:false,reason:'CHANNEL_DISABLED'});
  });
  it.each([[false,false,'CHANNEL_DISABLED'],[true,true,'CHANNEL_PAUSED']])('blocks at the global policy: %s/%s', async (enabled,paused,reason) => {
    await expect(subject([policy(enabled as boolean,paused as boolean)]).gate()).resolves.toMatchObject({allowed:false,reason});
  });
  it('never bypasses global pause for discovery', async () => {
    await expect(subject([policy(true,true)]).gate({skipGovernanceApproval:true}))
      .resolves.toMatchObject({allowed:false,reason:'CHANNEL_PAUSED'});
  });
  it('fails closed on corrupt policy', async () => {
    await expect(subject([{key:'whatsapp.channel.v1',value:{enabled:'true',paused:false}}]).gate())
      .rejects.toThrow();
  });
});
