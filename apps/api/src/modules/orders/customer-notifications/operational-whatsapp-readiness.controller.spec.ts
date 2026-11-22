import 'reflect-metadata';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { OperationalWhatsappReadinessController } from './operational-whatsapp-readiness.controller';

describe('operator WhatsApp readiness: read-only and fail-closed', () => {
  const initial = {
    WHATSAPP_ORDER_EVENT_NOTICES_ENABLED: process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED,
    WHATSAPP_ORDER_NOTICES_STARTED_AT: process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT,
    WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256: process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256,
    NOTIFICATION_OUTBOX_WORKER_ENABLED: process.env.NOTIFICATION_OUTBOX_WORKER_ENABLED,
    SOFIA_PRODUCTION_ENABLED: process.env.SOFIA_PRODUCTION_ENABLED,
    SOFIA_AUTO_REPLY_ENABLED: process.env.SOFIA_AUTO_REPLY_ENABLED,
    SOFIA_AUTO_SAFE_ENABLED: process.env.SOFIA_AUTO_SAFE_ENABLED,
  };
  const gateway = { getStatus: jest.fn().mockResolvedValue({
    connected: false, adapterReal: false, phoneNumber: 'PRIVATE_PHONE',
    qrString: 'QR_NOT_EXPOSE', qrImageDataUrl: 'PRIVATE_QR',
  }), connect: jest.fn(), disconnect: jest.fn(), sendApproved: jest.fn() };
  const prisma = {
    whatsappProviderAccount: { count: jest.fn().mockResolvedValue(0) },
    whatsappConversation: { count: jest.fn().mockResolvedValue(0) },
  };
  const modules = { get: jest.fn().mockReturnValue(gateway) };
  const controller = new OperationalWhatsappReadinessController(prisma as never, modules as never);
  afterEach(() => {
    for (const [key, value] of Object.entries(initial)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('GET is authenticated, role-restricted and read-only', async () => {
    expect(Reflect.getMetadata(PATH_METADATA, OperationalWhatsappReadinessController))
      .toBe('settings/whatsapp/order-notices');
    const guards = Reflect.getMetadata(GUARDS_METADATA, OperationalWhatsappReadinessController);
    expect(guards).toEqual([JwtAuthGuard, RolesGuard]);
    const result = await controller.getReadiness();
    expect(result.status).toBe('NOT_READY');
    expect(result.autoSendingActive).toBe(false);
    expect(result.blockers).toEqual(expect.arrayContaining([
      'ORDER_NOTICES_DISABLED', 'TEST_RECIPIENT_NOT_CONFIGURED',
      'LIVE_WHATSAPP_SOCKET_NOT_CONNECTED', 'ADMIN_APPROVAL_STILL_REQUIRED',
    ]));
    for (const secret of ['PRIVATE_PHONE', 'PRIVATE_QR', 'QR_NOT_EXPOSE']) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
    expect(gateway.connect).not.toHaveBeenCalled();
    expect(gateway.disconnect).not.toHaveBeenCalled();
    expect(gateway.sendApproved).not.toHaveBeenCalled();
  });

  it('never reports automatic sending even if flags, account and socket are ready', async () => {
    process.env.WHATSAPP_ORDER_EVENT_NOTICES_ENABLED = 'true';
    process.env.WHATSAPP_ORDER_NOTICES_STARTED_AT = '2026-11-22T20:00:00Z';
    process.env.WHATSAPP_ORDER_NOTICES_TEST_PHONE_SHA256 = 'a'.repeat(64);
    process.env.NOTIFICATION_OUTBOX_WORKER_ENABLED = 'true';
    prisma.whatsappProviderAccount.count.mockResolvedValueOnce(1);
    prisma.whatsappConversation.count.mockResolvedValueOnce(1);
    gateway.getStatus.mockResolvedValueOnce({ connected: true, adapterReal: true });
    const status = await controller.getReadiness();
    expect(status.autoSendingActive).toBe(false);
    expect(status.blockers).toContain('ADMIN_APPROVAL_STILL_REQUIRED');
    expect(status.socketConnected).toBe(true);
    expect(status.testRecipientConfigured).toBe(true);
  });
});
