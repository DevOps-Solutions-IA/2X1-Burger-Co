import { Prisma, ProductKind } from '@prisma/client';
import { RecipesService } from './recipes.service';

function harness(active = true) {
  const recipe = { id: 'recipe', productId: 'product', isActive: active, items: [{ ingredientId: 'ingredient' }] };
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    recipe: {
      findUnique: jest.fn().mockResolvedValue(recipe),
      update: jest.fn().mockImplementation(async ({ data }) => ({ ...recipe, ...data })),
      upsert: jest.fn().mockResolvedValue({ ...recipe, isActive: true }),
      delete: jest.fn(),
    },
    recipeItem: { deleteMany: jest.fn() },
    product: { findUnique: jest.fn() },
  };
  const prisma = {
    ...tx,
    product: { findUnique: jest.fn().mockResolvedValue({ id: 'product', name: 'Burger', kind: ProductKind.PREPARED }) },
    ingredient: { count: jest.fn().mockResolvedValue(1) },
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const audit = { log: jest.fn() };
  return { service: new RecipesService(prisma as never, audit as never), tx, prisma, audit, recipe };
}

describe('Recipes lifecycle (no DB)', () => {
  it('archives without deleting ingredient relationships and audits in the same transaction', async () => {
    const h = harness();
    const result = await h.service.archive('product', 'operator');
    expect(result.isActive).toBe(false);
    expect(h.recipe.items).toEqual([{ ingredientId: 'ingredient' }]);
    expect(h.tx.recipe.update).toHaveBeenCalledWith({ where: { id: 'recipe' }, data: { isActive: false } });
    expect(h.tx.recipeItem.deleteMany).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'operator', action: 'ARCHIVE', oldValues: { isActive: true }, newValues: { isActive: false },
    }), h.tx);
    expect(h.tx.$queryRawUnsafe).toHaveBeenCalledWith('SELECT id FROM products WHERE id = $1 FOR UPDATE', 'product');
    expect(h.tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(h.tx.recipe.findUnique.mock.invocationCallOrder[0]!);
  });

  it('returns 404 when no recipe exists', async () => {
    const h = harness();
    h.tx.recipe.findUnique.mockResolvedValue(null as never);
    await expect(h.service.archive('product', 'operator')).rejects.toMatchObject({ status: 404 });
    expect(h.tx.recipe.update).not.toHaveBeenCalled();
  });

  it('is idempotent when already archived', async () => {
    const h = harness(false);
    await expect(h.service.archive('product', 'operator')).resolves.toEqual(h.recipe);
    expect(h.tx.recipe.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('propagates audit failure to abort the transaction', async () => {
    const h = harness();
    h.audit.log.mockRejectedValue(new Error('audit unavailable'));
    await expect(h.service.archive('product', 'operator')).rejects.toThrow('audit unavailable');
  });

  it('explicitly reactivates on save and audits atomically', async () => {
    const h = harness(false);
    await h.service.upsert('product', { items: [{ ingredientId: 'ingredient', quantity: 2 }] }, 'operator');
    expect(h.tx.recipe.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ isActive: true, items: { create: [expect.objectContaining({ quantity: new Prisma.Decimal(2) })] } }),
    }));
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'UPSERT' }), h.tx);
    expect(h.tx.$queryRawUnsafe).toHaveBeenCalled();
  });

  it('creates a first-time recipe atomically, without touching existing recipe lines', async () => {
    const h = harness();
    h.tx.recipe.findUnique.mockResolvedValue(null as never);
    const input = { items: [{ ingredientId: 'ingredient', quantity: 1.5 }], yieldQuantity: 2 };
    await expect(h.service.create('product', input, 'operator')).resolves.toMatchObject({ productId: 'product' });
    expect(h.tx.recipeItem.deleteMany).not.toHaveBeenCalled();
    expect(h.tx.recipe.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { productId: 'product' },
      create: expect.objectContaining({
        yieldQuantity: new Prisma.Decimal(2),
        items: { create: [expect.objectContaining({ quantity: new Prisma.Decimal(1.5) })] },
      }),
    }));
    expect(h.tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(h.tx.recipe.findUnique.mock.invocationCallOrder[0]!);
    expect(h.tx.recipe.findUnique.mock.invocationCallOrder[0]).toBeLessThan(h.tx.recipe.upsert.mock.invocationCallOrder[0]!);
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE', module: 'recipes' }), h.tx);
  });

  it.each([true, false])('refuses POST when an active or archived recipe already exists (%s)', async (active) => {
    const h = harness(active);
    await expect(h.service.create('product', {
      items: [{ ingredientId: 'ingredient', quantity: 1 }],
    }, 'operator')).rejects.toMatchObject({ status: 409 });
    expect(h.tx.recipeItem.deleteMany).not.toHaveBeenCalled();
    expect(h.tx.recipe.upsert).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.tx.$queryRawUnsafe).toHaveBeenCalledWith('SELECT id FROM products WHERE id = $1 FOR UPDATE', 'product');
  });

  it('keeps the original prepared-only and duplicate-ingredient preconditions for POST', async () => {
    const h = harness();
    await expect(h.service.create('product', { items: [
      { ingredientId: 'ingredient', quantity: 1 }, { ingredientId: 'ingredient', quantity: 2 },
    ] }, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    h.prisma.product.findUnique.mockResolvedValue({ id: 'product', name: 'Direct', kind: ProductKind.DIRECT_STOCK });
    await expect(h.service.create('product', { items: [{ ingredientId: 'ingredient', quantity: 1 }] }, 'operator'))
      .rejects.toMatchObject({ status: 400 });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('aborts new-recipe creation if audit log fails', async () => {
    const h = harness();
    h.tx.recipe.findUnique.mockResolvedValue(null as never);
    h.audit.log.mockRejectedValue(new Error('audit unavailable'));
    await expect(h.service.create('product', {
      items: [{ ingredientId: 'ingredient', quantity: 1 }],
    }, 'operator')).rejects.toThrow('audit unavailable');
  });

  it('continues rejecting duplicated ingredients', async () => {
    const h = harness();
    await expect(h.service.upsert('product', { items: [
      { ingredientId: 'ingredient', quantity: 1 }, { ingredientId: 'ingredient', quantity: 2 },
    ] }, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('Hard-delete of unused recipes (no database)', () => {
  it('removes a never-sold recipe and audits the original composition atomically', async () => {
    const h = harness(false);
    h.tx.recipe.delete = jest.fn().mockResolvedValue({ id: 'recipe' });
    h.tx.product.findUnique.mockResolvedValue({ _count: { saleItems: 0, orderItems: 0 } });
    const result = await h.service.removePermanently('product', 'operator');
    expect(result).toEqual({ success: true, productId: 'product', recipeId: 'recipe' });
    expect(h.tx.recipe.delete).toHaveBeenCalledWith({ where: { id: 'recipe' } });
    expect(h.tx.recipeItem.deleteMany).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({
      action: 'DELETE', module: 'recipes', entityId: 'recipe',
      oldValues: expect.objectContaining({ productId: 'product', items: [{ ingredientId: 'ingredient' }] }),
    }), h.tx);
    expect(h.tx.$queryRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(h.tx.recipe.delete.mock.invocationCallOrder[0]!);
  });

  it.each([[1, 0], [0, 1], [8, 12]])('blocks deletion when commercial records exist (%i sales, %i orders)', async (sales, orders) => {
    const h = harness();
    h.tx.recipe.delete = jest.fn();
    h.tx.product.findUnique.mockResolvedValue({ _count: { saleItems: sales, orderItems: orders } });
    await expect(h.service.removePermanently('product', 'operator')).rejects.toThrow('historial');
    expect(h.tx.recipe.delete).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('does not delete a nonexistent recipe', async () => {
    const h = harness();
    h.tx.recipe.delete = jest.fn();
    h.tx.recipe.findUnique.mockResolvedValue(null as never);
    await expect(h.service.removePermanently('product', 'operator')).rejects.toMatchObject({ status: 404 });
    expect(h.tx.recipe.delete).not.toHaveBeenCalled();
  });

  it('fails on audit errors instead of acknowledging an un-audited deletion', async () => {
    const h = harness();
    h.tx.recipe.delete = jest.fn().mockResolvedValue({ id: 'recipe' });
    h.tx.product.findUnique.mockResolvedValue({ _count: { saleItems: 0, orderItems: 0 } });
    h.audit.log.mockRejectedValue(new Error('audit failed'));
    await expect(h.service.removePermanently('product', 'operator')).rejects.toThrow('audit failed');
  });
});
