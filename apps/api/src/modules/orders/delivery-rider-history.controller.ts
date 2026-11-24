import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { AuthUser } from '../../common/types/auth-user.type';
import { DeliveryRiderHistoryQueryDto } from './delivery-rider-history.dto';
import { DeliveryRiderHistoryService } from './delivery-rider-history.service';

@Controller('delivery-rider')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'supervisor', 'delivery')
@Permissions('orders.read', 'delivery.read')
export class DeliveryRiderHistoryController {
  constructor(private readonly historyService: DeliveryRiderHistoryService) {}

  @Get('history')
  @Header('Cache-Control', 'private, no-store')
  history(@CurrentUser() actor: AuthUser, @Query() query: DeliveryRiderHistoryQueryDto) {
    return this.historyService.history(actor, query);
  }
}
