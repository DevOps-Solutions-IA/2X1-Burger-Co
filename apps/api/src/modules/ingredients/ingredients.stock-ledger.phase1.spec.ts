import { InventoryMovementType, Prisma } from '@prisma/client';
import { IngredientsService } from './ingredients.service';

const d = (value: number | string) => new Prisma.Decimal(value);
function harness(currentStock: number | string = 40) {
  const existing = { id: 'bacon', code: 'TOCINETA', name: 'Tocineta', unitId: 'piece',
    costPrice: d(12), currentStock: d(currentStock), stockMin: d(10), stockMax: d(12), unit: {} };
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    ingredient: {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockImplementation(async ({ data }) => ({ ...existing, ...data })),
      update: jest.fn().mockImplementation(async ({ data }) => ({ ...existing, ...data })),
      delete: jest.fn().mockResolvedValue({ id: 'deleted' }),
    },
    inventoryMovement: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)) };
  const audit = { log: jest.fn() };
  return { tx, audit, service: new IngredientsService(prisma as never, audit as never) };
}

describe('Ingredient stock ledger, phase 1 (isolated mocks)', () => {
  it('registers package opening as exact INITIAL units', async () => {
    const h = harness(0);
    await h.service.create({ code: 'TOCINETA', name: 'Tocineta', unitId: 'piece',
      currentStock: 40, stockMin: 0 }, 'operator');
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      ingredientId: 'bacon', type: InventoryMovementType.INITIAL,
      quantity: d(40), balanceAfter: d(40), referenceType: 'CATALOG_INITIAL_STOCK',
    }) });
  });

  it('logs a negative delta instead of overwriting stock silently', async () => {
    const h = harness(40);
    await h.service.update('bacon', { currentStock: 38, expectedCurrentStock: 40 }, 'operator');
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      ingredientId: 'bacon', quantity: d(-2), balanceAfter: d(38),
      type: InventoryMovementType.ADJUSTMENT, referenceType: 'CATALOG_STOCK_EDIT',
    }) });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'UPDATE' }), h.tx);
  });

  it('does not create movement when updating non-stock information', async () => {
    const h = harness();
    await h.service.update('bacon', { name: 'Tocineta nueva' }, 'operator');
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('blocks a unit change while on-hand inventory exists', async () => {
    const h = harness();
    await expect(h.service.update('bacon', { unitId: 'gram' }, 'operator')).rejects.toThrow('historial');
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
  });

  it('rejects more than 3 decimal places for stock', async () => {
    const h = harness();
    await expect(h.service.update('bacon', { currentStock: 1.0001 }, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
  });

  it('propagates failed audits instead of returning apparent success', async () => {
    const h = harness();
    h.audit.log.mockRejectedValue(new Error('audit failed'));
    await expect(h.service.update('bacon', { currentStock: 39, expectedCurrentStock: 40 }, 'operator')).rejects.toThrow('audit failed');
  });
  it('permanently deletes a never-used zero-stock catalog item with audit in one transaction', async () => {
    const h = harness(0);
    h.tx.ingredient.findUnique.mockResolvedValueOnce({ id: 'bacon', currentStock: d(0), unitId: 'piece' }).mockResolvedValueOnce({
      _count: { purchaseItems: 0, recipeItems: 0, movements: 0, stockCounts: 0 },
    });
    const result = await h.service.remove('bacon', 'operator');
    expect(result.success).toBe(true);
    expect(h.tx.ingredient.delete).toHaveBeenCalledWith({ where: { id: 'bacon' } });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'DELETE' }), h.tx);
  });

  it('refuses to delete on-hand stock even if references are otherwise absent', async () => {
    const h = harness(20);
    await expect(h.service.remove('bacon', 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.ingredient.delete).not.toHaveBeenCalled();
  });

});

describe('Ingredient threshold integrity', () => {
  it('rejects an inverted positive maximum before creating an ingredient', async () => {
    const h = harness();
    await expect(h.service.create({ code: 'TEST', name: 'Test', unitId: 'piece', stockMin: 10, stockMax: 5 }, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.ingredient.create).not.toHaveBeenCalled();
  });
  it.each([0, 10, 12])('accepts a valid or unset maximum %s', async (stockMax) => {
    const h = harness();
    await h.service.create({ code: 'TEST', name: 'Test', unitId: 'piece', stockMin: 10, stockMax }, 'operator');
    expect(h.tx.ingredient.create).toHaveBeenCalledTimes(1);
  });
  it.each([{ stockMin: 13 }, { stockMax: 9 }])('rejects inverted partial updates %j', async (patch) => {
    const h = harness();
    await expect(h.service.update('bacon', patch, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
  it('allows unrelated edits to legacy inverted thresholds and allows repairing them', async () => {
    const h = harness();
    h.tx.ingredient.findUnique.mockResolvedValue({ ...await h.tx.ingredient.findUnique(), stockMax: d(5) });
    await h.service.update('bacon', { name: 'Test edit' }, 'operator');
    await h.service.update('bacon', { stockMax: 12 }, 'operator');
    expect(h.tx.ingredient.update).toHaveBeenCalledTimes(2);
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
});

describe('Catalog ingredient stock concurrency', () => {
  it('rejects stale absolute stock before any write', async () => {
    const h = harness(39);
    await expect(h.service.update('bacon', { currentStock: 45, expectedCurrentStock: 40 }, 'operator')).rejects.toMatchObject({status:409});
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
  it('rejects a changed balance without the observed stock', async () => {
    const h = harness(39);
    await expect(h.service.update('bacon', { currentStock: 40 }, 'operator')).rejects.toMatchObject({status:409});
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
  });
  it('keeps concurrent sale balance on a metadata-only edit', async () => {
    const h = harness(39);
    await h.service.update('bacon', { name: 'Nuevo nombre' }, 'operator');
    expect(h.tx.ingredient.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({currentStock:d(39)})}));
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
});


describe('R12 historical ingredient unit identity',()=>{
  it.each(['recipeItems','packageConversions','movements'])('rejects changing zero-stock ingredient unit with %s history',async reference=>{
    const h=harness(0);
    h.tx.ingredient.findUnique.mockResolvedValueOnce({id:'bacon',unitId:'piece',currentStock:d(0),stockMin:d(10),stockMax:d(12)}).mockResolvedValueOnce({_count:{[reference]:1}});
    await expect(h.service.update('bacon',{unitId:'gram'},'operator')).rejects.toMatchObject({status:400});
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });
});
