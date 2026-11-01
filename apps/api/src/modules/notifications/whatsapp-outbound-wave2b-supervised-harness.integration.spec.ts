import type { INestApplication } from '@nestjs/common';
import { CustomerConsentChannel, CustomerConsentPurpose } from '@prisma/client';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaService } from '../../prisma/prisma.service';
import { resetDatabase, seedTestData } from '../../tests/helpers/test-data';
import { SecureCommandService } from '../secure-command/secure-command.service';
import { SofiaRuntimeSafetyService } from '../sofia/runtime-safety/sofia-runtime-safety.service';
import { WhatsappOutboundCommandHandler } from '../sofia/whatsapp/production/whatsapp-outbound-command.handler';
import { WhatsappOutboundGateway } from '../sofia/whatsapp/production/whatsapp-outbound.gateway';
import { NotificationCommandExecutionService } from './notification-command-execution.service';
import {
  SecureCommandNotificationAdapter,
  WhatsappNotificationDispatchPolicyAdapter,
} from './notification-dispatch.ports';
import { NotificationIntentConsumerService } from './notification-intent-consumer.service';
import { PrismaNotificationOutboundMaterializer } from './notification-outbound-materializer';
import { NotificationOutboxService } from './notification-outbox.service';
import type { NotificationReconciliationCandidate } from './persistence/notification-intent.repository';

// PR #39 gates 0-3, adapted to #55. Gates 4/6/7 live in the companion unit harness.
// Gate 5 requires an enabled outbound handler: it remains intentionally unreachable.
describe('Wave 2B supervised harness: real notification pipeline, real provider OFF', () => {
  let app: INestApplication | undefined;
  let closeApp: typeof import('../../tests/helpers/test-app')['closeTestApp'] | undefined;
  let prisma: PrismaService;
  let outbox: NotificationOutboxService;
  let materializer: PrismaNotificationOutboundMaterializer;
  let commands: SecureCommandNotificationAdapter;
  let executor: NotificationCommandExecutionService;
  let secureCommands: SecureCommandService;
  let commandHandler: WhatsappOutboundCommandHandler;
  let gateway: WhatsappOutboundGateway;
  let dispatchPolicy: WhatsappNotificationDispatchPolicyAdapter;
  let runtimeSafety: SofiaRuntimeSafetyService;

  beforeAll(async () => {
    const target = process.env.TEST_DATABASE_URL;
    const url = target ? new URL(target) : null;
    if (process.env.NODE_ENV !== 'test' || !url || process.env.DATABASE_URL !== target ||
        !['postgresql:', 'postgres:'].includes(url.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        !/^\/[a-zA-Z0-9_]+_test$/.test(url.pathname) || existsSync(resolve('.env'))) {
      throw new Error('Wave 2B requires matching explicit loopback test DB URLs and no cwd .env file.');
    }
    const disabledFlags = [
      'SOFIA_WHATSAPP_OUTBOUND_HANDLER_ENABLED', 'NOTIFICATION_OUTBOX_WORKER_ENABLED',
      'WHATSAPP_QR_ALLOW_REAL_SEND', 'WHATSAPP_QR_ENABLED', 'WHATSAPP_INTERNAL_ENABLED',
      'SOFIA_AUTO_REPLY_ENABLED', 'SOFIA_AUTO_SAFE_ENABLED', 'SOFIA_PRODUCTION_ENABLED',
    ];
    if (disabledFlags.some((key) => !['', 'false', '0'].includes((process.env[key] ?? '').trim().toLowerCase())) ||
        ['HERMES_API_TOKEN', 'HERMES_WEBHOOK_SECRET', 'HERMES_BASE_URL', 'DEEPSEEK_API_KEY', 'BOLD_API_KEY']
          .some((key) => Boolean(process.env[key]))) {
      throw new Error('Wave 2B harness refuses enabled operational flags or external provider credentials.');
    }
    // Delay AppModule/config loading until the isolated target and safe environment are checked.
    const helpers = await import('../../tests/helpers/test-app');
    closeApp = helpers.closeTestApp;
    const testApp = await helpers.createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    const database = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    expect(database).toEqual([{ name: url.pathname.slice(1) }]);
    outbox = app.get(NotificationOutboxService);
    materializer = app.get(PrismaNotificationOutboundMaterializer);
    commands = app.get(SecureCommandNotificationAdapter);
    executor = app.get(NotificationCommandExecutionService);
    secureCommands = app.get(SecureCommandService);
    commandHandler = app.get(WhatsappOutboundCommandHandler);
    gateway = app.get(WhatsappOutboundGateway);
    dispatchPolicy = app.get(WhatsappNotificationDispatchPolicyAdapter);
    runtimeSafety = app.get(SofiaRuntimeSafetyService);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (closeApp) await closeApp(app);
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await resetDatabase(prisma);
    jest.spyOn(secureCommands, 'execute');
    jest.spyOn(commandHandler, 'execute');
    jest.spyOn(gateway, 'send');
  });

  afterEach(() => {
    if (commandHandler) expect(commandHandler.execute).not.toHaveBeenCalled();
    if (gateway) expect(gateway.send).not.toHaveBeenCalled();
  });

  function inspectPastGateZero() {
    // Only the test adapter decision is stubbed to inspect SecureCommand behind gate 0.
    // RuntimeSafety remains real and disabled; this is NOT an allowed production send.
    jest.spyOn(dispatchPolicy, 'evaluate').mockResolvedValue({
      allowed: true, reasonCode: 'WAVE2B_TEST_ONLY_POLICY_DECISION',
      consentVersion: null, handoffVersion: 0,
    });
  }

  async function createIntent(sourceEventId: string) {
    const account = await prisma.whatsappProviderAccount.create({
      data: {
        provider: 'qr_gateway', status: 'VERIFIED_RECEIVE_ONLY',
        externalAccountHash: createHash('sha256').update(`w2b-external:${sourceEventId}`).digest('hex'),
        businessIdentityHash: createHash('sha256').update(`w2b-business:${sourceEventId}`).digest('hex'),
        sessionOwnerHash: createHash('sha256').update(`w2b-session:${sourceEventId}`).digest('hex'),
      },
    });
    const phone = '+57' + '300' + '0000099'; // Synthetic fixture, never a real recipient.
    const conversation = await prisma.whatsappConversation.create({
      data: {
        phone, provider: account.provider, mode: 'receive_only', sofiaEnabled: true,
        humanStatus: 'SOFIA_ACTIVE', status: 'ACTIVE', handoffVersion: 0,
      },
    });
    const body = 'Tu pedido esta listo para recoger.';
    return outbox.enqueue({
      eventType: 'READY_FOR_PICKUP', sourceEventId, aggregateType: 'ORDER_TICKET',
      aggregateId: `ticket:${sourceEventId}`, aggregateVersion: 1, customerId: null,
      conversationId: conversation.id, channel: CustomerConsentChannel.WHATSAPP,
      purpose: CustomerConsentPurpose.SERVICE,
      factEnvelope: {
        conversationId: conversation.id, accountId: account.id,
        recipientIdentityHash: createHash('sha256').update(phone).digest('hex'),
        expectedConversationVersion: 0, body,
        bodyHash: createHash('sha256').update(body).digest('hex'),
      },
      policyOutcome: 'ALLOWED', expiresAt: new Date(Date.now() + 10 * 60_000),
    });
  }

  function consumer() {
    return new NotificationIntentConsumerService(outbox, dispatchPolicy, materializer, commands);
  }

  async function candidateOf(id: string): Promise<NotificationReconciliationCandidate> {
    const intent = await prisma.notificationIntent.findUniqueOrThrow({ where: { id } });
    return {
      id: intent.id, status: intent.status as NotificationReconciliationCandidate['status'],
      version: intent.version, attempts: intent.attempts,
      secureCommandId: intent.secureCommandId, outboundMessageId: intent.outboundMessageId,
    };
  }

  async function approve(commandId: string) {
    const seed = await seedTestData(prisma);
    const command = await prisma.sofiaCommand.findUniqueOrThrow({ where: { id: commandId } });
    return secureCommands.approve({
      commandId, approver: { actorId: seed.adminUser.id, actorType: 'USER', roles: ['admin'] },
      binding: {
        payloadHash: command.payloadHash, expectedVersion: command.expectedVersion,
        targetType: command.targetType, targetId: command.targetId, source: command.source,
      },
      expiresAt: new Date(command.expiresAt.getTime() - 1_000),
      reasonCode: 'WAVE2B_HARNESS_SUPERVISED_APPROVAL', policyReference: 'WAVE2B_HARNESS',
    });
  }

  it('GATE 0: suppresses outbound before materializing a command in the unmocked safe environment', async () => {
    const intent = await createIntent('w2b-gate0');
    await expect(consumer().consume(intent.id, 'w2b-worker-0', new Date())).resolves.toMatchObject({
      state: 'SUPPRESSED', reasonCode: 'WHATSAPP_REAL_SEND_DISABLED', secureCommandId: null,
    });
    await expect(prisma.notificationIntent.findUniqueOrThrow({ where: { id: intent.id } })).resolves.toMatchObject({
      status: 'SUPPRESSED', secureCommandId: null, outboundMessageId: null,
    });
    expect(await prisma.sofiaCommand.count()).toBe(0);
    expect(await prisma.whatsappOutboundMessage.count()).toBe(0);
    expect(secureCommands.execute).not.toHaveBeenCalled();
  });

  it('GATE 1: defers approval pending, retaining a live COMMAND_PENDING intent without claiming the command', async () => {
    inspectPastGateZero();
    const intent = await createIntent('w2b-gate1');
    await expect(consumer().consume(intent.id, 'w2b-worker-1', new Date())).resolves.toMatchObject({ state: 'COMMAND_PENDING' });
    const candidate = await candidateOf(intent.id);
    await expect(executor.dispatch(candidate, new Date())).resolves.toEqual({
      notificationIntentId: intent.id, state: 'DEFERRED', reasonCode: 'SOFIA_COMMAND_APPROVAL_REQUIRED',
    });
    await expect(prisma.notificationIntent.findUniqueOrThrow({ where: { id: intent.id } })).resolves.toMatchObject({
      status: 'COMMAND_PENDING', attempts: candidate.attempts + 1,
      secureCommandId: candidate.secureCommandId, outboundMessageId: candidate.outboundMessageId,
      nextRetryAt: expect.any(Date),
    });
    await expect(prisma.sofiaCommand.findUniqueOrThrow({ where: { id: candidate.secureCommandId! } })).resolves.toMatchObject({
      status: 'APPROVAL_REQUIRED', claimedAt: null,
    });
    expect(secureCommands.execute).toHaveBeenCalledTimes(1);
    expect(await prisma.sofiaCommandAttempt.count()).toBe(0);
    expect(await prisma.sofiaCommandResult.count()).toBe(0);
  });

  it('GATE 2: a real bound admin approval still cannot bypass the disabled command policy', async () => {
    inspectPastGateZero();
    const intent = await createIntent('w2b-gate2');
    await consumer().consume(intent.id, 'w2b-worker-2', new Date());
    const candidate = await candidateOf(intent.id);
    await approve(candidate.secureCommandId!);
    expect(await prisma.sofiaCommandApproval.count({
      where: { commandId: candidate.secureCommandId!, status: 'APPROVED' },
    })).toBe(1);
    await expect(executor.dispatch(await candidateOf(intent.id), new Date())).resolves.toEqual({
      notificationIntentId: intent.id, state: 'FAILED', reasonCode: 'SOFIA_COMMAND_POLICY_BLOCKED',
    });
    await expect(prisma.sofiaCommand.findUniqueOrThrow({ where: { id: candidate.secureCommandId! } })).resolves.toMatchObject({
      status: 'APPROVED', claimedAt: null,
    });
    await expect(prisma.notificationIntent.findUniqueOrThrow({ where: { id: intent.id } })).resolves.toMatchObject({ status: 'FAILED' });
    expect(secureCommands.execute).toHaveBeenCalledTimes(1);
    expect(await prisma.sofiaCommandAttempt.count()).toBe(0);
    expect(await prisma.sofiaCommandResult.count()).toBe(0);
  });

  it('GATE 3: the real runtime safety service keeps all effective productive capabilities disabled', async () => {
    await expect(runtimeSafety.getState()).resolves.toMatchObject({
      effective: {
        realSendingEnabled: false, autoReplyEnabled: false, autoSafeEnabled: false,
        productionEnabled: false, whatsappCanMarkPaid: false,
      },
    });
  });

  it('#55: an approval after the first deferral is observed, but never becomes a successful send', async () => {
    inspectPastGateZero();
    const intent = await createIntent('w2b-defer-then-approve');
    await consumer().consume(intent.id, 'w2b-worker-approval', new Date());
    const candidate = await candidateOf(intent.id);
    await expect(executor.dispatch(candidate, new Date())).resolves.toMatchObject({ state: 'DEFERRED' });
    await approve(candidate.secureCommandId!);
    await expect(executor.dispatch(await candidateOf(intent.id), new Date())).resolves.toMatchObject({
      state: 'FAILED', reasonCode: 'SOFIA_COMMAND_POLICY_BLOCKED',
    });
    expect(secureCommands.execute).toHaveBeenCalledTimes(2);
    expect(await prisma.sofiaCommandResult.count()).toBe(0);
    expect(await prisma.whatsappOutboundMessage.count({ where: { status: 'SENT' } })).toBe(0);
  });
});
