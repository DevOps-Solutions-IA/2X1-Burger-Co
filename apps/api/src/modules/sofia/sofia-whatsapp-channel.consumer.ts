import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { WhatsappInboundRouter } from '../whatsapp-channel/whatsapp-inbound-consumer';
import { SofiaWhatsappService } from './sofia-whatsapp.service';

@Injectable()
export class SofiaWhatsappChannelConsumer implements OnModuleInit, OnModuleDestroy {
  private unregister?: () => void;
  constructor(private readonly channel: WhatsappInboundRouter, private readonly agent: SofiaWhatsappService) {}
  onModuleInit() {
    this.unregister = this.channel.register((...args) => this.agent.processInboundWebhook(...args));
  }
  onModuleDestroy() { this.unregister?.(); }
}
