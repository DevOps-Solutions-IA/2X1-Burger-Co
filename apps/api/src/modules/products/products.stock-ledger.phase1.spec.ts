import { InventoryMovementType, Prisma, ProductKind } from '@prisma/client';
import { ProductsService } from './products.service';

const d = (value: number | string) => new Prisma.Decimal(value);
function harness(currentStock: number | string = 10) {
  const existing = {
    id: 'product', code: 'PAPA', name: 'Papas', kind: ProductKind.DIRECT_STOCK,
    trackStock: true, unitId: 'gram', costPrice: d(5), currentStock: d(currentStock),
    recipes: [], category: {}, unit: {},
  };
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    product: {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockImplementation(async ({ data }) => ({ ...existing, ...data })),
      update: jest.fn().mockImplementation(async ({ data }) => ({ ...existing, ...data })),
      delete: jest.fn().mockResolvedValue({ id: 'deleted' }),
    },
    inventoryMovement: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)) };
  const audit = { log: jest.fn() };
  const service = new ProductsService(prisma as never, audit as never);
  return { tx, prisma, audit, service, existing };
}

describe('Product stock ledger, phase 1 (isolated mocks)', () => {
  it('creates one INITIAL entry for a product opened with stock', async () => {
    const h = harness();
    await h.service.create({ code: 'PAPA', name: 'Papas', kind: ProductKind.DIRECT_STOCK,
      unitId: 'gram', categoryId: 'category', salePrice: 12, currentStock: 120, trackStock: true }, 'operator');
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      productId: 'product', type: InventoryMovementType.INITIAL, quantity: d(120),
      balanceAfter: d(120), referenceType: 'CATALOG_INITIAL_STOCK',
    }) });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'CREATE' }), h.tx);
  });

  it('does not invent an INITIAL movement for zero stock', async () => {
    const h = harness(0);
    await h.service.create({ code: 'PAPA', name: 'Papas', kind: ProductKind.DIRECT_STOCK,
      unitId: 'gram', categoryId: 'category', salePrice: 12, currentStock: 0 }, 'operator');
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('records only the delta when a catalog edit changes existing stock', async () => {
    const h = harness(120);
    await h.service.update('product', { currentStock: 75, expectedCurrentStock: 120 }, 'operator');
    expect(h.tx.$queryRawUnsafe).toHaveBeenCalledWith('SELECT id FROM products WHERE id = $1 FOR UPDATE', 'product');
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      productId: 'product', type: InventoryMovementType.ADJUSTMENT, quantity: d(-45),
      balanceAfter: d(75), referenceType: 'CATALOG_STOCK_EDIT', performedById: 'operator',
    }) });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'UPDATE' }), h.tx);
  });

  it('does not create a movement when only the name or price changes', async () => {
    const h = harness(120);
    await h.service.update('product', { name: 'Papas nuevas', currentStock: 120 }, 'operator');
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('blocks identity/unit changes on products with stock', async () => {
    const h = harness(120);
    await expect(h.service.update('product', { unitId: 'piece' }, 'operator')).rejects.toThrow('historial');
    expect(h.tx.product.update).not.toHaveBeenCalled();
  });

  it('rejects precision that would be rounded by Decimal(10,3)', async () => {
    const h = harness();
    await expect(h.service.update('product', { currentStock: 0.0001 }, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.product.update).not.toHaveBeenCalled();
  });

  it('propagates transaction audit failure', async () => {
    const h = harness();
    h.audit.log.mockRejectedValue(new Error('audit-unavailable'));
    await expect(h.service.update('product', { currentStock: 9, expectedCurrentStock: 10 }, 'operator')).rejects.toThrow('audit-unavailable');
  });
  it('permanently deletes a never-used zero-stock catalog item with audit in one transaction', async () => {
    const h = harness(0);
    h.tx.product.findUnique.mockResolvedValueOnce({ ...h.existing, currentStock: d(0) }).mockResolvedValueOnce({
      _count: { recipes: 0, purchaseItems: 0, saleItems: 0, orderItems: 0, movements: 0, stockCounts: 0 },
    });
    const result = await h.service.remove('product', 'operator');
    expect(result.success).toBe(true);
    expect(h.tx.product.delete).toHaveBeenCalledWith({ where: { id: 'product' } });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'DELETE' }), h.tx);
  });

  it('refuses to delete on-hand stock even if references are otherwise absent', async () => {
    const h = harness(20);
    await expect(h.service.remove('product', 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.product.delete).not.toHaveBeenCalled();
  });

});

describe('Catalog product stock concurrency', () => {
  it('rejects stale absolute stock before any write', async () => {
    const h = harness(9);
    await expect(h.service.update('product', { currentStock: 12, expectedCurrentStock: 10 }, 'operator')).rejects.toMatchObject({status:409});
    expect(h.tx.product.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
  it('rejects a changed balance without the observed stock', async () => {
    const h = harness(9);
    await expect(h.service.update('product', { currentStock: 10 }, 'operator')).rejects.toMatchObject({status:409});
    expect(h.tx.product.update).not.toHaveBeenCalled();
  });
  it('keeps concurrent sale balance on a metadata-only edit', async () => {
    const h = harness(9);
    await h.service.update('product', { name: 'Nuevo nombre' }, 'operator');
    expect(h.tx.product.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({currentStock:undefined})}));
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
});


describe('R12 historical product unit identity', () => {
  it.each(['bundleChildComponents','bundleVersions','saleItems','movements'])('rejects changing zero-stock product unit with %s history',async reference=>{
    const h=harness(0);
    h.tx.product.findUnique.mockResolvedValueOnce(h.existing).mockResolvedValueOnce({_count:{[reference]:1}});
    await expect(h.service.update('product',{unitId:'piece'},'operator')).rejects.toMatchObject({status:400});
    expect(h.tx.product.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('rejects prepared opening stock rather than silently clearing it',async()=>{
    const h=harness(0);
    await expect(h.service.create({code:'NEW',name:'Fixture',kind:ProductKind.PREPARED,unitId:'gram',categoryId:'category',salePrice:10,currentStock:1},'operator')).rejects.toMatchObject({status:400});
    expect(h.tx.product.create).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
});
