import { Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { WhatsappClosingGroupService } from './whatsapp-closing-group.service';

@Controller('settings/whatsapp/channel/closing-group')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WhatsappClosingGroupController {
  constructor(private readonly groups: WhatsappClosingGroupService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  getOptions() {
    return this.groups.list();
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  select(@Body() body: unknown, @CurrentUser('sub') actorId: string) {
    return this.groups.select(body, actorId);
  }
}
