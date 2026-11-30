import { Prisma, ProductKind } from '@prisma/client';
import { RecipesService } from './recipes.service';
import { SalesService } from '../sales/sales.service';

const decimal = (value: number) => new Prisma.Decimal(value);

function harness(stock = 10, isActive = true) {
  const ingredient = { id: 'ingredient', name: 'Carne', isActive, currentStock: decimal(stock), costPrice: decimal(2) };
  const recipe = { id: 'recipe', productId: 'product', isActive: true, yieldQuantity: decimal(2),
    items: [{ ingredientId: ingredient.id, quantity: decimal(3), wastePercent: decimal(10), ingredient }] };
  const product = { id: 'product', name: 'Burger', kind: ProductKind.PREPARED, isActive: true,
    trackStock: true, salePrice: decimal(10), recipes: [recipe] };
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'cash', status: 'OPEN' }]),
    recipe: {
      findUnique: jest.fn(async () => recipe),
      update: jest.fn(async ({ data }) => Object.assign(recipe, data)),
    },
    product: { findUnique: jest.fn(async () => product),
      findMany: jest.fn(async () => [{ ...product, bundleVersions: [] }]) },
    productBundleVersion: { findFirst: jest.fn().mockResolvedValue(null) },
    saleInventoryDebit: { createMany: jest.fn() },
    ingredient: { findUnique: jest.fn(async () => ingredient), update: jest.fn() },
    inventoryMovement: { create: jest.fn().mockResolvedValue({ id: 'movement' }) },
    paymentMethod: { findMany: jest.fn().mockResolvedValue([{ id: 'cash-payment', code: 'cash' }]) },
    sale: { create: jest.fn().mockResolvedValue({ id: 'sale' }) },
    cashMovement: { create: jest.fn() },
  };
  const audit = { log: jest.fn() };
  const prisma = { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) };
  const recipes = new RecipesService(prisma as never, audit as never);
  const sales = new SalesService(prisma as never, audit as never);
  const sell = (fromCheckout = false) => sales.createInTransaction(tx as never, {
    items: [{ productId: 'product', quantity: 2 }], payments: [{ paymentMethodId: 'cash-payment', amount: 20 }],
  }, 'operator', 'cash', fromCheckout ? { orderTicketId: 'order' } : undefined);
  return { tx, recipe, recipes, sell };
}

describe('Archive stock contract with canonical sales (no DB)', () => {
  it('retains active recipe consumption including yield and waste', async () => {
    const h = harness();
    await h.sell();
    expect(h.tx.ingredient.update).toHaveBeenCalledWith({ where: { id: 'ingredient' }, data: { currentStock: decimal(6.7) } });
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      ingredientId: 'ingredient', quantity: decimal(-3.3), type: 'SALE', performedById: 'operator',
    }) }));
    expect(h.tx.sale.create).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('rejects an archived recipe without stock, sale or cash writes (checkout=%s)', async (fromCheckout) => {
    const h = harness();
    await h.recipes.archive('product', 'operator');
    expect(h.recipe.isActive).toBe(false);
    expect(h.recipe.items).toHaveLength(1);
    await expect(h.sell(fromCheckout)).rejects.toMatchObject({ status: 400, response: expect.objectContaining({
      message: expect.stringContaining('no tiene una receta activa'),
    }) });
    expect(h.tx.sale.create).not.toHaveBeenCalled();
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
    expect(h.tx.ingredient.findUnique).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.cashMovement.create).not.toHaveBeenCalled();
  });

  it('rejects insufficient ingredients on active recipes', async () => {
    const h = harness(1);
    await expect(h.sell()).rejects.toThrow('Stock insuficiente');
    expect(h.tx.sale.create).not.toHaveBeenCalled();
  });
  it.each([false,true])('rejects inactive ingredient without a sale or movement (checkout=%s)',async fromCheckout=>{
    const h=harness(10,false);
    await expect(h.sell(fromCheckout)).rejects.toMatchObject({status:400});
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.sale.create).not.toHaveBeenCalled();
    expect(h.tx.cashMovement.create).not.toHaveBeenCalled();
  });

});
