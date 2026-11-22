import { Body, Controller, Get, Header, Patch, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { WhatsappChannelPolicyService } from './whatsapp-channel-policy.service';

@Controller('settings/whatsapp/channel/policy')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WhatsappChannelPolicyController {
  constructor(private readonly service: WhatsappChannelPolicyService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  getPolicy() {
    return this.service.getPolicy();
  }

  @Patch()
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  updatePolicy(@Body() body: unknown, @CurrentUser('sub') actorId: string) {
    return this.service.updatePolicy(body, actorId);
  }
}
