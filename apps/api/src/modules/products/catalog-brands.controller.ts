import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CatalogBrandsService } from './catalog-brands.service';
class CreateBrandDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
}
class UpdateBrandDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsInt() @Min(0) expectedRevision!: number;
}
@Controller('catalog-brands')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CatalogBrandsController {
  constructor(private readonly brands: CatalogBrandsService) {}
  @Get() list() { return this.brands.list(); }
  @Post() @Roles('admin','inventory')
  create(@Body() dto: CreateBrandDto, @CurrentUser('sub') actorId: string) { return this.brands.create(dto.name, actorId); }
  @Patch(':id') @Roles('admin','inventory')
  update(@Param('id') id: string, @Body() dto: UpdateBrandDto, @CurrentUser('sub') actorId: string) {
    return this.brands.update(id, dto, actorId);
  }
}
