import { ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { CashSessionStatus } from '@prisma/client';
import type { AppEnv } from '../../config/env';
import { PrismaService } from '../../prisma/prisma.service';
import { resolveKitchenTiming } from '../settings/kitchen-timing-settings';
import type { KitchenPublicId } from './kitchen-public-projection';
import { OrdersService } from './orders.service';

@Injectable()
export class KitchenDeviceService {
  private readonly publicId: KitchenPublicId;

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    config: ConfigService<AppEnv, true>,
  ) {
    const key = createHmac('sha256', config.get('JWT_ACCESS_SECRET', { infer: true }))
      .update('public-kitchen-identifiers:v1').digest();
    this.publicId = (scope, ...parts) => createHmac('sha256', key)
      .update(JSON.stringify([scope, ...parts])).digest('hex').slice(0, 32);
  }

  private async active() {
    const sessions = await this.prisma.cashSession.findMany({ where: { status: CashSessionStatus.OPEN }, select: { id: true }, take: 2 });
    if (sessions.length > 1) throw new ConflictException({ code: 'KITCHEN_CASH_SESSION_AMBIGUOUS' });
    return sessions[0]?.id ?? null;
  }

  async snapshot(includeCounterNames = false, includeDelivery = false) {
    const active = await this.active();
    const [orders, timingRow] = await Promise.all([
      active ? (includeCounterNames
        ? (includeDelivery ? this.orders.listPublicKitchenQueue(active, this.publicId, true, true) : this.orders.listPublicKitchenQueue(active, this.publicId, true))
        : this.orders.listPublicKitchenQueue(active, this.publicId)) : [],
      this.prisma.setting.findUnique({ where: { key: 'kitchen.timing' }, select: { value: true } }),
    ]);
    if (await this.active() !== active) throw new ConflictException({ code: 'KITCHEN_CASH_SESSION_CHANGED' });
    const { attention, delayed } = resolveKitchenTiming(timingRow?.value);
    return {
      cashState: active ? 'OPEN' : 'CLOSED',
      sessionKey: active ? this.publicId('cash', active) : null,
      orders,
      timing: { attention, delayed },
    };
  }
}
