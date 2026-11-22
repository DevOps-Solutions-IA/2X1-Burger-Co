import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { WhatsappRequested } from '../whatsapp-control-plane.types';

export const whatsappRequestedSchema = z.strictObject({
  invoice: z.boolean(),
  paymentReceipt: z.boolean(),
  orderReady: z.boolean(),
  deliveryDispatch: z.boolean(),
  cashClose: z.boolean(),
  sofia: z.boolean(),
});

export const whatsappRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const updateSchema = z.strictObject({
  expectedRevision: whatsappRevisionSchema,
  requested: whatsappRequestedSchema,
});

export class UpdateWhatsappRequestedDto {
  expectedRevision!: number;
  requested!: WhatsappRequested;
}

export function parseUpdateWhatsappRequested(value: unknown): UpdateWhatsappRequestedDto {
  const result = updateSchema.safeParse(value);
  if (!result.success) throw new BadRequestException('Invalid WhatsApp requested settings.');
  return result.data;
}
