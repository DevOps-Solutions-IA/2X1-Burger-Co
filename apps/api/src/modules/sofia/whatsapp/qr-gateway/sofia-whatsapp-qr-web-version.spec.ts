import type { ConfigService } from '@nestjs/config';
import makeSocket, {
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { AuditService } from '../../../audit/audit.service';
import type { WhatsappInboundConsumer } from '../../../whatsapp-channel/whatsapp-inbound-consumer';
import type { SofiaWhatsappQrGatewayProvider } from './sofia-whatsapp-qr-gateway.provider';
import { SofiaWhatsappQrGatewayService } from './sofia-whatsapp-qr-gateway.service';

jest.mock('@whiskeysockets/baileys', () => ({
  __esModule: true,
  default: jest.fn(),
  fetchLatestBaileysVersion: jest.fn(),
  fetchLatestWaWebVersion: jest.fn(),
  useMultiFileAuthState: jest.fn(),
  Browsers: { macOS: jest.fn() },
  DisconnectReason: { loggedOut: 401 },
}));

const previousVersion: [number, number, number] = [2, 3000, 1043857760];
const currentVersion: [number, number, number] = [2, 3000, 1057574009];

function isolatedGateway() {
  const service = new SofiaWhatsappQrGatewayService(
    {} as PrismaService,
    {} as AuditService,
    {} as ConfigService,
    {} as WhatsappInboundConsumer,
    {} as SofiaWhatsappQrGatewayProvider,
  );
  const socket = service as unknown as {
    activeLease: { fencingToken: number };
    assertSessionOwnership(): Promise<void>;
    ensureSessionStorageReady(): Promise<{ ok: boolean }>;
    resolveSessionDirectory(): Promise<string>;
    createRealSocket(sessionName: string): Promise<void>;
  };
  socket.activeLease = { fencingToken: 1 };
  jest.spyOn(socket, 'assertSessionOwnership').mockResolvedValue(undefined);
  jest.spyOn(socket, 'ensureSessionStorageReady').mockResolvedValue({ ok: true });
  jest.spyOn(socket, 'resolveSessionDirectory').mockResolvedValue('/tmp/qr-test');
  return socket;
}

describe('WhatsApp Web protocol version', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(fetchLatestBaileysVersion).mockResolvedValue({
      version: previousVersion, isLatest: false,
    });
    jest.mocked(useMultiFileAuthState).mockResolvedValue({
      state: {} as Awaited<ReturnType<typeof useMultiFileAuthState>>['state'],
      saveCreds: jest.fn(),
    });
    jest.mocked(makeSocket).mockReturnValue({
      ev: { on: jest.fn() },
    } as unknown as ReturnType<typeof makeSocket>);
  });

  it('uses the verified WhatsApp Web version for the socket', async () => {
    jest.mocked(fetchLatestWaWebVersion).mockResolvedValue({ version: currentVersion, isLatest: true });

    await isolatedGateway().createRealSocket('qr-test');

    expect(fetchLatestWaWebVersion).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    expect(fetchLatestBaileysVersion).not.toHaveBeenCalled();
    expect(makeSocket).toHaveBeenCalledWith(expect.objectContaining({
      version: currentVersion, printQRInTerminal: false, markOnlineOnConnect: false,
    }));
  });

  it('does not launch or touch the saved session when the provider version is unverified', async () => {
    jest.mocked(fetchLatestWaWebVersion).mockResolvedValue({ version: previousVersion, isLatest: false });

    await expect(isolatedGateway().createRealSocket('qr-test'))
      .rejects.toThrow('WHATSAPP_WEB_CLIENT_VERSION_UNAVAILABLE');
    expect(useMultiFileAuthState).not.toHaveBeenCalled();
    expect(makeSocket).not.toHaveBeenCalled();
  });
});
