import { Injectable } from '@nestjs/common';
import { WhatsappChannelPolicyService } from '../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.service';
import { WhatsappControlPlaneService } from '../whatsapp-control-plane/whatsapp-control-plane.service';
import { SecureCommandError } from '../secure-command/secure-command.errors';
import { WhatsappTransactionalAuthorizationService } from './transactional-authorization';

@Injectable()
export class WhatsappTransactionalRuntimeGate {
  constructor(private readonly channel: WhatsappChannelPolicyService,
    private readonly controls: WhatsappControlPlaneService,
    private readonly authorization: WhatsappTransactionalAuthorizationService) {}

  async assertAllowed(scope: string): Promise<void> {
    const match = /^whatsapp_transactional:(invoice|paymentReceipt|orderReady|deliveryDispatch|cashClose)$/.exec(scope);
    if (!match?.[1]) throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
    const usage = match[1] as 'invoice'|'paymentReceipt'|'orderReady'|'deliveryDispatch'|'cashClose';
    try {
      const [gate, controls, evidence] = await Promise.all([
        this.channel.runtimeGate(), this.controls.getSettings(), this.authorization.inspect(usage),
      ]);
      const effective = controls.effective?.[usage];
      if (gate.allowed !== true || controls.requested?.[usage] !== true || evidence.allowed !== true ||
          effective?.enabled !== true || effective.state !== 'READY' ||
          !Array.isArray(effective.blockers) || effective.blockers.length !== 0) {
        throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED');
      }
    } catch { throw new SecureCommandError('SOFIA_COMMAND_POLICY_BLOCKED'); }
  }
}
