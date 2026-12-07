import { Controller, Get, Injectable, UseGuards, type ExecutionContext } from '@nestjs/common';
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
  snapshot() {
    return this.device.snapshot();
  }
}
