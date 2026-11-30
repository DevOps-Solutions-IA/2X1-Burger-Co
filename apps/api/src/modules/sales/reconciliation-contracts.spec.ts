import { Prisma, ProductKind } from '@prisma/client';
import { consumeSaleItemStock, restoreSaleStockFromEvidence } from './sale-stock-evidence';
import { ProductsService } from '../products/products.service';
import { IngredientsService } from '../ingredients/ingredients.service';
const d = (n: string | number) => new Prisma.Decimal(n);
describe('R03 historical cost and original quantity', () => {
  function setup() {
    const original = { id:'debit', productId:'drink', ingredientId:null, quantity:d(2), reversal:null, movement:{unitCost:d(5)} };
    const tx = {
      $queryRawUnsafe: jest.fn(), saleInventoryDebit:{findMany:jest.fn().mockResolvedValue([original])},
      product:{findUnique:jest.fn().mockResolvedValue({id:'drink',currentStock:d(10),costPrice:d(9)}),update:jest.fn()},
      inventoryMovement:{create:jest.fn().mockResolvedValue({id:'return'})},
      saleInventoryReversal:{create:jest.fn()},
    };
    return {tx, original};
  }
  it('restores original quantity and writes linked reversal', async () => {
    const {tx}=setup();
    await expect(restoreSaleStockFromEvidence(tx as never,'sale','operator','sale_conversion')).resolves.toEqual({replayed:false,restored:1});
    expect(tx.product.update).toHaveBeenCalledWith({where:{id:'drink'},data:{currentStock:d(12)}});
    expect(tx.saleInventoryReversal.create).toHaveBeenCalledWith({data:expect.objectContaining({debitId:'debit',inventoryMovementId:'return'})});
  });
  it('requires historical movement cost instead of current cost for an exact reversal', async () => {
    const {tx}=setup();
    await restoreSaleStockFromEvidence(tx as never,'sale','operator','sale_conversion');
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({data:expect.objectContaining({unitCost:d(5)})});
  });
  it('rejects absent original evidence before writing stock', async () => {
    const {tx}=setup(); tx.saleInventoryDebit.findMany.mockResolvedValue([]);
    await expect(restoreSaleStockFromEvidence(tx as never,'sale','operator','sale_conversion')).rejects.toMatchObject({status:409});
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
});
describe('R04 direct bundle decimal arithmetic', () => {
  const child={id:'drink',name:'Drink',kind:ProductKind.DIRECT_STOCK,isActive:true,trackStock:true,currentStock:d(20),costPrice:d(3)};
  const prepared={id:'combo',name:'Combo',kind:ProductKind.PREPARED,requiresBundle:true,recipes:[{isActive:true,yieldQuantity:d(1),items:[{ingredientId:'ingredient',quantity:d(1),wastePercent:d(0),ingredient:{code:'SYNTHETIC'}}]}]};
  function setup(quantity:string) {
    return {$queryRawUnsafe:jest.fn(),
      productBundleVersion:{findFirst:jest.fn().mockResolvedValue({id:'version',components:[{productId:'drink',product:child,quantity:d(quantity)}]})},
      ingredient:{findUnique:jest.fn().mockResolvedValue({id:'ingredient',isActive:true,currentStock:d(10),costPrice:d(1)}),update:jest.fn()},
      product:{findUnique:jest.fn().mockResolvedValue(child),update:jest.fn()},
      inventoryMovement:{create:jest.fn().mockResolvedValue({id:'movement'})}};
  }
  it('uses exact representable decimal quantities and preserves bundle identity',async()=>{
    const tx=setup('0.1');
    const result=await consumeSaleItemStock(tx as never,prepared as never,d('0.3'),'operator','sale','line');
    expect(result.bundleVersionId).toBe('version');
    expect(result.debits.find(x=>x.productId==='drink')?.quantity.toString()).toBe('0.03');
  });
  it('requires rejection of nonrepresentable direct bundle debit rather than silent rounding',async()=>{
    const tx=setup('0.001');
    await expect(consumeSaleItemStock(tx as never,prepared as never,d('0.001'),'operator','sale','line')).rejects.toMatchObject({status:400});
  });
});
describe('R05 zero-stock units with existing references',()=>{
  it.each(['bundleChildComponents','movements','purchaseItems'])('blocks product unit changes with %s',async(ref)=>{
    const tx={$queryRawUnsafe:jest.fn(),product:{findUnique:jest.fn().mockResolvedValueOnce({id:'p',kind:ProductKind.DIRECT_STOCK,unitId:'unit',currentStock:d(0),trackStock:true}).mockResolvedValueOnce({_count:{[ref]:1}}),update:jest.fn()},inventoryMovement:{create:jest.fn()}};
    const prisma={$transaction:jest.fn(async(fn:(t:typeof tx)=>unknown)=>fn(tx))};
    await expect(new ProductsService(prisma as never,{log:jest.fn()} as never).update('p',{unitId:'gram'},'operator')).rejects.toMatchObject({status:400});
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
  it.each(['recipeItems','packageConversions','movements'])('blocks ingredient unit changes with %s',async(ref)=>{
    const tx={$queryRawUnsafe:jest.fn(),ingredient:{findUnique:jest.fn().mockResolvedValueOnce({id:'i',unitId:'unit',currentStock:d(0),stockMin:d(0),stockMax:d(0)}).mockResolvedValueOnce({_count:{[ref]:1}}),update:jest.fn()},inventoryMovement:{create:jest.fn()}};
    const prisma={$transaction:jest.fn(async(fn:(t:typeof tx)=>unknown)=>fn(tx))};
    await expect(new IngredientsService(prisma as never,{log:jest.fn()} as never).update('i',{unitId:'gram'},'operator')).rejects.toMatchObject({status:400});
    expect(tx.ingredient.update).not.toHaveBeenCalled();
    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
  });
});

describe('R03 original ingredient cost and null cost', () => {
  it.each([null, '5'])('retains original cost %s without substituting current price', async originalCost => {
    const tx = {
      $queryRawUnsafe: jest.fn(),
      saleInventoryDebit: { findMany: jest.fn().mockResolvedValue([{
        id:'original', productId:null, ingredientId:'ingredient', quantity:d('2.125'), reversal:null,
        movement:{unitCost:originalCost === null ? null : d(originalCost)},
      }]) },
      ingredient:{findUnique:jest.fn().mockResolvedValue({id:'ingredient',currentStock:d(8),costPrice:d(9)}),update:jest.fn()},
      inventoryMovement:{create:jest.fn().mockResolvedValue({id:'return'})},
      saleInventoryReversal:{create:jest.fn()},
    };
    await restoreSaleStockFromEvidence(tx as never,'sale','operator','order_reopen');
    expect(tx.ingredient.update).toHaveBeenCalledWith({where:{id:'ingredient'},data:{currentStock:d('10.125')}});
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({data:expect.objectContaining({
      unitCost:originalCost === null ? undefined : d(originalCost),
    })});
  });
});
