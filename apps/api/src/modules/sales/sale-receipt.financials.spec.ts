import { getSaleReceiptFinancials } from './sale-receipt.financials';

describe('Persisted sale receipt financial breakdown', () => {
  const data = { items: [{ totalPrice: 20000 }, { totalPrice: 15000 }], subtotal: 68000,
    manualCharge: 33000, discount: 0, deliveryFee: 0, total: 68000 };

  it('keeps products 35000, charge 33000 and final 68000 separate without another addition', () => {
    const before = JSON.stringify(data);
    expect(getSaleReceiptFinancials(data)).toEqual({ productsSubtotal: 35000, baseSubtotal: 68000,
      manualCharge: 33000, discount: 0, deliveryFee: 0, total: 68000, basis: 'ITEMS' });
    expect(JSON.stringify(data)).toBe(before);
  });

  it('prints an explicit 8000 discount from an unchanged 68000 product base', () => {
    const result = getSaleReceiptFinancials({ ...data, items: [{ totalPrice: 68000 }],
      manualCharge: 0, subtotal: 68000, discount: 8000, total: 60000 });
    expect(result).toMatchObject({ productsSubtotal: 68000, discount: 8000, total: 60000, basis: 'ITEMS' });
  });

  it('recognizes a reference discount already included in legacy item prices', () => {
    const result = getSaleReceiptFinancials({ ...data, items: [{ totalPrice: 55000 }],
      manualCharge: 0, subtotal: 80000, discount: 25000, total: 55000 });
    expect(result).toMatchObject({ productsSubtotal: 55000, baseSubtotal: 80000,
      discount: 25000, total: 55000, basis: 'LEGACY_BASE' });
  });

  it('retains the fee once and reconciles cents with Decimal, not floating-point addition', () => {
    const result = getSaleReceiptFinancials({ items: [{ totalPrice: 0.1 }, { totalPrice: 0.2 }],
      manualCharge: 0.25, deliveryFee: 0.15, subtotal: 0.7, discount: 0.1, total: 0.6 });
    expect(result).toEqual({ productsSubtotal: 0.3, baseSubtotal: 0.7,
      manualCharge: 0.25, discount: 0.1, deliveryFee: 0.15, total: 0.6, basis: 'ITEMS' });
  });

  it('flags unexplained historical differences without inventing an adjustment or rewriting totals', () => {
    const result = getSaleReceiptFinancials({ ...data, subtotal: 68000.01, total: 68000.01 });
    expect(result).toMatchObject({ manualCharge: 33000, total: 68000.01, basis: 'RECORDED_REVIEW' });
  });
});
