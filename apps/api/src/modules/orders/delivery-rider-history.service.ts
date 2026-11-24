import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth-user.type';
import { PrismaService } from '../../prisma/prisma.service';
import { DELIVERY_HISTORY_TIME_ZONE, DeliveryRiderHistoryQueryDto, normalizeDeliveryHistoryQuery } from './delivery-rider-history.dto';

@Injectable()
export class DeliveryRiderHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async history(actor: AuthUser, query: DeliveryRiderHistoryQueryDto) {
    if (!actor?.sub) throw new UnauthorizedException('Debes iniciar sesion para continuar.');
    const roles = actor.roles ?? [];
    const privileged = !roles.includes('delivery') && roles.some(role => ['admin', 'supervisor'].includes(role));
    if ((!roles.includes('delivery') && !privileged) ||
      !['orders.read', 'delivery.read'].every(permission => actor.permissions?.includes(permission))) {
      throw new ForbiddenException('No tienes permisos para consultar este historial.');
    }
    const period = normalizeDeliveryHistoryQuery(query);
    if (period.riderId && period.riderId !== actor.sub && !privileged) {
      throw new ForbiddenException('Solo puedes consultar tus propias entregas.');
    }
    const where: Prisma.OrderTicketWhereInput = {
      type: 'DELIVERY', deliveryWorkflowStatus: 'DELIVERED',
      assignedRiderId: period.riderId ?? actor.sub,
      deliveryDeliveredAt: { gte: period.start, lt: period.endExclusive },
    };

    return this.prisma.$transaction(async tx => {
      // Canonical rows, not event joins: each ticket's PK contributes exactly once.
      // No status/payment filter: later cancellation does not erase a recorded delivery.
      const totals = await tx.orderTicket.aggregate({ where, _count: { _all: true }, _sum: { deliveryFee: true } });
      const rows = await tx.orderTicket.findMany({ where, skip: period.skip, take: period.pageSize,
        orderBy: [{ deliveryDeliveredAt: 'desc' }, { id: 'desc' }],
        select: { id: true, number: true, assignedRiderId: true, deliveryDeliveredAt: true, deliveryFee: true },
      });
      return {
        items: rows.map(row => ({ ...row, deliveryDeliveredAt: row.deliveryDeliveredAt!.toISOString(),
          deliveryFee: row.deliveryFee.toFixed(2) })),
        total: totals._count._all, page: period.page, pageSize: period.pageSize,
        summary: { deliveredCount: totals._count._all,
          deliveryFeeTotal: (totals._sum.deliveryFee ?? new Prisma.Decimal(0)).toFixed(2) },
        period: { from: period.from, to: period.to, timeZone: DELIVERY_HISTORY_TIME_ZONE },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
