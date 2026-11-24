import { ProductKind, Prisma } from '@prisma/client';
import { ProductsService } from './products.service';

describe('Phase 5: operator catalog visibility never hides inactive drinks', () => {
  const items = [
    { id:'old-pepsi',code:'PEPSI',name:'Pepsi 1,5 L anterior',
      kind:ProductKind.DIRECT_STOCK,isActive:false,
      costPrice:new Prisma.Decimal(6000),salePrice:new Prisma.Decimal(8000),
      category:{slug:'bebidas',name:'Bebidas'},unit:{code:'unit'} },
    { id:'old-water',code:'OLD-WATER',name:'Agua anterior',
      kind:ProductKind.DIRECT_STOCK,isActive:false,
      costPrice:new Prisma.Decimal(1000),salePrice:new Prisma.Decimal(3500),
      category:{slug:'aguas',name:'Aguas'},unit:{code:'unit'} },
    { id:'new-zero',code:'PRD-COCA-ZERO-400ML',name:'Coca-Cola Zero 400 ml',
      kind:ProductKind.DIRECT_STOCK,isActive:true,
      costPrice:null,salePrice:new Prisma.Decimal(4000),
      category:{slug:'bebidas',name:'Bebidas'},unit:{code:'unit'} },
  ];
  const findMany=jest.fn().mockResolvedValue(items);
  const service=new ProductsService({product:{findMany}} as never,{log:jest.fn()} as never);

  it('returns every active and inactive SKU in admin catalog, including legacy drinks',async()=>{
    const products=await service.findAll(['products.update']);
    expect(products).toHaveLength(3);
    expect(products.map(p=>p.code)).toEqual(['PEPSI','OLD-WATER','PRD-COCA-ZERO-400ML']);
    expect(findMany).toHaveBeenCalledWith(expect.not.objectContaining({where:expect.anything()}));
    expect(products[0]).toHaveProperty('costPrice');
  });
  it('allows cashiers catalog reads but never returns supplier cost',async()=>{
    const products=await service.findAll([]);
    expect(products).toHaveLength(3);
    expect(products.every(p=>!Object.hasOwn(p,'costPrice'))).toBe(true);
    expect(products.find(p=>p.code==='PEPSI')?.isActive).toBe(false);
  });
});
