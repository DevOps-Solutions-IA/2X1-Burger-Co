import { Prisma, ProductKind } from '@prisma/client';
import { InventoryService } from './inventory.service';
const d = (n: string | number) => new Prisma.Decimal(n);
function harness(balance = '10') {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    product: { findUnique: jest.fn().mockResolvedValue({ id: 'p', isActive: true, kind: ProductKind.DIRECT_STOCK, trackStock: true, currentStock: d(balance) }), update: jest.fn() },
    ingredient: { findUnique: jest.fn().mockResolvedValue({ id: 'i', isActive: true, currentStock: d(balance) }), update: jest.fn() },
    inventoryMovement: { create: jest.fn().mockResolvedValue({ id:'movement' }) },
    stockCountSession: {create: jest.fn().mockResolvedValue({id:'count'}),findUniqueOrThrow:jest.fn().mockResolvedValue({id:'count',status:'COMPLETED',scope:'ALL',items:[{}]})},
    stockCountItem: {create:jest.fn()},
  };
  const prisma = { $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)) };
  const audit = {log:jest.fn()};
  return {tx,prisma,audit,service:new InventoryService(prisma as never,audit as never)};
}
describe('Inventory adjustment exactness and sign',()=>{
  it.each([0,0.0001,NaN,Infinity,10000000])('rejects invalid adjustment %s before transaction',async quantity=>{
    const h=harness();
    await expect(h.service.createAdjustment({productId:'p',quantity},'operator')).rejects.toMatchObject({status:400});
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each(['WASTE','DAMAGE','INTERNAL_USE'] as const)('rejects positive %s',async movementType=>{
    const h=harness();
    await expect(h.service.createAdjustment({ingredientId:'i',quantity:1,movementType},'operator')).rejects.toMatchObject({status:400});
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each(['productId','ingredientId'] as const)('rejects overflow for %s',async key=>{
    const h=harness('9999999.999');
    await expect(h.service.createAdjustment({[key]:'id',quantity:0.001},'operator')).rejects.toMatchObject({status:400});
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
  it('records exact negative movement and audited balance',async()=>{
    const h=harness();
    await h.service.createAdjustment({ingredientId:'i',quantity:-0.125,movementType:'WASTE'},'operator');
    expect(h.tx.ingredient.update).toHaveBeenCalledWith({where:{id:'i'},data:{currentStock:d('9.875')}});
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith({data:expect.objectContaining({quantity:d('-0.125'),balanceAfter:d('9.875'),type:'WASTE'})});
    expect(h.audit.log).toHaveBeenCalledTimes(1);
  });
  it('rejects negative resulting balance',async()=>{
    const h=harness();
    await expect(h.service.createAdjustment({productId:'p',quantity:-11},'operator')).rejects.toMatchObject({status:400});
    expect(h.tx.product.update).not.toHaveBeenCalled();
  });
});
describe('Physical count exactness and observed balance',()=>{
  const item={itemType:'PRODUCT' as const,itemId:'p',countedStock:8,expectedStock:10};
  it.each([-1,0.0001,10000000])('rejects invalid count %s before session',async countedStock=>{
    const h=harness();
    await expect(h.service.createStockCount({scope:'ALL',items:[{...item,countedStock}]},'operator')).rejects.toMatchObject({status:400});
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it('rejects duplicate resource before session',async()=>{
    const h=harness();
    await expect(h.service.createStockCount({scope:'ALL',items:[item,item]},'operator')).rejects.toMatchObject({status:400});
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it('rejects stale observed balance before item writes',async()=>{
    const h=harness('9');
    await expect(h.service.createStockCount({scope:'ALL',items:[item]},'operator')).rejects.toMatchObject({status:409});
    expect(h.tx.stockCountItem.create).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
  it('links count movement to the session and preserves exact difference',async()=>{
    const h=harness();
    await h.service.createStockCount({scope:'ALL',items:[{...item,countedStock:8.125}]},'operator');
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledWith({data:expect.objectContaining({quantity:d('-1.875'),balanceAfter:d('8.125'),referenceType:'CONTEO_FISICO',referenceId:'count'})});
    expect(h.audit.log).toHaveBeenCalledTimes(1);
  });
  it('locks mixed resources in deterministic order',async()=>{
    const h=harness();
    await h.service.createStockCount({scope:'ALL',items:[item,{itemType:'INGREDIENT',itemId:'i',countedStock:9,expectedStock:10}]},'operator');
    expect(h.tx.$queryRawUnsafe.mock.calls.map(args=>args[1])).toEqual(['i','p']);
  });
  it('preserves legacy count callers without an observation',async()=>{
    const h=harness();
    await h.service.createStockCount({scope:'ALL',items:[{itemType:'PRODUCT',itemId:'p',countedStock:8}]},'operator');
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledTimes(1);
  });
});
