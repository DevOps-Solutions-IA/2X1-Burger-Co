import { Body, Controller, Get, Header, Patch, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { WhatsappControlPlaneService } from './whatsapp-control-plane.service';

@Controller('settings/whatsapp')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WhatsappControlPlaneController {
  constructor(private readonly service: WhatsappControlPlaneService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  getSettings() {
    return this.service.getSettings();
  }

  @Patch('requested')
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  updateRequested(@Body() body: unknown, @CurrentUser('sub') actorId: string) {
    // Keep raw unknown input: global implicit conversion must not accept bool strings.
    return this.service.updateRequested(body, actorId);
  }
}
