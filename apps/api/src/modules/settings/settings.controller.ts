import { Body, Controller, Get, Header, Patch, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { SettingsService } from './settings.service';
import { DeliveryExternalDataService } from '../../delivery/providers/delivery-external-data.service';

@Controller('settings')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly deliveryExternalDataService: DeliveryExternalDataService,
  ) {}

  @Get()
  @Roles('admin', 'supervisor')
  findAll() {
    return this.settingsService.findAll();
  }

  @Get('kitchen-timing')
  @Roles('admin', 'cashier', 'supervisor')
  @Permissions('orders.read')
  getKitchenTiming() {
    return this.settingsService.getKitchenTiming();
  }

  @Get('thermal-printer')
  @Permissions('sales.read')
  getThermalPrinterSettings() {
    return this.settingsService.getThermalPrinterSettings();
  }

  @Get('thermal-printer/test-pdf')
  @Roles('admin')
  @Permissions('settings.update')
  @Header('Content-Type', 'application/pdf')
  @Header('Cache-Control', 'no-store')
  async getThermalPrinterTestPdf(@Res() response: Response) {
    const pdf = await this.settingsService.generateThermalPrinterTestPdf();
    response.setHeader('Content-Disposition', 'inline; filename="prueba-impresion.pdf"');
    response.send(pdf);
  }

  @Get('operations-status')
  @Roles('admin')
  getOperationsStatus() {
    return this.settingsService.getOperationsStatus();
  }

  @Get('delivery-origin')
  @Roles('admin', 'supervisor')
  getDeliveryConfiguration() {
    return this.deliveryExternalDataService.getConfiguration();
  }

  @Get('delivery-tariffs')
  @Roles('admin', 'supervisor')
  @Permissions('settings.update')
  getDeliveryTariffPolicy() {
    return this.settingsService.getDeliveryTariffPolicy();
  }

  @Patch('delivery-tariffs')
  @Roles('admin')
  @Permissions('settings.update')
  updateDeliveryTariffPolicy(@Body() input: unknown, @CurrentUser('sub') actorId: string) {
    return this.settingsService.updateDeliveryTariffPolicy(input, actorId);
  }

  @Patch()
  @Roles('admin')
  update(@Body() dto: UpdateSettingsDto, @CurrentUser('sub') actorId: string) {
    return this.settingsService.update(dto, actorId);
  }
}
