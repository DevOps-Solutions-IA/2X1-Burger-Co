import { Prisma } from '@prisma/client';

type Money = Prisma.Decimal | string | number;
type ReceiptSale = {
  items: Array<{ totalPrice: Money }>;
  subtotal: Money;
  total: Money;
  manualCharge?: Money | null;
  discount?: Money | null;
  deliveryFee?: Money | null;
};

export function getSaleReceiptFinancials(sale: ReceiptSale) {
  const products = sale.items.reduce((sum, item) => sum.add(item.totalPrice), new Prisma.Decimal(0));
  const subtotal = new Prisma.Decimal(sale.subtotal);
  const total = new Prisma.Decimal(sale.total);
  const charge = new Prisma.Decimal(sale.manualCharge ?? 0);
  const discount = new Prisma.Decimal(sale.discount ?? 0);
  const fee = new Prisma.Decimal(sale.deliveryFee ?? 0);
  const computedBase = products.add(fee).add(charge);
  const recordedNetMatches = subtotal.sub(discount).equals(total);
  const basis = recordedNetMatches && computedBase.equals(subtotal) ? 'ITEMS' as const
    : recordedNetMatches && charge.isZero() && discount.greaterThan(0) && computedBase.equals(total)
      ? 'LEGACY_BASE' as const : 'RECORDED_REVIEW' as const;
  return {
    productsSubtotal: products.toNumber(), baseSubtotal: subtotal.toNumber(),
    manualCharge: charge.toNumber(), discount: discount.toNumber(),
    deliveryFee: fee.toNumber(), total: total.toNumber(), basis,
    ...(basis !== 'ITEMS' ? { referenceProductsSubtotal: subtotal.sub(fee).sub(charge).toNumber() } : {}),
  };
}
