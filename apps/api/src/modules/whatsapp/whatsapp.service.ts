import { GoneException, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { WhatsappTransactionalDocumentProducer, type TransactionalDocumentRequestResult } from '../whatsapp-channel/transactional-documents/whatsapp-transactional-document-producer.service';

const LEGACY_TRANSPORT_RETIRED = 'WHATSAPP_LEGACY_TRANSPORT_RETIRED';

type LegacyWhatsappOperationResult = {
  success: boolean;
  skipped?: boolean;
  alreadySent?: boolean;
  phone?: string;
  receiptNumber?: string;
  orderNumber?: string;
  updated?: boolean;
  sentAt?: string;
  reason?: string;
  inviteCode?: string;
  groupJid?: string;
  groupLabel?: string | null;
  linkedAt?: string;
  queued?: boolean;
  sent?: false;
  status?: string;
  notificationIntentId?: string | null;
};

/**
 * Compatibility facade for old administrative routes and callers.
 *
 * Baileys session ownership and all future outbound execution belong to the
 * global WhatsApp channel managed from Settings. This facade intentionally owns no socket and can
 * never send, reconnect, discover groups, or mutate session credentials.
 */
@Injectable()
export class WhatsappService {
  constructor(@Optional() private readonly modules?: ModuleRef) {}

  getSessionStatus() {
    if (this.modules) return this.channelStatus();
    return {
      enabled: false,
      connectionState: 'DISABLED' as const,
      qrDataUrl: null,
      businessPhone: null,
      linkedAt: null,
      updatedAt: new Date().toISOString(),
      lastError: LEGACY_TRANSPORT_RETIRED,
      authority: 'WHATSAPP_CHANNEL',
      readOnly: true,
    };
  }

  refreshSession(): Promise<LegacyWhatsappOperationResult> {
    return this.retired();
  }

  listParticipatingGroups(): Promise<LegacyWhatsappOperationResult> {
    return this.retired();
  }

  disconnectSession(): Promise<LegacyWhatsappOperationResult> {
    return this.retired();
  }

  sendSaleReceipt(
    saleId: string,
    phone: string,
    actorId: string,
  ): Promise<LegacyWhatsappOperationResult> {
    if (!this.modules) return this.retired();
    return this.documentProducer().enqueueSaleReceipt(saleId, actorId, undefined, {recipientPhone:phone})
      .then(result => this.requestResult(result));
  }

  sendDeliveryOrderSummary(
    orderId: string,
    actorId: string,
    _options?: { updated?: boolean; reason?: string; idempotencyKey?: string },
  ): Promise<LegacyWhatsappOperationResult> {
    if (!this.modules) return this.retired();
    return this.documentProducer().enqueueOrderReceipt(orderId, actorId).then(result => this.requestResult(result));
  }

  linkDailyCloseGroup(
    _inviteLink: string,
    _actorId: string,
  ): Promise<LegacyWhatsappOperationResult> {
    return this.retired();
  }

  selectDailyCloseGroup(
    _groupJid: string,
    _actorId: string,
    _preferredLabel?: string | null,
  ): Promise<LegacyWhatsappOperationResult> {
    return this.retired();
  }

  sendClosingSummary(
    _snapshotId: string,
    _actorId: string,
  ): Promise<LegacyWhatsappOperationResult> {
    return this.retired();
  }

  private retired(): Promise<never> {
    return Promise.reject(new GoneException(LEGACY_TRANSPORT_RETIRED));
  }

  private documentProducer() {
    try { return this.modules!.get(WhatsappTransactionalDocumentProducer,{strict:false}); }
    catch { throw new ServiceUnavailableException('WHATSAPP_DOCUMENT_PRODUCER_UNAVAILABLE'); }
  }

  private requestResult(result: TransactionalDocumentRequestResult): LegacyWhatsappOperationResult {
    // Queue acceptance is not provider acceptance, never a successful send.
    return {success:false,sent:false,queued:result.status==='APPROVAL_PENDING',status:result.status,
      reason:result.reasonCode,notificationIntentId:result.notificationIntentId};
  }

  private async channelStatus() {
    try {
      const state=await this.modules!.get(SofiaWhatsappQrGatewayService,{strict:false}).getStatus();
      const connectionState = state.connected ? 'CONNECTED' as const : state.status==='DISABLED' ? 'DISABLED' as const
        : state.status==='QR_READY' ? 'QR_REQUIRED' as const : ['CONNECTING','WAITING_QR','RECONNECTING'].includes(state.status)
          ? 'CONNECTING' as const : state.status==='FAILED' ? 'ERROR' as const : 'DISCONNECTED' as const;
      return {enabled:state.status!=='DISABLED',connectionState,qrDataUrl:null,businessPhone:state.phoneNumber,
        linkedAt:state.lastConnectedAt,updatedAt:state.updatedAt,lastError:state.status==='FAILED'?'WHATSAPP_CHANNEL_NOT_READY':null,
        authority:'WHATSAPP_CHANNEL',readOnly:true};
    } catch { throw new ServiceUnavailableException('WHATSAPP_CHANNEL_STATUS_UNAVAILABLE'); }
  }
}
