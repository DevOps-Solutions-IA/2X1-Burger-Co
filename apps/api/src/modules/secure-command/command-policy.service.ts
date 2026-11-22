import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { COMMAND_REPOSITORY, COMMAND_RUNTIME_SAFETY, type CommandRepository, type CommandRuntimeSafety } from './ports/command-repository.port';
import { CommandHandlerRegistry } from './command-handler.registry';
import { SecureCommandError } from './secure-command.errors';
import type { CommandActor, CommandPolicyDefinition, CommandPolicyStage, CommandRecord } from './secure-command.types';
import { WhatsappTransactionalRuntimeGate } from '../whatsapp-channel/whatsapp-transactional-runtime-gate.service';

@Injectable()
export class CommandPolicyService {
  constructor(
    @Inject(COMMAND_REPOSITORY) private readonly repository: CommandRepository,
    @Inject(COMMAND_RUNTIME_SAFETY) private readonly safety: CommandRuntimeSafety,
    private readonly registry: CommandHandlerRegistry,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  definition(commandType: string) {
    return this.registry.definition(commandType);
  }

  policyHash(definition: CommandPolicyDefinition) {
    return createHash('sha256').update(JSON.stringify({
      version: 1,
      commandType: definition.commandType,
      enabled: definition.enabled,
      operational: definition.operational,
      approvalRequired: definition.approvalRequired,
      allowedSources: [...definition.allowedSources].sort(),
      allowedRoles: [...definition.allowedRoles].sort(),
      requiredPermission: definition.requiredPermission,
      receiveWhileDisabled: definition.receiveWhileDisabled === true,
    })).digest('hex');
  }

  async assertAllowed(input: {
    command: Pick<CommandRecord, 'commandType' | 'source' | 'expiresAt' | 'releaseVersion' | 'actorId'> & Partial<Pick<CommandRecord, 'scope'>>;
    actor: CommandActor;
    stage: CommandPolicyStage;
    now?: Date;
  }) {
    const definition = this.definition(input.command.commandType);
    const now = input.now ?? new Date();
    if (input.command.commandType === 'WHATSAPP_SEND_TRANSACTIONAL') {
      if (!definition.enabled || !definition.operational || !definition.approvalRequired
        || input.command.source !== 'notification_outbox' || input.command.actorId !== 'notification-outbox'
        || input.actor.actorId !== 'notification-outbox' || input.actor.actorType !== 'SYSTEM'
        || !input.actor.roles.includes('system') || input.command.expiresAt <= now
        || !/^whatsapp_transactional:(invoice|paymentReceipt|orderReady|deliveryDispatch|cashClose)$/.test(input.command.scope ?? '')) {
        throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
      }
      const release = process.env.RELEASE_BUILD_ID?.trim();
      if (release && input.command.releaseVersion !== release) throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
      await this.transactionalGate(input.command.scope!);
      return { definition, authorization: { active: true, roles: ['system'], permissions: [] },
        safety: { globalPaused: false, killSwitchActive: false, productionEnabled: false }, stage: input.stage };
    }
    const durableDisabledReceipt = input.stage === 'RECEIVE'
      && definition.receiveWhileDisabled === true
      && !definition.enabled
      && definition.operational;
    if (
      (!durableDisabledReceipt && (!definition.enabled || definition.operational))
      || input.command.expiresAt.getTime() <= now.getTime()
    ) {
      throw new SecureCommandError(input.command.expiresAt.getTime() <= now.getTime() ? 'SOFIA_COMMAND_EXPIRED' : 'SOFIA_COMMAND_POLICY_BLOCKED');
    }
    if (durableDisabledReceipt) {
      const sourceAllowed = definition.allowedSources.includes(input.command.source);
      const roleAllowed = definition.allowedRoles.some((role) => input.actor.roles.includes(role));
      if (
        input.actor.actorType !== 'SYSTEM'
        || input.command.actorId !== input.actor.actorId
        || !sourceAllowed
        || !roleAllowed
      ) {
        throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
      }
      const safety = await this.safety.current();
      if (safety.killSwitchActive || safety.globalPaused) {
        throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
      }
      return {
        definition,
        authorization: { active: true, roles: [...input.actor.roles], permissions: [] },
        safety,
        stage: input.stage,
        receiptOnly: true,
      };
    }
    if (input.actor.actorType !== 'USER' || input.command.actorId !== input.actor.actorId) {
      throw new SecureCommandError('SOFIA_COMMAND_ACTOR_CONFLICT');
    }
    if (!definition.allowedSources.includes(input.command.source)) {
      throw new SecureCommandError('SOFIA_COMMAND_SOURCE_CONFLICT');
    }
    const runtimeRelease = process.env.RELEASE_BUILD_ID?.trim();
    if (runtimeRelease && input.command.releaseVersion !== runtimeRelease) {
      throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
    }
    const [authorization, safety] = await Promise.all([
      this.repository.actorAuthorization(input.actor.actorId),
      this.safety.current(),
    ]);
    const roleAllowed = definition.allowedRoles.some((role) => authorization.roles.includes(role));
    const permissionAllowed = authorization.permissions.includes(definition.requiredPermission);
    if (!authorization.active || (!roleAllowed && !permissionAllowed)) {
      throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
    }
    if (safety.killSwitchActive || safety.globalPaused) {
      throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
    }
    return { definition, authorization, safety, stage: input.stage };
  }

  async assertApproverAllowed(
    command: CommandRecord,
    approver: CommandActor,
    options: { requireSeparation?: boolean } = {},
  ) {
    const definition = this.definition(command.commandType);
    if (approver.actorType !== 'USER') throw new SecureCommandError('SOFIA_COMMAND_APPROVAL_INVALID');
    if (
      options.requireSeparation !== false
      && definition.operational
      && definition.approvalRequired
      && command.actorId === approver.actorId
    ) {
      throw new SecureCommandError('SOFIA_COMMAND_APPROVAL_INVALID');
    }
    const [authorization, safety] = await Promise.all([
      this.repository.actorAuthorization(approver.actorId),
      command.commandType === 'WHATSAPP_SEND_TRANSACTIONAL'
        ? this.transactionalGate(command.scope).then(() => ({globalPaused:false,killSwitchActive:false,productionEnabled:false}))
        : this.safety.current(),
    ]);
    const canApprove = command.commandType === 'WHATSAPP_SEND_TRANSACTIONAL'
      ? authorization.active && authorization.roles.includes('admin') && authorization.permissions.includes('settings.update')
      : authorization.active && (
      authorization.roles.includes('admin') ||
      authorization.roles.includes('supervisor') ||
      authorization.permissions.includes('sofia.command.approve')
    );
    if (!canApprove || safety.killSwitchActive || safety.globalPaused || !definition.approvalRequired) {
      throw new SecureCommandError('SOFIA_COMMAND_APPROVAL_INVALID');
    }
    return authorization;
  }

  private async transactionalGate(scope: string) {
    if (!this.moduleRef) throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
    try { await this.moduleRef.get(WhatsappTransactionalRuntimeGate, {strict:false}).assertAllowed(scope); }
    catch { throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED'); }
  }
}
