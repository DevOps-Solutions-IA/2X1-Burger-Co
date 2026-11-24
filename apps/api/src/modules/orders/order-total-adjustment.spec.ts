import { Prisma } from '@prisma/client';
import { calculateOrderTotal, resolveDesiredOrderTotal } from './order-total-adjustment';

describe('global order total adjustment', () => {
  it.each([
    [35000, 0, 68000, 33000, 0],
    [68000, 0, 60000, 0, 8000],
    [35000, 5000, 68000, 28000, 0],
    [35000, 0, 35000, 0, 0],
    [35.01, 0, 35.02, 0.01, 0],
  ])('keeps products %s and fee %s independent of desired total %s', (products, fee, desired, charge, discount) => {
    const items = [{ quantity: 1, unitPrice: products }];
    const before = JSON.stringify(items);
    const adjustment = resolveDesiredOrderTotal(new Prisma.Decimal(products), new Prisma.Decimal(fee), desired);
    expect(adjustment.manualCharge.toNumber()).toBe(charge);
    expect(adjustment.discount.toNumber()).toBe(discount);
    expect(calculateOrderTotal(new Prisma.Decimal(products), new Prisma.Decimal(fee), adjustment).toNumber()).toBe(desired);
    expect(JSON.stringify(items)).toBe(before);
  });

  it('clears an adjustment explicitly without negative charges', () => {
    const cleared = resolveDesiredOrderTotal(new Prisma.Decimal(35000), new Prisma.Decimal(0), null);
    expect(cleared.manualCharge.toNumber()).toBe(0);
    expect(cleared.discount.toNumber()).toBe(0);
  });

  it.each([0, -1, NaN, Infinity, 0.001, 10000000000])('rejects invalid desired amounts %s', (desired) => {
    expect(() => resolveDesiredOrderTotal(new Prisma.Decimal(35000), new Prisma.Decimal(0), desired)).toThrow();
  });

  it('rejects discounts greater than the new bill after removing products', () => {
    expect(() => calculateOrderTotal(new Prisma.Decimal(1000), new Prisma.Decimal(0), {
      manualCharge: new Prisma.Decimal(0), discount: new Prisma.Decimal(8000),
    })).toThrow();
  });
});
