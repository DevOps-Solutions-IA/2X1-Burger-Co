import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { WHATSAPP_CONTROL_PLANE_SETTING_KEY } from '../../whatsapp-control-plane/whatsapp-control-plane.types';
import { whatsappRequestedSchema, whatsappRevisionSchema } from '../../whatsapp-control-plane/dto/update-whatsapp-requested.dto';
import { WhatsappTransactionalDocumentProducer } from './whatsapp-transactional-document-producer.service';

const document = z.strictObject({schemaVersion:z.literal(1),revision:whatsappRevisionSchema,requested:whatsappRequestedSchema});

/** Atomic intent with the canonical sale; no rendering, provider I/O or financial mutation here. */
@Injectable()
export class WhatsappPaidSaleNotifications {
  constructor(private readonly producer: WhatsappTransactionalDocumentProducer) {}
  async enqueue(saleId:string,actorId:string,tx:Prisma.TransactionClient):Promise<void> {
    const row=await tx.setting.findUnique({where:{key:WHATSAPP_CONTROL_PLANE_SETTING_KEY},select:{value:true}});
    if(!row)return;
    const parsed=document.safeParse(row.value);
    if(!parsed.success)throw new ServiceUnavailableException('WHATSAPP_REQUESTED_CONFIGURATION_UNAVAILABLE');
    // One paid document, not two, when both invoice and payment confirmation are requested.
    if(parsed.data.requested.paymentReceipt)await this.producer.enqueuePaymentReceipt(saleId,actorId,tx);
    else if(parsed.data.requested.invoice)await this.producer.enqueueSaleReceipt(saleId,actorId,tx);
  }
}
