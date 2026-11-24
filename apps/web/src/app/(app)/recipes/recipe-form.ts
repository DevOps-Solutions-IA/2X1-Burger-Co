export type RecipeRow = { ingredientId: string; quantity: string; wastePercent: string; notes: string };
export type RecipeMetadata = { name: string; yieldQuantity: string; instructions: string };

export function isRecipeDecimal(value: string, places: number, minimum: number) {
  const number = Number(value);
  const match = value.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e([+-]?\d+))?$/i);
  if (!match || !Number.isFinite(number) || number < minimum) return false;
  const coefficient = match[1]!;
  if (!/[1-9]/.test(coefficient)) return true;
  // Count the input's scale before Number conversion can erase excess precision.
  const fraction = coefficient.split('.')[1] ?? '';
  const trailingZeroes = coefficient.replace('.', '').match(/0+$/)?.[0].length ?? 0;
  return Math.max(0, fraction.length - Number(match[2] ?? 0) - trailingZeroes) <= places;
}

export function toRecipeRows(recipe: { items: Array<{
  ingredientId: string; quantity: number | string; wastePercent?: number | string; notes?: string | null;
}> } | null | undefined): RecipeRow[] {
  return recipe?.items.length ? recipe.items.map((item) => ({
    ingredientId: item.ingredientId,
    quantity: String(item.quantity),
    wastePercent: String(item.wastePercent ?? 0),
    notes: item.notes ?? '',
  })) : [{ ingredientId: '', quantity: '1', wastePercent: '0', notes: '' }];
}

export function recipePayload(rows: RecipeRow[], metadata: RecipeMetadata) {
  if (!isRecipeDecimal(metadata.yieldQuantity, 3, 0.001)
    || rows.some((row) => !isRecipeDecimal(row.quantity, 3, 0.001) || !isRecipeDecimal(row.wastePercent, 2, 0))) {
    throw new Error('Cantidad y rendimiento admiten hasta 3 decimales; merma hasta 2. No se redondean valores.');
  }
  return {
    name: metadata.name,
    yieldQuantity: Number(metadata.yieldQuantity),
    instructions: metadata.instructions,
    items: rows.map((row) => ({
      ingredientId: row.ingredientId,
      quantity: Number(row.quantity),
      wastePercent: Number(row.wastePercent),
      notes: row.notes,
    })),
  };
}
