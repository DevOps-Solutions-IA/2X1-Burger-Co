import { Controller, Get, Headers, Injectable, UseGuards, type ExecutionContext } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { KitchenDeviceService } from './kitchen-device.service';

@Injectable()
class KitchenSnapshotGuard extends ThrottlerGuard {
  override async canActivate(context: ExecutionContext) {
    const response = context.switchToHttp().getResponse<Response>();
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return super.canActivate(context);
  }
}

@Controller('kitchen-display')
export class KitchenDeviceController {
  constructor(private readonly device: KitchenDeviceService) {}

  @Get('snapshot')
  @UseGuards(KitchenSnapshotGuard)
  @Throttle({ default: {
    ttl: 60000,
    limit: 120,
    getTracker: req => req.socket?.remoteAddress ?? 'unknown',
  } })
  snapshot(@Headers('x-kitchen-display-contract') contract?: string) {
    // Older TVs have a strict JSON schema. Leave it intact until the page reloads.
    return contract === 'unified-kitchen-v3' ? this.device.snapshot(true, true) : this.device.snapshot(contract === 'counter-name-v2');
  }
}
