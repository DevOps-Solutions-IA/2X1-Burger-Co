import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpsertRecipeDto } from './upsert-recipe.dto';

function validate(values: { quantity?: number; wastePercent?: number; yieldQuantity?: number }) {
  return validateSync(plainToInstance(UpsertRecipeDto, {
    yieldQuantity: values.yieldQuantity ?? 1,
    items: [{ ingredientId: 'ingredient', quantity: values.quantity ?? 1, wastePercent: values.wastePercent ?? 0 }],
  }));
}

describe('Recipe persisted decimal precision', () => {
  it.each([
    { quantity: 1.2345 }, { wastePercent: 0.005 }, { yieldQuantity: 1.2345 },
    { wastePercent: 1e-7 }, { quantity: 1e-7 }, { yieldQuantity: 1e-7 },
  ])('rejects excess precision without rounding: %j', (values) => {
    expect(validate(values).length).toBeGreaterThan(0);
  });

  it.each([
    { quantity: 1.234, wastePercent: 0.01, yieldQuantity: 1.234 },
    { quantity: 0.001, wastePercent: 0, yieldQuantity: 0.001 },
    { quantity: 2, wastePercent: 12.5, yieldQuantity: 2 },
  ])('accepts exact schema precision: %j', (values) => {
    expect(validate(values)).toEqual([]);
  });
});
