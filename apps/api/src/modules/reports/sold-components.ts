import { Prisma } from '@prisma/client';

type Quantity = Prisma.Decimal | number | string;
type DatedUnit = { code: string; createdAt?: Date; updatedAt?: Date };
type RecipeEvidence = {
  isActive: boolean;
  updatedAt: Date;
  yieldQuantity: Quantity;
  items: { quantity: Quantity; ingredient: {
    code: string; createdAt?: Date; updatedAt?: Date; unit: DatedUnit;
  } }[];
};
type SoldItem = {
  productId: string;
  quantity: Quantity;
  product: {
    code?: string;
    name: string;
    kind?: string;
    category?: { slug: string };
    unit?: { code: string };
    recipes?: RecipeEvidence[];
  };
};

type Component = 'meat' | 'bread' | 'friesPortions' | 'drinks';
export type SoldComponents = {
  meat: number | null;
  bread: number | null;
  friesPortions: number | null;
  drinks: number | null;
  coverage: Record<Component, 'complete' | 'partial' | 'unavailable'>;
  basis: 'current_recipe';
  warnings: string[];
  // Indicative sold product quantities, NOT inferred missing component quantities. Absent in older snapshots.
  unresolvedByProduct?: { productId: string; soldQuantity: number; components: Component[] }[];
};

function positive(value: Quantity) {
  try {
    const decimal = new Prisma.Decimal(value);
    return decimal.isFinite() && decimal.gt(0) ? decimal : null;
  } catch {
    return null;
  }
}

// piece is seeded; unit and the explicit PAPA FRANCESA product code were verified by the owner locally.
const countUnits = new Set(['piece', 'unit']);
// Ingredient identifiers, not product SKUs. New products use the same recipe expansion.
const ingredientComponents = new Map<string, Component>([
  ['CARNE-100', 'meat'],
  ['PAN-HAMB', 'bread'],
  ['PAPA-PORCION', 'friesPortions'],
]);
const maxyFamilyAliases = new Set(['maxy family', 'maxi family', 'maxyfamily', 'maxifamily']);

/** Current recipe only, never a historical snapshot or a stock/waste calculation. */
export function summarizeSoldComponents(sales: readonly { status?: string; soldAt: Date; items: SoldItem[] }[]): SoldComponents {
  const keys: Component[] = ['meat', 'bread', 'friesPortions', 'drinks'];
  const totals = { meat: new Prisma.Decimal(0), bread: new Prisma.Decimal(0),
    friesPortions: new Prisma.Decimal(0), drinks: new Prisma.Decimal(0) };
  const evidenced = { meat: false, bread: false, friesPortions: false, drinks: false };
  const missing = { meat: false, bread: false, friesPortions: false, drinks: false };
  let hasUnknownCombo = false;
  let hasRecipe = false;
  const warnings = new Set<string>();
  const markMissing = () => { for (const key of keys) missing[key] = true; };
  const unresolvedProducts = new Map<string, { productId: string; soldQuantity: Prisma.Decimal; components: Component[] }>();
  const recordUnresolved = (productId: string, quantity: Prisma.Decimal, unresolved: Set<Component>) => {
    const components = keys.filter(key => unresolved.has(key));
    if (!components.length) return;
    const key = JSON.stringify([productId, components]);
    const previous = unresolvedProducts.get(key);
    unresolvedProducts.set(key, { productId, components, soldQuantity: quantity.add(previous?.soldQuantity ?? 0) });
  };

  for (const sale of sales) {
    if (sale.status && sale.status !== 'PAID') continue;
    for (const item of sale.items) {
      const quantity = positive(item.quantity);
      if (!quantity) {
        markMissing();
        warnings.add(`${item.product.name}: cantidad no valida; no incluida.`);
        continue;
      }
      const product = item.product;
      const unresolved = new Set<Component>();
      const directComponent = product.code === 'PAPA FRANCESA' ? 'friesPortions'
        : ['bebidas', 'aguas'].includes(product.category?.slug ?? '') ? 'drinks' : null;
      if (directComponent) {
        if (countUnits.has(product.unit?.code ?? '')) {
          totals[directComponent] = totals[directComponent].add(quantity);
          evidenced[directComponent] = true;
        } else {
          missing[directComponent] = true;
          unresolved.add(directComponent);
          warnings.add(`${product.name}: unidad sin equivalencia acreditada; no incluida.`);
        }
      }
      const activeRecipes = product.recipes?.filter(recipe => recipe.isActive) ?? [];
      const recipe = activeRecipes.length === 1 ? activeRecipes[0] : undefined;
      const isMaxyFamily = [product.code, product.name].some(value =>
        value !== undefined && maxyFamilyAliases.has(value.trim().toLowerCase()));
      const hasPortionIngredient = activeRecipes.some(candidate => candidate.items.some(entry =>
        entry.ingredient.code === 'PAPA-PORCION'));
      const ownerFriesFallback = isMaxyFamily && !hasPortionIngredient && directComponent !== 'friesPortions';
      if (ownerFriesFallback) {
        // Owner rule: six burgers + ONE personal fries portion. No grams conversion or invented beverage SKU.
        totals.friesPortions = totals.friesPortions.add(quantity);
        evidenced.friesPortions = true;
        warnings.add('Maxy Family: fallback owner explicito de 1 porcion personal de papitas por combo (6 burgers); carnes/panes solo por receta actual, bebida incluida sin equivalencia estructurada.');
      }
      // A standalone evidenced product needs no recipe, but an existing recipe must still be expanded.
      if (directComponent && !product.recipes?.length && !isMaxyFamily) {
        recordUnresolved(item.productId, quantity, unresolved);
        continue;
      }
      if (directComponent !== 'drinks') {
        missing.drinks = true;
        unresolved.add('drinks');
        hasUnknownCombo = true;
      }
      const yieldQuantity = recipe ? positive(recipe.yieldQuantity) : null;
      if (!recipe || !yieldQuantity || !recipe.items.length) {
        missing.meat = true;
        missing.bread = true;
        unresolved.add('meat');
        unresolved.add('bread');
        if (directComponent !== 'friesPortions' && !ownerFriesFallback) {
          missing.friesPortions = true;
          unresolved.add('friesPortions');
        }
        warnings.add(`${product.name}: sin receta actual unica, activa y valida; composicion no disponible.`);
        recordUnresolved(item.productId, quantity, unresolved);
        continue;
      }
      if (directComponent !== 'drinks') hasRecipe = true;
      const found = { meat: false, bread: false, friesPortions: false, drinks: false };
      for (const entry of recipe.items) {
        const component = ingredientComponents.get(entry.ingredient.code);
        if (!component || component === directComponent) continue;
        if (component === 'meat' || component === 'bread') hasRecipe = true;
        const amount = positive(entry.quantity);
        if (!countUnits.has(entry.ingredient.unit.code) || !amount) {
          missing[component] = true;
          unresolved.add(component);
          warnings.add(`${product.name}: ${entry.ingredient.code} sin cantidad/unidad acreditada.`);
          continue;
        }
        // Sold composition excludes stock waste. Each paid SaleItem is expanded once, including combos.
        totals[component] = totals[component].add(quantity.mul(amount).div(yieldQuantity));
        evidenced[component] = true;
        // Retain conservative historical coverage while explicitly using the owner's current-recipe basis.
        if (component === 'meat' || component === 'bread') missing[component] = true;
        found[component] = true;
      }
      for (const key of ['meat', 'bread'] as const) {
        if (!found[key] && directComponent !== 'drinks') {
          missing[key] = true;
          unresolved.add(key);
        }
      }
      if (!found.friesPortions && !directComponent && !ownerFriesFallback) {
        missing.friesPortions = true;
        unresolved.add('friesPortions');
      }
      recordUnresolved(item.productId, quantity, unresolved);
    }
  }
  if (hasUnknownCombo) {
    warnings.add('Bebidas incluidas en combos sin equivalencia estructurada: no se deducen del nombre. Papas solo por porcion explicita o regla owner Maxy Family, nunca por gramos.');
  }
  if (hasRecipe) {
    warnings.add('Carnes y panes: calculados con receta actual, no cantidades historicas acreditadas, incluso para ventas anteriores o productos DIRECT_STOCK. No hay snapshot de composicion/codigo/unidad del insumo. No incluye merma ni modificaciones no estructuradas. Codigos CARNE-100 y PAN-HAMB; porciones explicitas PAPA-PORCION.');
    warnings.add('Insumos actuales: codigo/unidad historicos no verificables; updatedAt tambien cambia por stock. Se conserva solo el calculo con receta actual.');
  }
  if (keys.some(key => missing[key])) warnings.add('Conteos parciales: solo cantidades con evidencia; lo no disponible no equivale a cero.');
  const count = (key: Component) => missing[key] && !evidenced[key] ? null : totals[key].toNumber();
  const coverage = (key: Component) => !missing[key] ? 'complete' : evidenced[key] ? 'partial' : 'unavailable';
  return {
    meat: count('meat'), bread: count('bread'), drinks: count('drinks'),
    friesPortions: count('friesPortions'),
    coverage: { meat: coverage('meat'), bread: coverage('bread'), friesPortions: coverage('friesPortions'), drinks: coverage('drinks') },
    basis: 'current_recipe', warnings: [...warnings],
    unresolvedByProduct: [...unresolvedProducts.values()].map(entry => ({
      ...entry, soldQuantity: entry.soldQuantity.toNumber(),
    })),
  };
}
