import { Body, Controller, Get, Header, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { IsString, Matches } from 'class-validator';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { KitchenDeviceService, KITCHEN_DEVICE_COOKIE, KITCHEN_DEVICE_MAX_AGE } from './kitchen-device.service';
class PairKitchenDeviceDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{43}$/) code!: string;
}
@Controller('kitchen-display/admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
@Permissions('settings.update')
export class KitchenDeviceAdminController {
  constructor(private readonly device: KitchenDeviceService) {}
  @Get('status') @Header('Cache-Control', 'no-store') status() { return this.device.status(); }
  @Post('pairing') @Header('Cache-Control', 'no-store') issue(@CurrentUser('sub') actor: string) { return this.device.issue(actor); }
  @Post('revoke') @Header('Cache-Control', 'no-store') revoke(@CurrentUser('sub') actor: string) { return this.device.revoke(actor); }
}
@Controller('kitchen-display')
export class KitchenDeviceController {
  constructor(private readonly device: KitchenDeviceService) {}
  @Post('pair') @Header('Cache-Control', 'no-store') @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  async pair(@Body() dto: PairKitchenDeviceDto, @Res({ passthrough: true }) response: Response) {
    const token = await this.device.pair(dto.code);
    response.cookie(KITCHEN_DEVICE_COOKIE, token, { httpOnly: true, secure: true,
      sameSite: 'strict', path: '/api/kitchen-display', maxAge: KITCHEN_DEVICE_MAX_AGE });
    return { paired: true };
  }
  @Get('snapshot') @Header('Cache-Control', 'no-store') @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60000, limit: 120 } })
  snapshot(@Req() req: Request) { return this.device.snapshot(req.cookies?.[KITCHEN_DEVICE_COOKIE]); }
}
