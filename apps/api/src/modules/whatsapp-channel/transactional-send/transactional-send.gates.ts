import { ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaService } from '../../../prisma/prisma.service';
import { parseChannelPolicy, WHATSAPP_CHANNEL_POLICY_SETTING_KEY } from '../../whatsapp-control-plane/channel-policy/whatsapp-channel-policy.types';
import { whatsappRequestedSchema, whatsappRevisionSchema } from '../../whatsapp-control-plane/dto/update-whatsapp-requested.dto';
import { WHATSAPP_CONTROL_PLANE_SETTING_KEY } from '../../whatsapp-control-plane/whatsapp-control-plane.types';

export const TRANSACTIONAL_EVENT_USAGE = {
  SALE_RECEIPT: 'invoice', INVOICE: 'invoice', PAYMENT_RECEIPT: 'paymentReceipt',
  READY_FOR_PICKUP: 'orderReady', IN_TRANSIT: 'deliveryDispatch', CASH_CLOSE: 'cashClose',
} as const;

const requestedDocument = z.strictObject({ schemaVersion: z.literal(1), revision: whatsappRevisionSchema,
  requested: whatsappRequestedSchema });

export async function assertTransactionalChannelRequested(prisma: Pick<PrismaService, 'setting'>, usage: string): Promise<void> {
  if (!Object.values(TRANSACTIONAL_EVENT_USAGE).some(value => value === usage)) {
    throw new ForbiddenException('WHATSAPP_TRANSACTIONAL_USAGE_INVALID');
  }
  const rows = await prisma.setting.findMany({
    where: { key: { in: [WHATSAPP_CHANNEL_POLICY_SETTING_KEY, WHATSAPP_CONTROL_PLANE_SETTING_KEY] } },
    select: { key: true, value: true },
  });
  const channel = parseChannelPolicy(rows.find(row => row.key === WHATSAPP_CHANNEL_POLICY_SETTING_KEY)?.value);
  const requested = requestedDocument.safeParse(rows.find(row => row.key === WHATSAPP_CONTROL_PLANE_SETTING_KEY)?.value);
  if (!channel?.enabled || channel.paused || !requested.success
    || requested.data.requested[usage as keyof typeof requested.data.requested] !== true) {
    throw new ForbiddenException('WHATSAPP_TRANSACTIONAL_CHANNEL_BLOCKED');
  }
}
