import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { SecureCommandError } from '../secure-command/secure-command.errors';
import type { SecureCommandService } from '../secure-command/secure-command.service';
import type { CommandRecord, CommandResultRecord } from '../secure-command/secure-command.types';
import { SofiaRuntimeSafetyService } from '../sofia/runtime-safety/sofia-runtime-safety.service';
import type { HermesWhatsappProvider } from '../sofia/whatsapp/hermes-whatsapp.provider';
import { NullWhatsappProvider } from '../sofia/whatsapp/null-whatsapp.provider';
import type { SofiaWhatsappQrGatewayProvider } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.provider';
import type { WhatsappMessagePolicyService } from '../sofia/whatsapp/production/whatsapp-message-policy.service';
import { WhatsappOutboundCommandHandler } from '../sofia/whatsapp/production/whatsapp-outbound-command.handler';
import { WhatsappOutboundGateway } from '../sofia/whatsapp/production/whatsapp-outbound.gateway';
import type { WhatsappProductionRepository } from '../sofia/whatsapp/production/whatsapp-production.repository';
import { WhatsappProviderFactory } from '../sofia/whatsapp/whatsapp-provider.factory';
import { SecureCommandExecutionAdapter } from './notification-dispatch.ports';

// PR #39 direct gates, rescued for #55. No AppModule, database, dotenv or network clients.
describe('Wave 2B supervised harness: handler, gateway and provider gates (unit)', () => {
  function harness() {
    const config = new ConfigService({
      NODE_ENV: 'test',
      WHATSAPP_MODE: 'disabled',
      WHATSAPP_PROVIDER: 'none',
      SOFIA_WHATSAPP_OUTBOUND_HANDLER_ENABLED: false,
      HERMES_BASE_URL: '',
      HERMES_API_TOKEN: '',
      HERMES_WEBHOOK_SECRET: '',
      SOFIA_AUTO_REPLY_ENABLED: false,
      SOFIA_AUTO_REPLY_MIN_CONFIDENCE: 0.82,
      SOFIA_HUMAN_HANDOFF_ENABLED: true,
      SOFIA_REPLY_OUTSIDE_HOURS: false,
      HERMES_MAX_RETRIES: 3,
      SOFIA_WHATSAPP_DEDUP_TTL_MINUTES: 1440,
    });
    const prisma = { setting: { findMany: jest.fn().mockResolvedValue([]) } };
    const safety = new SofiaRuntimeSafetyService(
      prisma as unknown as PrismaService,
      { log: jest.fn() } as unknown as AuditService,
      config,
    );
    const realProvider = {
      sendTextMessage: jest.fn().mockRejectedValue(new Error('Real provider access forbidden in harness')),
      sendMediaMessage: jest.fn().mockRejectedValue(new Error('Real provider access forbidden in harness')),
    };
    const nullProvider = new NullWhatsappProvider();
    const factory = new WhatsappProviderFactory(
      config,
      null,
      realProvider as unknown as HermesWhatsappProvider,
      realProvider as unknown as SofiaWhatsappQrGatewayProvider,
      nullProvider,
    );
    const gateway = new WhatsappOutboundGateway(config, safety, factory);
    const repository = {
      outboundForCommand: jest.fn(),
      bindOutboundCommand: jest.fn(),
      completeOutbound: jest.fn(),
    };
    const policy = { outbound: jest.fn() };
    const handler = new WhatsappOutboundCommandHandler(
      config,
      repository as unknown as WhatsappProductionRepository,
      policy as unknown as WhatsappMessagePolicyService,
      gateway,
    );
    return { handler, gateway, factory, nullProvider, repository, policy, realProvider };
  }

  function command(overrides: Partial<CommandRecord> = {}): CommandRecord {
    return {
      id: 'w2b-synthetic-command', commandType: 'SOFIA_SEND_WHATSAPP', scope: 'whatsapp_notification',
      idempotencyKey: 'w2b-synthetic-key', status: 'EXECUTING', actorId: 'notification-outbox',
      actorType: 'SYSTEM', actorRoles: ['system'], source: 'notification_outbox',
      targetType: 'WhatsappOutboundMessage', targetId: 'w2b-outbound', expectedVersion: '0',
      payloadHash: 'w2b-payload-hash', policyHash: 'w2b-policy-hash', releaseVersion: 'test',
      correlationId: null, traceId: null, claimOwnerHash: null, leaseExpiresAt: null,
      expiresAt: new Date(Date.now() + 60_000), claimedAt: null, completedAt: null,
      failureClass: null, failureCode: null, retryable: false, version: 0, result: null,
      ...overrides,
    };
  }

  it('GATE 4: refuses an outbound command before persistence, policy or gateway access', async () => {
    const { handler, gateway, repository, policy } = harness();
    const send = jest.spyOn(gateway, 'send');
    const blocked = handler.execute(command());
    await expect(blocked).rejects.toBeInstanceOf(ForbiddenException);
    await expect(blocked).rejects.toMatchObject({
      response: { code: 'SOFIA_COMMAND_POLICY_BLOCKED' },
    });
    expect(repository.outboundForCommand).not.toHaveBeenCalled();
    expect(repository.bindOutboundCommand).not.toHaveBeenCalled();
    expect(repository.completeOutbound).not.toHaveBeenCalled();
    expect(policy.outbound).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('GATE 4b: also refuses a non-outbound command without touching persistence', async () => {
    const { handler, repository } = harness();
    await expect(handler.execute(command({ commandType: 'SOFIA_INTERNAL_VALIDATE' }))).rejects.toMatchObject({
      response: { code: 'SOFIA_COMMAND_POLICY_BLOCKED' },
    });
    expect(repository.outboundForCommand).not.toHaveBeenCalled();
  });

  it('GATE 6: refuses both providers before provider lookup or any send', async () => {
    const { gateway, factory, realProvider } = harness();
    const lookup = jest.spyOn(factory, 'getProvider');
    for (const provider of ['qr_gateway', 'hermes'] as const) {
      await expect(gateway.send({
        provider, to: 'synthetic-recipient', body: 'must-not-send', mediaUrl: null,
        idempotencyKey: `w2b-gate6-${provider}`,
      })).rejects.toMatchObject({ response: { code: 'WHATSAPP_REAL_SEND_DISABLED' } });
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(realProvider.sendTextMessage).not.toHaveBeenCalled();
    expect(realProvider.sendMediaMessage).not.toHaveBeenCalled();
  });

  it('GATE 7: falls back to the real NullWhatsappProvider when Hermes is unconfigured', async () => {
    const { factory, nullProvider, realProvider } = harness();
    const provider = factory.getProvider('hermes');
    expect(provider).toBe(nullProvider);
    await expect(provider.sendTextMessage({
      to: 'synthetic-recipient', body: 'must-not-send', idempotencyKey: 'w2b-gate7',
    })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(realProvider.sendTextMessage).not.toHaveBeenCalled();
  });

  it('GATE 7b: reports the isolated provider configuration as safe by default', () => {
    expect(harness().factory.getStatus()).toMatchObject({
      mode: 'disabled', provider: 'none', safeByDefault: true, hermesConfigured: false,
    });
  });

  describe('#55 result classification (simulated SecureCommand outcomes, never real sends)', () => {
    function execution() {
      // Null is a deliberately malformed boundary response, never a valid sent confirmation.
      type SimulatedOutcome = {
        command: CommandRecord;
        result: CommandResultRecord | null;
        replayed: boolean;
      };
      const execute = jest.fn<Promise<SimulatedOutcome>, Parameters<SecureCommandService['execute']>>();
      const adapter = new SecureCommandExecutionAdapter({ execute } as unknown as SecureCommandService);
      return { adapter, execute };
    }

    function outcome(resultCode: string | null, replayed = false) {
      const result: CommandResultRecord | null = resultCode === null ? null : {
        id: 'w2b-result', commandId: 'w2b-synthetic-command', resultCode,
        sanitizedPayload: {}, resultHash: 'synthetic-result-hash', domainReferenceIds: ['w2b-outbound'],
        completedAt: new Date(), redactionVersion: 1,
      };
      return { command: command({ status: 'SUCCEEDED', result }), result, replayed };
    }

    it.each([false, true])('classifies WHATSAPP_SENT as DISPATCHED, replayed=%s', async (replayed) => {
      const { adapter, execute } = execution();
      execute.mockResolvedValue(outcome('WHATSAPP_SENT', replayed));
      await expect(adapter.execute({ notificationIntentId: 'w2b-intent', secureCommandId: 'w2b-synthetic-command' }))
        .resolves.toEqual({ status: 'DISPATCHED', replayed });
      expect(execute).toHaveBeenCalledWith({
        commandId: 'w2b-synthetic-command',
        actor: { actorId: 'notification-outbox', actorType: 'SYSTEM', roles: ['system'] },
        claimOwner: 'notification-dispatch:w2b-intent',
      });
    });

    it.each([
      ['WHATSAPP_PROVIDER_REJECTED', 'WHATSAPP_PROVIDER_REJECTED'],
      [null, 'SOFIA_COMMAND_RESULT_MISSING'],
    ])('never treats a resolved command with result %s as a successful send', async (resultCode, errorCode) => {
      const { adapter, execute } = execution();
      execute.mockResolvedValue(outcome(resultCode));
      await expect(adapter.execute({ notificationIntentId: 'w2b-intent', secureCommandId: 'w2b-synthetic-command' }))
        .resolves.toEqual({ status: 'BLOCKED', observation: 'COMMAND_REJECTED', errorCode });
    });

    it('classifies approval pending as deferrable, not a terminal rejection', async () => {
      const { adapter, execute } = execution();
      execute.mockRejectedValue(new SecureCommandError('SOFIA_COMMAND_APPROVAL_REQUIRED'));
      await expect(adapter.execute({ notificationIntentId: 'w2b-intent', secureCommandId: 'w2b-synthetic-command' }))
        .resolves.toEqual({
          status: 'BLOCKED', observation: 'COMMAND_PENDING', errorCode: 'SOFIA_COMMAND_APPROVAL_REQUIRED',
        });
    });
  });
});
