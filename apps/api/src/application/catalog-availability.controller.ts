import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsNumber, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { SaleChannel } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { DomainAvailabilityAdapter } from '../modules/inventory/product-availability.adapter';

class StockCartLineDto {
  @IsString()
  productId!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  @Max(9999999)
  quantity!: number;
}

export class CheckPosCartAvailabilityDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => StockCartLineDto)
  items!: StockCartLineDto[];

  @IsOptional()
  @IsIn(['MOSTRADOR', 'PARA_LLEVAR', 'MESA', 'DOMICILIO'])
  channel?: SaleChannel;
}

export class CheckPosCatalogAvailabilityDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  productIds!: string[];

  @IsOptional()
  @IsIn(['MOSTRADOR', 'PARA_LLEVAR', 'MESA', 'DOMICILIO'])
  channel?: SaleChannel;
}

type SafeAvailability = {
  productId: string;
  available: boolean;
  reasonCode: string;
  missingNames: string[];
};

/** Safe, authenticated catalog-only stock advice. Checkout remains authoritative. */
@Controller('catalog')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CatalogAvailabilityController {
  constructor(private readonly availability: DomainAvailabilityAdapter) {}

  @Post('availability')
  @Roles('admin','cashier','supervisor','waiter','inventory')
  async checkCart(@Body() dto: CheckPosCartAvailabilityDto): Promise<SafeAvailability[]> {
    const evaluated = dto.channel
      ? await this.availability.checkCart(dto.items, dto.channel)
      : await this.availability.checkCart(dto.items);
    return evaluated.map(value => ({
      productId: value.productId,
      available: value.available,
      reasonCode: value.reasonCode,
      missingNames: [...new Set(value.missingIngredients.map(entry => entry.name))],
    }));
  }

  @Post('availability/individual')
  @Roles('admin','cashier','supervisor','waiter','inventory')
  async checkIndividual(@Body() dto: CheckPosCatalogAvailabilityDto): Promise<SafeAvailability[]> {
    // Separate checks: do not add unrelated products together and falsely
    // declare them all unavailable merely because they share one ingredient.
    const result = await Promise.all(dto.productIds.map(id =>
      this.availability.check({productId:id,quantity:1,...(dto.channel ? {channel:dto.channel} : {})}),
    ));
    return result.map(value => ({
      productId: value.productId,
      available: value.available,
      reasonCode: value.reasonCode,
      missingNames: [...new Set(value.missingIngredients.map(entry => entry.name))],
    }));
  }
}
