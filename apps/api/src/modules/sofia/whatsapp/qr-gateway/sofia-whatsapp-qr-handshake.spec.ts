import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { AuditService } from '../../../audit/audit.service';
import type { WhatsappInboundConsumer } from '../../../whatsapp-channel/whatsapp-inbound-consumer';
import type { SofiaWhatsappQrGatewayProvider } from './sofia-whatsapp-qr-gateway.provider';
import { SofiaWhatsappQrGatewayService } from './sofia-whatsapp-qr-gateway.service';

describe('WhatsApp QR: first pairing synchronization without premature disconnect', () => {
  const policy = { key: 'whatsapp.channel.v1',
    value: { schemaVersion: 1, revision: 1, enabled: true, paused: false } };

  function subject(receiveAllowed = true) {
    const audit = jest.fn().mockResolvedValue({});
    const inbound = jest.fn().mockResolvedValue({});
    const values: Record<string, unknown> = {
      WHATSAPP_QR_ENABLED: true,
      WHATSAPP_QR_ALLOW_RECEIVE: receiveAllowed,
      WHATSAPP_QR_SANDBOX_ONLY: false,
      WHATSAPP_QR_ALLOW_REAL_SEND: false,
      WHATSAPP_MODE: 'receive_only',
      WHATSAPP_PROVIDER: 'qr_gateway',
    };
    const instance = new SofiaWhatsappQrGatewayService(
      { setting: { findMany: jest.fn().mockResolvedValue([policy]) } } as unknown as PrismaService,
      { log: audit } as unknown as AuditService,
      { get: (key: string) => values[key] } as unknown as ConfigService,
      { processInboundWebhook: inbound } as unknown as WhatsappInboundConsumer,
      {} as SofiaWhatsappQrGatewayProvider,
    );
    const internal = instance as unknown as {
      real: { socket: unknown; verifiedBinding: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealMessagesUpsert(payload: unknown, socket: unknown, token: number): Promise<void>;
      onRealMessageUpdates(updates: unknown[], socket: unknown, token: number): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
      clearAuthDir(): Promise<void>;
    };
    const socket = { end: jest.fn().mockResolvedValue(undefined) };
    internal.real.socket = socket;
    internal.real.verifiedBinding = null;
    internal.real.connectionStatus = 'QR_READY';
    const teardown = jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    const release = jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);
    const clear = jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    return { instance, internal, socket, teardown, release, clear, audit, inbound };
  }

  const earlyMessage = {
    messages: [{ key: { id: 'early-1', fromMe: false, remoteJid: '573000000000@s.whatsapp.net' },
      message: { conversation: 'must never be processed before verification' } }],
  };
  const earlyStatus = [{ key: { id: 'early-2', remoteJid: '573000000000@s.whatsapp.net' },
    update: { status: 3 } }];

  it.each(['WAITING_QR', 'QR_READY', 'RECONNECTING'] as const)(
    'drops premature inbound and receipts during %s without closing the pairing socket', async state => {
      const { internal, socket, teardown, release, clear, audit, inbound } = subject();
      internal.real.connectionStatus = state;

      await internal.onRealMessagesUpsert(earlyMessage, socket, 1);
      await internal.onRealMessageUpdates(earlyStatus, socket, 1);

      expect(inbound).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      expect(teardown).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
      expect(socket.end).not.toHaveBeenCalled();
      expect(internal.real).toMatchObject({ socket, connectionStatus: state, verifiedBinding: null });
    },
  );

  it('does not fail a session on an empty status batch', async () => {
    const { internal, socket, teardown } = subject();
    internal.real.connectionStatus = 'CONNECTED';
    await internal.onRealMessageUpdates([], socket, 1);
    expect(teardown).not.toHaveBeenCalled();
  });

  it('still fails closed when a connected socket lacks verified identity', async () => {
    const { internal, socket, audit, teardown, release, inbound } = subject();
    internal.real.connectionStatus = 'CONNECTED';
    await internal.onRealMessagesUpsert(earlyMessage, socket, 1);

    expect(inbound).not.toHaveBeenCalled();
    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: 'WHATSAPP_VERIFIED_BINDING_MISSING',
    });
    expect(teardown).toHaveBeenCalledWith(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'SOFIA_QR_INBOUND_BLOCKED',
      newValues: expect.objectContaining({ reason: 'WHATSAPP_VERIFIED_BINDING_MISSING' }),
    }));
  });

  it('keeps the global receive-policy gate fatal even during QR pairing', async () => {
    const { internal, socket, teardown, release, inbound } = subject(false);
    await internal.onRealMessagesUpsert(earlyMessage, socket, 1);
    expect(inbound).not.toHaveBeenCalled();
    expect(internal.real).toMatchObject({ connectionStatus: 'FAILED', lastErrorCode: 'QR_RECEIVE_DISABLED' });
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
