import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import type { AuthUser } from '../../../common/types/auth-user.type';
import { RequestCustomerNotificationDto } from './customer-notification.dto';
import { CustomerNotificationService } from './customer-notification.service';

@Controller('orders')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'cashier', 'supervisor')
@Permissions('orders.read', 'orders.update')
export class CustomerNotificationController {
  constructor(private readonly notifications: CustomerNotificationService) {}

  @Get(':id/customer-notification-readiness')
  readiness(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.notifications.getReadiness(id, actor);
  }

  @Post(':id/customer-notifications')
  @HttpCode(200)
  request(@Param('id') id: string, @Body() dto: RequestCustomerNotificationDto, @CurrentUser() actor: AuthUser) {
    return this.notifications.request(id, dto, actor);
  }
}
