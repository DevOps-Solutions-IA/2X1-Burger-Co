import { Module } from '@nestjs/common';
import { ProductsController } from './products.controller';
import { CatalogBrandsController } from './catalog-brands.controller';
import { CatalogBrandsService } from './catalog-brands.service';
import { ProductsService } from './products.service';

@Module({
  controllers: [ProductsController, CatalogBrandsController],
  providers: [ProductsService, CatalogBrandsService],
  exports: [ProductsService],
})
export class ProductsModule {}
