import { Prisma, SaleChannel } from '@prisma/client';
import {
 burgerCountFromRecipe, burgerConsumableCodes,
 BURGER_PICK_INGREDIENT_CODE, BURGER_TAKEAWAY_PACK_INGREDIENT_CODE,
} from './burger-consumables';

const buns = (quantity:number,yieldQuantity=1) => ({
  yieldQuantity:new Prisma.Decimal(yieldQuantity),
  items:[{quantity:new Prisma.Decimal(quantity),ingredient:{code:'INS-PAN-HAMB-1U'}}],
});
const meatAddition=() => ({
  yieldQuantity:new Prisma.Decimal(1),
  items:[{quantity:new Prisma.Decimal(1),ingredient:{code:'INS-CARNE-HAMB-100G'}}],
});

describe('Fase 6 — palillos y empaques por hamburguesa, no por carne ni combo',()=>{
 it.each([
  ['Combo 1',1,1],['Combo 2x1',2,2],['Doble Todo (2 carnes, 1 pan)',1,1],
  ['Maxy Family',6,6],
 ])('%s consume %i consumibles por venta individual',(_label,bread,expected)=>{
  expect(burgerCountFromRecipe(buns(bread),new Prisma.Decimal(1)).toNumber()).toBe(expected);
 });
 it('two combos accumulate per hamburger, and fractional old tickets round up',()=>{
  expect(burgerCountFromRecipe(buns(6),new Prisma.Decimal(2)).toNumber()).toBe(12);
  expect(burgerCountFromRecipe(buns(2),new Prisma.Decimal('0.5')).toNumber()).toBe(1);
 });
 it('adiciones de carne, papas y bebidas no son hamburguesas',()=>{
  expect(burgerCountFromRecipe(meatAddition(),new Prisma.Decimal(1)).toNumber()).toBe(0);
  expect(burgerCountFromRecipe(null,new Prisma.Decimal(1)).toNumber()).toBe(0);
 });
 it.each([SaleChannel.MOSTRADOR,SaleChannel.MESA])('%s solo consume palillo',channel=>{
  expect(burgerConsumableCodes(channel)).toEqual([BURGER_PICK_INGREDIENT_CODE]);
 });
 it.each([SaleChannel.PARA_LLEVAR,SaleChannel.DOMICILIO])('%s consume palillo y empaque',channel=>{
  expect(burgerConsumableCodes(channel)).toEqual([
   BURGER_PICK_INGREDIENT_CODE,BURGER_TAKEAWAY_PACK_INGREDIENT_CODE,
  ]);
 });
});
