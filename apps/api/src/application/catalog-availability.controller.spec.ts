import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CatalogAvailabilityController, CheckPosCartAvailabilityDto, CheckPosCatalogAvailabilityDto } from './catalog-availability.controller';

describe('Phase5 authenticated POS advisory stock contracts',()=>{
 const adapter={
  check:jest.fn(),
  checkCart:jest.fn(),
 };
 const controller=new CatalogAvailabilityController(adapter as never);

 beforeEach(()=>jest.clearAllMocks());

 it('sanitizes missing ingredients and does not leak stock counts or costs to cashier',async()=>{
  adapter.checkCart.mockResolvedValue([{
   productId:'combo',quantity:1,available:false,reasonCode:'INGREDIENT_STOCK_INSUFFICIENT',
   missingIngredients:[
    {ingredientId:'meat',name:'Carne',required:2,available:1},
    {ingredientId:'meat',name:'Carne',required:2,available:1},
   ],
   checkedAt:new Date().toISOString(),
  }]);
  const result=await controller.checkCart({items:[{productId:'combo',quantity:1}]});
  expect(result).toEqual([{
   productId:'combo',available:false,reasonCode:'INGREDIENT_STOCK_INSUFFICIENT',missingNames:['Carne'],
  }]);
  expect(JSON.stringify(result)).not.toMatch(/ingredientId|available":1|required|costPrice/);
  expect(adapter.checkCart).toHaveBeenCalledWith([{productId:'combo',quantity:1}]);
 });

 it('checks catalog SKUs individually, never aggregates unrelated products',async()=>{
  adapter.check.mockImplementation(async(input:{productId:string})=>({
   productId:input.productId,available:true,reasonCode:'AVAILABLE',missingIngredients:[],
  }));
  const result=await controller.checkIndividual({productIds:['combo1','combo2']});
  expect(result).toHaveLength(2);
  expect(adapter.check).toHaveBeenCalledTimes(2);
  expect(adapter.check).toHaveBeenCalledWith({productId:'combo1',quantity:1});
  expect(adapter.check).toHaveBeenCalledWith({productId:'combo2',quantity:1});
  expect(adapter.checkCart).not.toHaveBeenCalled();
 });

 it('rejects empty, oversized and invalid quantity requests before invoking inventory',async()=>{
  const empty=plainToInstance(CheckPosCartAvailabilityDto,{items:[]});
  expect((await validate(empty)).length).toBeGreaterThan(0);
  const oversized=plainToInstance(CheckPosCartAvailabilityDto,{items:Array.from({length:101},()=>({productId:'x',quantity:1}))});
  expect((await validate(oversized)).length).toBeGreaterThan(0);
  for(const invalid of [0,-1,10000000,'NaN']){
   const dto=plainToInstance(CheckPosCartAvailabilityDto,{items:[{productId:'x',quantity:invalid}]});
   expect((await validate(dto)).length).toBeGreaterThan(0);
  }
  const duplicate=plainToInstance(CheckPosCatalogAvailabilityDto,{productIds:['same','same']});
  expect((await validate(duplicate)).length).toBeGreaterThan(0);
 });
});
