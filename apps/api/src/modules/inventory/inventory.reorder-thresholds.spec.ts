import { toDecimal } from '../../common/utils/decimal.util';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { InventoryService } from './inventory.service';

describe('Ingredient reorder suggestions', () => {
  it.each([
    [5, 22],
    [0, 22],
    [null, 22],
    [10, 2],
    [12, 4],
  ])('uses maximum %s or falls back to the minimum-based target', async (max, suggestedQuantity) => {
    const ingredient = {
      id: 'ingredient',
      name: 'Test ingredient',
      code: 'TEST',
      unit: { code: 'UN' },
      currentStock: toDecimal(8),
      stockMin: toDecimal(10),
      stockMax: max == null ? null : toDecimal(max),
    };
    const prisma = {
      ingredient: { findMany: jest.fn().mockResolvedValue([ingredient]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseItem: { findMany: jest.fn().mockResolvedValue([]) },
      inventoryMovement: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const inventory = new InventoryService(prisma as unknown as PrismaService, {} as AuditService);
    const { alerts } = await inventory.getReorderSuggestions();
    expect(alerts).toEqual([expect.objectContaining({
      id: ingredient.id, stockMin: 10, currentStock: 8, severity: 'LOW', suggestedQuantity,
    })]);
  });
});
