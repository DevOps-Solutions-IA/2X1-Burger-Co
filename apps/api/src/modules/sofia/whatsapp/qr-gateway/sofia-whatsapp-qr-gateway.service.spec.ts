import type { ConfigService } from '@nestjs/config';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AuthUser } from '../../../../common/types/auth-user.type';
import type { PrismaService } from '../../../../prisma/prisma.service';
import type { AuditService } from '../../../audit/audit.service';
import type { SofiaWhatsappService } from '../../sofia-whatsapp.service';
import type { SofiaWhatsappQrGatewayProvider } from './sofia-whatsapp-qr-gateway.provider';
import { SofiaWhatsappQrGatewayService } from './sofia-whatsapp-qr-gateway.service';

const enabledChannel = {
  key: 'whatsapp.channel.v1',
  value: { schemaVersion: 1, revision: 1, enabled: true, paused: false },
};

describe('SofiaWhatsappQrGatewayService global channel gate', () => {
  const settingFindMany = jest.fn();
  const settingFindUnique = jest.fn();
  const auditLog = jest.fn();
  const configGet = jest.fn();
  const service = new SofiaWhatsappQrGatewayService(
    { setting: { findMany: settingFindMany, findUnique: settingFindUnique } } as unknown as PrismaService,
    { log: auditLog } as unknown as AuditService,
    { get: configGet } as unknown as ConfigService,
    {} as SofiaWhatsappService,
    {} as SofiaWhatsappQrGatewayProvider,
  );
  const actor = (roles: string[], permissions: string[]): AuthUser => ({
    sub: 'operator-id',
    email: 'operator@example.test',
    fullName: 'Operator',
    sessionVersion: 1,
    roles,
    permissions,
  });
  const authorizedOperator = actor(['admin'], ['settings.update']);

  beforeEach(() => {
    jest.clearAllMocks();
    configGet.mockImplementation((key: string) => {
      if (key === 'WHATSAPP_QR_ENABLED' || key === 'WHATSAPP_QR_ALLOW_RECEIVE') return true;
      if (key === 'WHATSAPP_QR_SANDBOX_ONLY' || key === 'WHATSAPP_QR_ALLOW_REAL_SEND') return false;
      if (key === 'WHATSAPP_MODE') return 'receive_only';
      if (key === 'WHATSAPP_PROVIDER') return 'qr_gateway';
      return undefined;
    });
    settingFindMany.mockResolvedValue([]);
    settingFindUnique.mockImplementation(async ({ where }: { where: { key: string } }) => {
      const rows = await settingFindMany();
      return rows.find((row: { key: string }) => row.key === where.key) ?? null;
    });
    auditLog.mockResolvedValue({ id: 'audit-qr-blocked' });
  });

  afterAll(async () => {
    await service.onModuleDestroy();
  });

  it('does not bootstrap Baileys when the global channel setting is absent', async () => {
    await expect(service.connect(authorizedOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ reason: 'CHANNEL_DISABLED' }),
    });

    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SOFIA_QR_CONNECT_BLOCKED',
        newValues: expect.objectContaining({ reason: 'CHANNEL_DISABLED' }),
      }),
    );
  });

  it.each([
    [false, false, 'CHANNEL_DISABLED'],
    [true, true, 'CHANNEL_PAUSED'],
  ])('blocks QR for global channel enabled=%s paused=%s', async (enabled, paused, reason) => {
    settingFindMany.mockResolvedValue([
      { key: 'SOFIA_QR_REAL_ALLOWED', value: { allowed: true } },
      { ...enabledChannel, value: { ...enabledChannel.value, enabled, paused } },
    ]);

    await expect(service.connect(authorizedOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ reason }),
    });
  });

  it.each([
    ['WHATSAPP_QR_ENABLED', false, 'QR_GATEWAY_DISABLED'],
    ['WHATSAPP_QR_ALLOW_RECEIVE', false, 'QR_RECEIVE_DISABLED'],
    ['WHATSAPP_QR_SANDBOX_ONLY', true, 'QR_SANDBOX_ONLY'],
    ['WHATSAPP_MODE', 'supervised', 'QR_RECEIVE_ONLY_MODE_REQUIRED'],
    ['WHATSAPP_PROVIDER', 'mock', 'QR_PROVIDER_NOT_SELECTED'],
    ['WHATSAPP_QR_ALLOW_REAL_SEND', true, 'QR_REAL_SEND_MUST_REMAIN_DISABLED'],
  ])('fails closed when %s is %s', async (configKey, value, reason) => {
    settingFindMany.mockResolvedValue([enabledChannel]);
    const baseConfig = configGet.getMockImplementation();
    configGet.mockImplementation((key: string) =>
      key === configKey ? value : baseConfig?.(key),
    );

    await expect(service.connect(authorizedOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ reason }),
    });
  });

  it.each([
    [[], 'CHANNEL_DISABLED'],
    [[{ ...enabledChannel, value: { ...enabledChannel.value, enabled: false } }], 'CHANNEL_DISABLED'],
    [[{ ...enabledChannel, value: { ...enabledChannel.value, paused: true } }], 'CHANNEL_PAUSED'],
  ])('discovery cannot bypass the global channel policy %j', async (rows, reason) => {
    settingFindMany.mockResolvedValue(rows);
    const baseConfig = configGet.getMockImplementation();
    configGet.mockImplementation((key: string) =>
      key === 'WHATSAPP_QR_DISCOVERY_MODE' ? true : baseConfig?.(key),
    );

    await expect(service.connect(authorizedOperator)).rejects.toMatchObject({
      response: expect.objectContaining({ reason }),
    });
  });

  it('Sofia pause, kill switch, QR approval and automation flags do not own the global channel', async () => {
    settingFindMany.mockResolvedValue([
      enabledChannel,
      { key: 'SOFIA_GLOBAL_PAUSED', value: { paused: true } },
      { key: 'SOFIA_KILL_SWITCH', value: { active: true } },
      { key: 'SOFIA_QR_REAL_ALLOWED', value: { allowed: false } },
    ]);
    const baseConfig = configGet.getMockImplementation();
    configGet.mockImplementation((key: string) =>
      ['SOFIA_AUTO_REPLY_ENABLED', 'SOFIA_AUTO_SAFE_ENABLED', 'SOFIA_WHATSAPP_OUTBOUND_HANDLER_ENABLED']
        .includes(key) ? true : baseConfig?.(key),
    );
    const internal = service as unknown as {
      getQrRuntimeGate(): Promise<{ allowed: boolean }>;
    };

    await expect(internal.getQrRuntimeGate()).resolves.toMatchObject({ allowed: true });
  });

  it.each([
    ['connect', (unauthorized: AuthUser) => service.connect(unauthorized)],
    ['disconnect', (unauthorized: AuthUser) => service.disconnect(unauthorized)],
    ['logout', (unauthorized: AuthUser) => service.logout(unauthorized)],
    ['discovery-result', (unauthorized: AuthUser) => service.getDiscoveryResult(unauthorized)],
  ])('blocks direct %s calls without role and permission', async (_operation, mutation) => {
    await expect(mutation(actor(['admin'], []))).rejects.toMatchObject({
      response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' },
    });
    await expect(mutation(actor(['cashier'], ['settings.update']))).rejects.toMatchObject({
      response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' },
    });
    await expect(mutation(actor(['supervisor'], ['settings.update']))).rejects.toMatchObject({
      response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' },
    });

    expect(settingFindMany).not.toHaveBeenCalled();
    expect(settingFindUnique).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });
});

describe('SofiaWhatsappQrGatewayService account and LID safety', () => {
  const safeValues: Record<string, unknown> = {
    NODE_ENV: 'test',
    WHATSAPP_QR_ENABLED: true,
    WHATSAPP_QR_ALLOW_RECEIVE: true,
    WHATSAPP_QR_SANDBOX_ONLY: false,
    WHATSAPP_QR_ALLOW_REAL_SEND: false,
    WHATSAPP_MODE: 'receive_only',
    WHATSAPP_PROVIDER: 'qr_gateway',
    WHATSAPP_QR_SESSION_NAME: 'sofia-main',
    WHATSAPP_EXPECTED_ACCOUNT_ID: '573001234567',
    WHATSAPP_EXPECTED_BUSINESS_IDENTITY: '123456789012345@lid',
    WHATSAPP_EXPECTED_SESSION_OWNER: 'sofia-main',
  };

  function subject(
    overrides: Record<string, unknown> = {},
    settingsRows: Array<{ key: string; value: unknown }> = [
      enabledChannel,
    ],
  ) {
    const processInboundWebhook = jest.fn().mockResolvedValue({ processingStatus: 'SUGGESTED_ONLY' });
    const auditLog = jest.fn().mockResolvedValue({ id: 'audit-id' });
    const prisma = {
      setting: {
        findMany: jest.fn().mockResolvedValue(settingsRows),
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          settingsRows.find((row) => row.key === where.key) ?? null,
        ),
      },
      whatsappInboundEvent: { count: jest.fn().mockResolvedValue(0) },
      whatsappOutboundMessage: { count: jest.fn().mockResolvedValue(0) },
    };
    const config = {
      get: jest.fn((key: string) => ({ ...safeValues, ...overrides })[key]),
    };
    const instance = new SofiaWhatsappQrGatewayService(
      prisma as unknown as PrismaService,
      { log: auditLog } as unknown as AuditService,
      config as unknown as ConfigService,
      { processInboundWebhook } as unknown as SofiaWhatsappService,
      {} as SofiaWhatsappQrGatewayProvider,
    );
    return { instance, processInboundWebhook, auditLog };
  }

  const testOperator: AuthUser = {
    sub: 'test-operator',
    email: 'test-operator@example.test',
    fullName: 'Test Operator',
    sessionVersion: 1,
    roles: ['admin'],
    permissions: ['settings.update'],
  };

  it('rejects direct test-inbound and test-send service calls outside explicit test mode', async () => {
    const { instance, processInboundWebhook, auditLog } = subject({ NODE_ENV: 'production' });

    await expect(instance.testInbound({ phone: '573109876543', text: 'Hola' }, testOperator))
      .rejects.toMatchObject({ response: { code: 'SOFIA_TEST_ONLY_ROUTE_UNAVAILABLE' } });
    await expect(instance.testSend({ to: '573109876543', body: 'Hola' }, testOperator))
      .rejects.toMatchObject({ response: { code: 'SOFIA_TEST_ONLY_ROUTE_UNAVAILABLE' } });
    expect(processInboundWebhook).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('requires operator role and capability even in explicit test mode', async () => {
    const { instance, processInboundWebhook } = subject();
    const unauthorized = { ...testOperator, roles: ['cashier'] };

    await expect(instance.testInbound({ phone: '573109876543', text: 'Hola' }, unauthorized))
      .rejects.toMatchObject({ response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' } });
    expect(processInboundWebhook).not.toHaveBeenCalled();
  });

  it('fails closed for a malformed direct-service actor', async () => {
    const { instance, processInboundWebhook } = subject();

    await expect(instance.testInbound(
      { phone: '573109876543', text: 'Hola' },
      { sub: 'forged-actor' } as AuthUser,
    )).rejects.toMatchObject({ response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' } });
    expect(processInboundWebhook).not.toHaveBeenCalled();
  });

  it('allows bounded direct test inbound only for an authorized operator in test mode', async () => {
    const { instance, processInboundWebhook } = subject();

    await expect(instance.testInbound({ phone: '573109876543', text: 'Hola' }, testOperator))
      .resolves.toMatchObject({ processingStatus: 'SUGGESTED_ONLY', noWhatsappReal: true });
    expect(processInboundWebhook).toHaveBeenCalledTimes(1);
  });

  function authorizeLease(instance: SofiaWhatsappQrGatewayService, fencingToken = 1) {
    const internal = instance as unknown as {
      ownership: { ownerHash: string };
      activeLease: {
        sessionName: string;
        ownerHash: string;
        fencingToken: number;
        leaseExpiresAt: string;
      } | null;
    };
    internal.activeLease = {
      sessionName: 'sofia-main',
      ownerHash: internal.ownership.ownerHash,
      fencingToken,
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
  }

  function authorizeBinding(instance: SofiaWhatsappQrGatewayService) {
    const internal = instance as unknown as {
      real: {
        phoneNumber: string | null;
        verifiedBinding: {
          providerAccountId: string;
          businessIdentity: string;
          sessionOwner: string;
        } | null;
      };
    };
    internal.real.phoneNumber = '573001234567';
    internal.real.verifiedBinding = {
      providerAccountId: '573001234567',
      businessIdentity: '123456789012345@lid',
      sessionOwner: 'sofia-main',
    };
  }

  function discoveryFixture() {
    const rows = [{ ...enabledChannel, value: { ...enabledChannel.value } }];
    const { instance } = subject({}, rows);
    authorizeLease(instance);
    authorizeBinding(instance);
    const socket = {
      user: { id: '573001234567@s.whatsapp.net', lid: '123456789012345@lid' },
      groupFetchAllParticipating: jest.fn().mockResolvedValue({
        group: { id: '120363000111222@g.us', subject: 'Cierre 300 123 4567', participants: [{ id: '573009876543@s.whatsapp.net' }] },
      }),
      sendMessage: jest.fn(),
    };
    const internal = instance as unknown as {
      real: { socket: typeof socket; connectionStatus: string };
      ownership: { assertCurrent: jest.Mock };
    };
    internal.real.socket = socket;
    internal.real.connectionStatus = 'CONNECTED';
    internal.ownership.assertCurrent = jest.fn().mockResolvedValue(undefined);
    return { instance, socket, rows, internal };
  }

  it('does not fetch groups when channel policy is paused before discovery', async () => {
    const { instance, socket, rows } = discoveryFixture();
    rows[0]!.value.paused = true;
    await expect(instance.listConnectedGroupsReadOnly()).resolves.toBeNull();
    expect(socket.groupFetchAllParticipating).not.toHaveBeenCalled();
    expect(socket.sendMessage).not.toHaveBeenCalled();
  });

  it('discards groups if channel policy is paused during discovery', async () => {
    const { instance, socket, rows } = discoveryFixture();
    socket.groupFetchAllParticipating.mockImplementationOnce(async () => {
      rows[0]!.value.paused = true;
      return { group: { id: '120363000111222@g.us', subject: 'Cierre' } };
    });
    await expect(instance.listConnectedGroupsReadOnly()).resolves.toBeNull();
    expect(socket.sendMessage).not.toHaveBeenCalled();
  });

  it('discards groups if live provider identity changes during discovery', async () => {
    const { instance, socket } = discoveryFixture();
    socket.groupFetchAllParticipating.mockImplementationOnce(async () => {
      socket.user.id = '573009999999@s.whatsapp.net';
      return { group: { id: '120363000111222@g.us', subject: 'Cierre' } };
    });
    await expect(instance.listConnectedGroupsReadOnly()).resolves.toBeNull();
  });

  it('discards groups when ownership is lost during discovery', async () => {
    const { instance, internal } = discoveryFixture();
    internal.ownership.assertCurrent.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('stale'));
    await expect(instance.listConnectedGroupsReadOnly()).resolves.toBeNull();
  });

  it('redacts group phone labels and excludes participant data', async () => {
    const { instance, socket } = discoveryFixture();
    const result = await instance.listConnectedGroupsReadOnly();
    expect(result?.groups).toEqual([{ jid: '120363000111222@g.us', label: 'Cierre [telefono-redactado]' }]);
    expect(JSON.stringify(result)).not.toContain('573009876543');
    expect(socket.sendMessage).not.toHaveBeenCalled();
  });

  it('normalizes the Baileys device suffix before exact binding', () => {
    const { instance } = subject();
    const internal = instance as unknown as {
      connectedPhoneNumber(socket: unknown): string | null;
    };

    expect(
      internal.connectedPhoneNumber({
        user: { id: '573001234567:42@s.whatsapp.net' },
      }),
    ).toBe('573001234567');
  });

  it('reports CONNECTED only after account, business identity, and owner are independently proven', async () => {
    const { instance } = subject();
    authorizeLease(instance);
    const socket = {
      user: {
        id: '123456789012345:42@lid',
        lid: '123456789012345:42@lid',
        phoneNumber: '573001234567@s.whatsapp.net',
      },
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; phoneNumber: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };
    internal.real.socket = socket;

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.real).toMatchObject({
      connectionStatus: 'CONNECTED',
      phoneNumber: '573001234567',
      verifiedBinding: {
        providerAccountId: '573001234567',
        businessIdentity: '123456789012345@lid',
        sessionOwner: 'sofia-main',
      },
    });
  });

  it('WHATSAPP_QR_DISCOVERY_MODE captures identity once with the global channel enabled, never reaches CONNECTED, and tears the session down', async () => {
    const { instance, auditLog } = subject(
      {
        WHATSAPP_QR_DISCOVERY_MODE: true,
        // Deliberately mismatched/empty vs. safeValues' expected binding —
        // discovery must succeed anyway, since the whole point is capturing
        // the real identity before it's known.
        WHATSAPP_EXPECTED_ACCOUNT_ID: '',
        WHATSAPP_EXPECTED_BUSINESS_IDENTITY: '',
        WHATSAPP_EXPECTED_SESSION_OWNER: '',
      },
      // Discovery can capture unknown binding, but still requires the global channel policy.
      [enabledChannel],
    );
    authorizeLease(instance);
    const socket = {
      user: {
        id: '999888777666555:9@lid',
        lid: '999888777666555:9@lid',
        phoneNumber: '573201112233@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
      getDiscoveryResult(actor: AuthUser): Promise<unknown>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.real.connectionStatus).toBe('DISCOVERY_CAPTURED');
    expect(internal.real.connectionStatus).not.toBe('CONNECTED');
    expect(socket.logout).toHaveBeenCalledTimes(1);
    expect(internal.teardownRealSocket).toHaveBeenCalledWith(true);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SOFIA_QR_DISCOVERY_SESSION_RAN',
        newValues: expect.objectContaining({ valuesSanitized: true, captured: true }),
      }),
    );
    // No raw identity value ever reaches the audit call.
    const discoveryAuditCall = auditLog.mock.calls.find(
      ([entry]: [{ action: string }]) => entry.action === 'SOFIA_QR_DISCOVERY_SESSION_RAN',
    );
    expect(JSON.stringify(discoveryAuditCall)).not.toContain('573201112233');
    expect(JSON.stringify(discoveryAuditCall)).not.toContain('999888777666555');

    await expect(internal.getDiscoveryResult({ ...testOperator, roles: ['supervisor'] }))
      .rejects.toMatchObject({ response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' } });

    const firstRead = (await internal.getDiscoveryResult(testOperator)) as Record<string, unknown>;
    expect(firstRead).toMatchObject({
      accountId: '573201112233',
      businessIdentity: '999888777666555@lid',
      sessionOwner: 'sofia-main',
    });
    // Hallazgo 2 (revisión independiente, 2026-10): la lectura del resultado
    // de descubrimiento debe auditarse (quién/cuándo), nunca el valor crudo.
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SOFIA_QR_DISCOVERY_RESULT_READ',
        userId: testOperator.sub,
        newValues: expect.objectContaining({ available: true, valuesSanitized: true }),
      }),
    );
    const readAuditCall = auditLog.mock.calls.find(
      ([entry]: [{ action: string }]) => entry.action === 'SOFIA_QR_DISCOVERY_RESULT_READ',
    );
    expect(JSON.stringify(readAuditCall)).not.toContain('573201112233');
    expect(JSON.stringify(readAuditCall)).not.toContain('999888777666555');

    // Read-once: the second read must come back empty.
    expect(await internal.getDiscoveryResult(testOperator)).toEqual({ available: false });

    // RBAC defense-in-depth: an actor without role+permission must be rejected,
    // even though the controller already gates this endpoint.
    const unauthorized = { ...testOperator, roles: ['cashier'] };
    await expect(internal.getDiscoveryResult(unauthorized)).rejects.toMatchObject({
      response: { code: 'SOFIA_QR_SESSION_MUTATION_FORBIDDEN' },
    });
  });

  it('Hallazgo 1 (revisión independiente, 2026-10): still tears down a discovery session even when the audit write fails', async () => {
    // Regression: completeDiscoverySession() used to `await this.audit(...)`
    // with no try/catch BEFORE socket.logout()/clearAuthDir()/
    // teardownRealSocket()/releaseSessionOwnership(). If that audit write
    // throws (e.g. Postgres down/timing out — exactly the moment of highest
    // stress during a manual bootstrap), the whole teardown used to be
    // skipped, leaving a real WhatsApp session alive indefinitely. This
    // contradicted the function's own docstring ("cierra la sesión de
    // inmediato"). The fix wraps the audit write in its own try/catch so a
    // failed audit can never block teardown.
    const { instance, auditLog } = subject(
      {
        WHATSAPP_QR_DISCOVERY_MODE: true,
        WHATSAPP_EXPECTED_ACCOUNT_ID: '',
        WHATSAPP_EXPECTED_BUSINESS_IDENTITY: '',
        WHATSAPP_EXPECTED_SESSION_OWNER: '',
      },
      [enabledChannel],
    );
    authorizeLease(instance);
    auditLog.mockRejectedValueOnce(new Error('ECONNREFUSED: audit database unreachable'));
    const socket = {
      user: {
        id: '999888777666555:9@lid',
        lid: '999888777666555:9@lid',
        phoneNumber: '573201112233@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    // Must not throw/reject despite the audit write failing.
    await expect(
      internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1),
    ).resolves.toBeUndefined();

    expect(internal.real.connectionStatus).toBe('DISCOVERY_CAPTURED');
    expect(socket.logout).toHaveBeenCalledTimes(1);
    expect(internal.clearAuthDir).toHaveBeenCalledTimes(1);
    expect(internal.teardownRealSocket).toHaveBeenCalledWith(true);
    expect(internal.releaseSessionOwnership).toHaveBeenCalledTimes(1);
  });

  it('Hallazgo 1 (revisión independiente, 2026-10): still tears down a rejected binding even when the audit write fails', async () => {
    // Same pattern, in rejectConnectedSocket(): a failed audit write must
    // never leave a wrongly-bound real socket alive.
    const { instance, auditLog } = subject();
    authorizeLease(instance);
    auditLog.mockRejectedValueOnce(new Error('ECONNREFUSED: audit database unreachable'));
    const socket = {
      user: {
        id: '123456789012345@lid',
        phoneNumber: '573009999999:7@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await expect(
      internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1),
    ).resolves.toBeUndefined();

    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: 'WHATSAPP_PROVIDER_ACCOUNT_MISMATCH',
    });
    expect(socket.logout).toHaveBeenCalledTimes(1);
    expect(internal.clearAuthDir).toHaveBeenCalledTimes(1);
    expect(internal.teardownRealSocket).toHaveBeenCalledWith(false);
    expect(internal.releaseSessionOwnership).toHaveBeenCalledTimes(1);
  });

  it('Hallazgo 6 (revisión independiente, 2026-10): completeDiscoverySession cancels a pending reconnect timer', async () => {
    // Regression: a reconnectTimer armed by a previous connection/close
    // event must not survive a discovery teardown — otherwise a stale
    // performReconnect() could fire later and bootstrap a new real socket
    // behind the operator's back.
    const { instance } = subject(
      {
        WHATSAPP_QR_DISCOVERY_MODE: true,
        WHATSAPP_EXPECTED_ACCOUNT_ID: '',
        WHATSAPP_EXPECTED_BUSINESS_IDENTITY: '',
        WHATSAPP_EXPECTED_SESSION_OWNER: '',
      },
      [enabledChannel],
    );
    authorizeLease(instance);
    const socket = {
      user: {
        id: '999888777666555:9@lid',
        lid: '999888777666555:9@lid',
        phoneNumber: '573201112233@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string };
      reconnectTimer: NodeJS.Timeout | null;
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);
    // Simulate a reconnect timer left over from a prior close event.
    internal.reconnectTimer = setTimeout(() => {}, 60_000);

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.reconnectTimer).toBeNull();
  });

  it('getStatus() surfaces the discovery QR when the global channel is enabled and Sofia is paused', async () => {
    const { instance } = subject({ WHATSAPP_QR_DISCOVERY_MODE: true }, [
      enabledChannel,
      { key: 'SOFIA_GLOBAL_PAUSED', value: { paused: true } },
    ]);
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; qrImageDataUrl: string | null };
    };
    internal.real.socket = { user: {} };
    internal.real.connectionStatus = 'QR_READY';
    internal.real.qrImageDataUrl = 'data:image/png;base64,fake-qr-for-test';

    const status = await instance.getStatus();

    expect(status).toMatchObject({
      status: 'QR_READY',
      qrAvailable: true,
      qrImageDataUrl: 'data:image/png;base64,fake-qr-for-test',
      adapterReal: true,
      connected: false,
    });
  });

  it('the session-storage write test actually round-trips through the real filesystem', async () => {
    // Regression for a real bug found running the canary end-to-end: the
    // write-test opened the probe file with 'wx' (write-only, exclusive
    // create) and then tried to .read() from that same handle — Node
    // always throws EBADF for that, so ensureSessionStorageReady(true)
    // failed unconditionally for every real connect() attempt. No prior
    // test exercised the real filesystem here, so it went uncaught.
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sofia-qr-storage-test-'));
    try {
      const { instance } = subject({
        WHATSAPP_QR_SESSION_PATH: tmpRoot,
        WHATSAPP_QR_SESSION_NAME: 'storage-write-test',
      });
      const internal = instance as unknown as {
        ensureSessionStorageReady(writeTest: boolean): Promise<{ ok: boolean; error: string | null }>;
      };

      const result = await internal.ensureSessionStorageReady(true);

      expect(result).toEqual({ ok: true, error: null });
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects a normal (non-discovery) connection when the global channel policy is absent', async () => {
    const { instance } = subject({}, []);
    authorizeLease(instance);
    const socket = {
      user: {
        id: '123456789012345:42@lid',
        lid: '123456789012345:42@lid',
        phoneNumber: '573001234567@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: 'CHANNEL_DISABLED',
    });
  });

  it('leaves normal binding enforcement untouched when WHATSAPP_QR_DISCOVERY_MODE is off (default)', async () => {
    const { instance } = subject();
    authorizeLease(instance);
    const socket = {
      user: {
        id: '123456789012345:42@lid',
        lid: '123456789012345:42@lid',
        phoneNumber: '573001234567@s.whatsapp.net',
      },
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; phoneNumber: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };
    internal.real.socket = socket;

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    // Identical assertion to the pre-existing "reports CONNECTED..." test —
    // proves discovery-mode support did not change the default code path.
    expect(internal.real).toMatchObject({
      connectionStatus: 'CONNECTED',
      phoneNumber: '573001234567',
    });
  });

  it('fails closed when Baileys does not expose a distinct business identity', async () => {
    const { instance } = subject();
    authorizeLease(instance);
    const socket = {
      user: { id: '573001234567:42@s.whatsapp.net' },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: 'WHATSAPP_BUSINESS_IDENTITY_EVIDENCE_MISSING',
    });
    expect(socket.logout).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the fenced session-owner evidence is missing', async () => {
    const { instance } = subject();
    const socket = {
      user: {
        id: '123456789012345@lid',
        phoneNumber: '573001234567@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: 'WHATSAPP_SESSION_OWNER_EVIDENCE_MISSING',
    });
    expect(socket.logout).toHaveBeenCalledTimes(1);
  });

  it('rejects and cleans a socket whose connected account does not match', async () => {
    const { instance, auditLog } = subject();
    authorizeLease(instance);
    const socket = {
      user: {
        id: '123456789012345@lid',
        phoneNumber: '573009999999:7@s.whatsapp.net',
      },
      logout: jest.fn().mockResolvedValue(undefined),
    };
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealConnectionUpdate(update: unknown, socket: unknown, fencingToken: number): Promise<void>;
      clearAuthDir(): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    internal.real.socket = socket;
    jest.spyOn(internal, 'clearAuthDir').mockResolvedValue(undefined);
    jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await internal.onRealConnectionUpdate({ connection: 'open' }, socket, 1);

    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: 'WHATSAPP_PROVIDER_ACCOUNT_MISMATCH',
    });
    expect(socket.logout).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SOFIA_QR_CONNECTED_BINDING_REJECTED' }),
    );
  });

  it('uses a PN remoteJidAlt for an inbound LID without exposing the LID as a phone', async () => {
    const { instance, processInboundWebhook } = subject();
    const internal = instance as unknown as {
      real: {
        phoneNumber: string | null;
        verifiedBinding: {
          providerAccountId: string;
          businessIdentity: string;
          sessionOwner: string;
        } | null;
      };
      onRealMessagesUpsert(payload: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };
    authorizeBinding(instance);
    jest
      .spyOn(instance as never, 'runFencedOwnerEffect' as never)
      .mockImplementation((async (_socket: unknown, _token: number, operation: () => unknown) =>
        operation()) as never);

    await internal.onRealMessagesUpsert(
      {
        messages: [
          {
            key: {
              id: 'lid-message-1',
              fromMe: false,
              remoteJid: '123456789012345@lid',
              remoteJidAlt: '573109876543:9@s.whatsapp.net',
            },
            message: { conversation: 'Hola' },
            messageTimestamp: 1_786_000_000,
          },
        ],
      },
      {} as never,
      1,
    );

    expect(processInboundWebhook).toHaveBeenCalledWith(
      'qr_gateway',
      expect.objectContaining({
        providerAccountId: '573001234567',
        businessIdentity: '123456789012345@lid',
        sessionOwner: 'sofia-main',
        phone: '573109876543',
        text: 'Hola',
      }),
      expect.any(Object),
      { trustedBaileysTransport: true },
    );
  });

  it('rejects LID inbound without a PN alternative and never invokes processing', async () => {
    const { instance, processInboundWebhook } = subject();
    authorizeBinding(instance);
    const internal = instance as unknown as {
      onRealMessagesUpsert(payload: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };
    jest
      .spyOn(instance as never, 'runFencedOwnerEffect' as never)
      .mockImplementation((async (_socket: unknown, _token: number, operation: () => unknown) =>
        operation()) as never);

    await internal.onRealMessagesUpsert(
      {
        messages: [
          {
            key: { id: 'lid-message-2', fromMe: false, remoteJid: '123456789012345@lid' },
            message: { conversation: 'Ignorar' },
          },
        ],
      },
      {} as never,
      1,
    );

    expect(processInboundWebhook).not.toHaveBeenCalled();
  });

  it.each([
    ['573109876543:9@s.whatsapp.net', true],
    ['123456789012345@lid', false],
    ['1234567890@g.us', false],
    [null, false],
  ])('uses only a valid stored PN for LID fallback (%s)', async (mapped, allowed) => {
    const { instance, processInboundWebhook } = subject();
    authorizeBinding(instance);
    const internal = instance as unknown as {
      onRealMessagesUpsert(payload: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };
    const getPNForLID = jest.fn().mockResolvedValue(mapped);
    jest.spyOn(instance as never, 'runFencedOwnerEffect' as never)
      .mockImplementation((async (_socket: unknown, _token: number, operation: () => unknown) => operation()) as never);
    await internal.onRealMessagesUpsert({ messages: [{
      key: { id: 'stored-lid', fromMe: false, remoteJid: '123456789012345:3@lid' },
      message: { conversation: 'Fixture' },
    }] }, { signalRepository: { lidMapping: { getPNForLID } } }, 1);
    expect(getPNForLID).toHaveBeenCalledWith('123456789012345@lid');
    if (allowed) expect(processInboundWebhook).toHaveBeenCalledWith('qr_gateway', expect.objectContaining({ phone: '573109876543' }), expect.any(Object), { trustedBaileysTransport: true });
    else expect(processInboundWebhook).not.toHaveBeenCalled();
  });

  it('fails closed when the provider reverse mapping rejects', async () => {
    const { instance, processInboundWebhook } = subject();
    authorizeBinding(instance);
    const internal = instance as unknown as {
      onRealMessagesUpsert(payload: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };
    const getPNForLID = jest.fn().mockRejectedValue(Error('fixture unavailable'));
    await internal.onRealMessagesUpsert({ messages: [{ key: { id: 'unavailable-lid', fromMe: false, remoteJid: '123456789012345@lid' }, message: { conversation: 'Fixture' } }] }, { signalRepository: { lidMapping: { getPNForLID } } }, 1);
    expect(processInboundWebhook).not.toHaveBeenCalled();
  });

  it('does not treat a PN alternate on a group or unknown JID as a direct customer', async () => {
    const { instance, processInboundWebhook } = subject();
    authorizeBinding(instance);
    const internal = instance as unknown as {
      onRealMessagesUpsert(payload: unknown, socket: unknown, fencingToken: number): Promise<void>;
    };

    await internal.onRealMessagesUpsert(
      {
        messages: [
          {
            key: {
              id: 'group-message',
              fromMe: false,
              remoteJid: '1234567890@g.us',
              remoteJidAlt: '573109876543@s.whatsapp.net',
            },
            message: { conversation: 'No es chat individual' },
          },
        ],
      },
      {} as never,
      1,
    );

    expect(processInboundWebhook).not.toHaveBeenCalled();
  });

  it.each([
    [{ WHATSAPP_QR_ALLOW_RECEIVE: false }, [enabledChannel], 'QR_RECEIVE_DISABLED'],
    [{}, [], 'CHANNEL_DISABLED'],
    [{}, [{ ...enabledChannel, value: { ...enabledChannel.value, enabled: false } }], 'CHANNEL_DISABLED'],
    [{}, [{ ...enabledChannel, value: { ...enabledChannel.value, paused: true } }], 'CHANNEL_PAUSED'],
  ])('stops a live socket before inbound processing for %j / %j', async (overrides, rows, reason) => {
    const { instance, processInboundWebhook, auditLog } = subject(overrides, rows);
    const internal = instance as unknown as {
      real: { socket: unknown; connectionStatus: string; lastErrorCode: string | null };
      onRealMessagesUpsert(payload: unknown, socket: unknown, fencingToken: number): Promise<void>;
      teardownRealSocket(resetPhone: boolean): Promise<void>;
      releaseSessionOwnership(): Promise<void>;
    };
    const socket = {};
    internal.real.socket = socket;
    const teardown = jest.spyOn(internal, 'teardownRealSocket').mockResolvedValue(undefined);
    const release = jest.spyOn(internal, 'releaseSessionOwnership').mockResolvedValue(undefined);

    await internal.onRealMessagesUpsert(
      {
        messages: [
          {
            key: {
              id: 'blocked-message',
              fromMe: false,
              remoteJid: '573109876543@s.whatsapp.net',
            },
            message: { conversation: 'No procesar' },
          },
        ],
      },
      socket,
      1,
    );

    expect(processInboundWebhook).not.toHaveBeenCalled();
    expect(internal.real).toMatchObject({
      connectionStatus: 'FAILED',
      lastErrorCode: reason,
    });
    expect(teardown).toHaveBeenCalledWith(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SOFIA_QR_INBOUND_BLOCKED' }),
    );
  });
});
