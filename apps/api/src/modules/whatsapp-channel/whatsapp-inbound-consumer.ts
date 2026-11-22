import { Injectable, ServiceUnavailableException } from '@nestjs/common';

export type ChannelInboundOptions = {
  trustedInternalValidation?: boolean;
  trustedBaileysTransport?: boolean;
  rawBody?: Buffer;
};
export type ChannelInboundHandler = (
  provider: string, payload: Record<string, unknown>,
  headers: Record<string, string | string[] | undefined>, options?: ChannelInboundOptions,
) => Promise<object>;

export abstract class WhatsappInboundConsumer {
  abstract processInboundWebhook(...args: Parameters<ChannelInboundHandler>): Promise<object>;
}

/** Consumers register with the channel; the channel never imports or starts an agent. */
@Injectable()
export class WhatsappInboundRouter extends WhatsappInboundConsumer {
  private handler: ChannelInboundHandler | null = null;

  register(handler: ChannelInboundHandler): () => void {
    if (this.handler) throw new Error('WHATSAPP_INBOUND_CONSUMER_ALREADY_REGISTERED');
    this.handler = handler;
    return () => { if (this.handler === handler) this.handler = null; };
  }

  processInboundWebhook(...args: Parameters<ChannelInboundHandler>): Promise<object> {
    if (!this.handler) throw new ServiceUnavailableException('WHATSAPP_INBOUND_CONSUMER_UNAVAILABLE');
    return this.handler(...args);
  }
}
