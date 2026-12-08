import { Injectable } from '@nestjs/common';
import { AutomaticNoticeTransport } from './automatic-notice-worker.service';
import { AutomaticNoticeAuthority } from './automatic-notice-authority.service';
import { SofiaWhatsappQrGatewayService } from '../../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

@Injectable()
export class AutomaticNoticeQrTransport extends AutomaticNoticeTransport {
  constructor(private readonly authority: AutomaticNoticeAuthority, private readonly qr: SofiaWhatsappQrGatewayService) { super(); }
  override isEnabled() { return this.authority.isEnabled(); }
  async deployment() {
    const deployment = this.authority.deployment();
    if (!deployment) return null;
    const accountId = await this.qr.getVerifiedTransactionalAccountId();
    if (deployment.mode === 'operational') return { ...deployment, verifiedAccountId: accountId, ready: accountId !== null };
    const expected = (deployment.envelope as { claims?: { accountId?: unknown } } | null)?.claims?.accountId;
    return { ...deployment, ready: accountId !== null && accountId === expected };
  }
  dispatch(input: Parameters<AutomaticNoticeTransport['dispatch']>[0], tx: Parameters<AutomaticNoticeTransport['dispatch']>[1]) {
    return this.qr.sendAutomaticNotice(input, tx);
  }
  async readDeliveryReceipt(input: Parameters<AutomaticNoticeTransport['readDeliveryReceipt']>[0]) {
    return this.authority.readReceipt(input);
  }
}
