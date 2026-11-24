import { Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import type { AuthUser } from '../../common/types/auth-user.type';
import { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';

@Controller('settings/whatsapp/channel')
@UseGuards(JwtAuthGuard, RolesGuard)
export class WhatsappChannelController {
  constructor(private readonly channel: SofiaWhatsappQrGatewayService) {}

  @Get('status')
  @Header('Cache-Control', 'no-store')
  @Roles('admin', 'supervisor')
  @Permissions('settings.read')
  status() { return this.channel.getStatus(); }

  @Post('connect')
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  connect(@CurrentUser() actor: AuthUser) { return this.channel.connect(actor); }

  @Post('disconnect')
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  disconnect(@CurrentUser() actor: AuthUser) { return this.channel.disconnect(actor); }

  @Post('logout')
  @Header('Cache-Control', 'no-store')
  @Roles('admin')
  @Permissions('settings.update')
  logout(@CurrentUser() actor: AuthUser) { return this.channel.logout(actor); }
}
