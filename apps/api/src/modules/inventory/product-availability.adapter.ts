import { Injectable } from '@nestjs/common';
import { Prisma, SaleChannel } from '@prisma/client';
import { exactBundleComponentQuantity } from './bundle-component-quantity';
import { burgerConsumableCodes, burgerCountFromRecipe, isAutomaticBurgerConsumable } from './burger-consumables';
import type { ProductAvailabilityService, RecipeAvailabilityService, RecipeAvailabilityDto } from '../../application/contracts/sofia-domain-contracts';
import { IngredientsService } from '../ingredients/ingredients.service';
import { ProductsService } from '../products/products.service';
import { RecipesService } from '../recipes/recipes.service';
import { InventoryService } from './inventory.service';

type ResourceNeed = { key: string; id: string; type: 'PRODUCT' | 'INGREDIENT'; name: string; quantity: Prisma.Decimal };
type ItemAnalysis = {
  productId: string; quantity: number; reasonCode: string | null;
  isDirectStock: boolean;
  needs: ResourceNeed[];
  recipeIngredients: Array<{ ingredientId: string; name: string }>;
};

@Injectable()
export class DomainAvailabilityAdapter implements ProductAvailabilityService, RecipeAvailabilityService {
  constructor(
    private readonly products: ProductsService,
    private readonly recipes: RecipesService,
    private readonly ingredients: IngredientsService,
    private readonly inventory: InventoryService,
  ) {}

  async check(input: { productId: string; quantity: number; channel?: SaleChannel }): Promise<RecipeAvailabilityDto> {
    const results = await this.checkCart([input], input.channel);
    return results[0]!;
  }

  /** Advisory cart-wide stock check. Final checkout repeats validation under DB row locks. */
  async checkCart(
    items: Array<{ productId: string; quantity: number }>, channel?: SaleChannel,
  ): Promise<RecipeAvailabilityDto[]> {
    const checkedAt = new Date().toISOString();
    const analyses: ItemAnalysis[] = [];
    let burgerSupplies: Awaited<ReturnType<IngredientsService['findAll']>> | null = null;
    for (const item of items) {
      const base = await this.products.findOne(item.productId);
      const analysis: ItemAnalysis = {
        productId: base.id, quantity: item.quantity, reasonCode: null,
        isDirectStock: base.kind === 'DIRECT_STOCK',
        needs: [], recipeIngredients: [],
      };
      if (!Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > 9999999) {
        analysis.reasonCode = 'QUANTITY_INVALID';
      } else if (!base.isActive) {
        analysis.reasonCode = 'PRODUCT_INACTIVE';
      } else if (base.kind === 'DIRECT_STOCK') {
        if (!base.trackStock) analysis.reasonCode = 'DIRECT_STOCK_NOT_TRACKED';
        else analysis.needs.push({
          key: 'PRODUCT:' + base.id, id: base.id, type: 'PRODUCT', name: base.name,
          quantity: new Prisma.Decimal(item.quantity),
        });
      } else if (base.kind === 'PREPARED') {
        // Prepared products normally have trackStock=false: NEVER bypass recipe validation.
        const recipe = await this.recipes.findByProduct(base.id);
        if (!recipe?.isActive || !recipe.items.length || Number(recipe.yieldQuantity) <= 0) {
          analysis.reasonCode = 'RECIPE_UNAVAILABLE';
        } else {
          const burgerCount = burgerCountFromRecipe(recipe, new Prisma.Decimal(item.quantity));
          const recipeItems = recipe.items.filter((entry) =>
            !isAutomaticBurgerConsumable(entry.ingredient.code, burgerCount),
          );
          analysis.recipeIngredients = recipeItems.map((entry) => ({
            ingredientId: entry.ingredientId, name: entry.ingredient.name,
          }));
          for (const entry of recipeItems) {
            const qty = new Prisma.Decimal(item.quantity).mul(entry.quantity).div(recipe.yieldQuantity)
              .mul(new Prisma.Decimal(1).add(new Prisma.Decimal(entry.wastePercent).div(100)))
              .toDecimalPlaces(3, Prisma.Decimal.ROUND_UP);
            analysis.needs.push({ key: 'INGREDIENT:' + entry.ingredientId,
              id: entry.ingredientId, type: 'INGREDIENT', name: entry.ingredient.name, quantity: qty });
          }
          if (burgerCount.greaterThan(0)) {
            burgerSupplies ??= await this.ingredients.findAll();
            const neededCodes = burgerConsumableCodes(channel);
            for (const code of neededCodes) {
              const supply = burgerSupplies.find(row => row.code === code && row.isActive);
              if (!supply) {
                analysis.reasonCode = 'BURGER_CONSUMABLE_UNCONFIGURED';
                continue;
              }
              analysis.needs.push({
                key: 'INGREDIENT:' + supply.id, id: supply.id, type: 'INGREDIENT',
                name: supply.name, quantity: burgerCount,
              });
              analysis.recipeIngredients.push({ ingredientId: supply.id, name: supply.name });
            }
          }
          const bundle = await this.recipes.findActiveBundle(base.id);
          if (base.requiresBundle && !bundle) analysis.reasonCode = 'BUNDLE_UNAVAILABLE';
          if (bundle) {
            if (!bundle.components.length) analysis.reasonCode = 'BUNDLE_UNAVAILABLE';
            for (const child of bundle.components) {
              if (!child.product.isActive || child.product.kind !== 'DIRECT_STOCK' || !child.product.trackStock) {
                analysis.reasonCode = 'BUNDLE_COMPONENT_INVALID';
                continue;
              }
              const exact = exactBundleComponentQuantity(new Prisma.Decimal(item.quantity), child.quantity);
              if (!exact) {
                analysis.reasonCode = 'QUANTITY_INVALID';
                continue;
              }
              analysis.needs.push({
                key: 'PRODUCT:' + child.productId, id: child.productId,
                type: 'PRODUCT', name: child.product.name, quantity: exact,
              });
            }
          }
        }
      } else analysis.reasonCode = 'PRODUCT_KIND_INVALID';
      analyses.push(analysis);
    }
    // Inactive or unconfigured products have no stock requirements. Return their
    // authoritative reasons without depending on an unrelated inventory read.
    const stocks = new Map<string, number>();
    if (analyses.some((analysis) => analysis.needs.length > 0)) {
      const stock = await this.inventory.findStock();
      for (const row of stock.items) {
        stocks.set(row.itemType + ':' + row.id, Number(row.currentStock));
      }
    }
    const totalNeeds = new Map<string, Prisma.Decimal>();
    for (const analysis of analyses) {
      for (const need of analysis.needs) {
        totalNeeds.set(need.key, (totalNeeds.get(need.key) ?? new Prisma.Decimal(0)).add(need.quantity));
      }
    }
    return analyses.map((analysis): RecipeAvailabilityDto => {
      const missing = analysis.needs.filter((need) =>
        !stocks.has(need.key) || Number(totalNeeds.get(need.key) ?? 0) > (stocks.get(need.key) ?? 0)
      ).map((need) => ({
        ingredientId: need.id, name: need.name, required: Number(totalNeeds.get(need.key) ?? need.quantity),
        available: stocks.get(need.key) ?? 0,
      }));
      return {
        productId: analysis.productId,
        quantity: analysis.quantity,
        available: !analysis.reasonCode && missing.length === 0,
        reasonCode: analysis.reasonCode ?? (missing.length
          ? analysis.needs.some((need) => need.type === 'PRODUCT' && missing.some((m) => m.ingredientId === need.id))
            ? (analysis.isDirectStock ? 'DIRECT_STOCK_INSUFFICIENT' : 'BUNDLE_OR_PRODUCT_STOCK_INSUFFICIENT')
            : 'INGREDIENT_STOCK_INSUFFICIENT'
          : 'AVAILABLE'),
        checkedAt,
        missingIngredients: missing,
        recipeIngredients: analysis.recipeIngredients,
      };
    });
  }
}
