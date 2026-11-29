import { Prisma } from '@prisma/client';
import { exactBundleComponentQuantity } from './bundle-component-quantity';
import { DomainAvailabilityAdapter } from './product-availability.adapter';
const d = (v:string) => new Prisma.Decimal(v);
describe('direct bundle precision',()=>{
  it.each([['0.3','0.1','0.03'],['1','9999999.999','9999999.999'],['2','0.001','0.002']])('preserves exact %s x %s', (a,b,expected)=>{
    expect(exactBundleComponentQuantity(d(a),d(b))?.toString()).toBe(expected);
  });
  it.each([['0.001','0.001'],['2','9999999.999'],['0','1'],['-1','1'],['NaN','1'],['Infinity','1'],['0.0001','10'],['1','0.0001']])('rejects invalid or unrepresentable %s x %s',(a,b)=>{
    expect(exactBundleComponentQuantity(d(a),d(b))).toBeNull();
  });
  it.each([['0.3','0.1',true],['0.001','0.001',false]])('availability agrees with checkout for %s x %s',async(a,b,available)=>{
    const products={findOne:jest.fn().mockResolvedValue({id:'combo',name:'Combo',kind:'PREPARED',isActive:true,requiresBundle:true})};
    const recipes={findByProduct:jest.fn().mockResolvedValue({isActive:true,yieldQuantity:d('1'),items:[{ingredientId:'i',quantity:d('1'),wastePercent:d('0'),ingredient:{code:'SYNTHETIC',name:'Ingredient'}}]}),
      findActiveBundle:jest.fn().mockResolvedValue({components:[{productId:'p',quantity:d(b),product:{name:'Drink',kind:'DIRECT_STOCK',isActive:true,trackStock:true}}]})};
    const inventory={findStock:jest.fn().mockResolvedValue({items:[{itemType:'PRODUCT',id:'p',currentStock:10},{itemType:'INGREDIENT',id:'i',currentStock:10}]})};
    const adapter=new DomainAvailabilityAdapter(products as never,recipes as never,{} as never,inventory as never);
    const result=await adapter.check({productId:'combo',quantity:Number(a)});
    expect(result.available).toBe(available);
    expect(result.reasonCode).toBe(available?'AVAILABLE':'QUANTITY_INVALID');
  });
});
