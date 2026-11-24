import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UpsertRecipeDto } from './dto/upsert-recipe.dto';
import { UpsertProductBundleDto } from './dto/upsert-product-bundle.dto';
import { RecipesService } from './recipes.service';

@Controller('recipes')
@UseGuards(JwtAuthGuard, RolesGuard)
export class RecipesController {
  constructor(private readonly recipesService: RecipesService) {}

  @Get(':productId/bundle')
  @Roles('recipes.read')
  findActiveBundle(@Param('productId') productId: string) {
    return this.recipesService.findActiveBundle(productId);
  }

  @Delete(':productId/bundle')
  @Roles('admin', 'inventory')
  archiveBundle(@Param('productId') productId: string, @CurrentUser('sub') actorId: string) {
    return this.recipesService.archiveBundle(productId, actorId);
  }

  @Put(':productId/bundle')
  @Roles('admin', 'inventory')
  upsertBundle(
    @Param('productId') productId: string,
    @Body() dto: UpsertProductBundleDto,
    @CurrentUser('sub') actorId: string,
  ) {
    return this.recipesService.upsertBundle(productId, dto, actorId);
  }

  @Get(':productId')
  @Roles('recipes.read')
  findByProduct(@Param('productId') productId: string) {
    return this.recipesService.findByProduct(productId);
  }

  @Delete(':productId/permanent')
  @Roles('admin', 'inventory')
  removePermanently(@Param('productId') productId: string, @CurrentUser('sub') actorId: string) {
    return this.recipesService.removePermanently(productId, actorId);
  }

  @Delete(':productId')
  @Roles('admin', 'inventory')
  archive(@Param('productId') productId: string, @CurrentUser('sub') actorId: string) {
    return this.recipesService.archive(productId, actorId);
  }

  @Post(':productId')
  @Roles('admin', 'inventory')
  create(
    @Param('productId') productId: string,
    @Body() dto: UpsertRecipeDto,
    @CurrentUser('sub') actorId: string,
  ) {
    return this.recipesService.create(productId, dto, actorId);
  }

  @Put(':productId')
  @Roles('admin', 'inventory')
  upsert(
    @Param('productId') productId: string,
    @Body() dto: UpsertRecipeDto,
    @CurrentUser('sub') actorId: string,
  ) {
    return this.recipesService.upsert(productId, dto, actorId);
  }
}
