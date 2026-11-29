import { CashSessionStatus, OrderTicketStatus, Prisma, ProductKind, SaleStatus } from '@prisma/client';
import { OrdersService } from './orders.service';

function harness(lockedStatus: CashSessionStatus) {
  const product = { id: 'product', name: 'Product', kind: ProductKind.DIRECT_STOCK,
    currentStock: new Prisma.Decimal(5), costPrice: new Prisma.Decimal(2), recipes: [] };
  const sale = { id: 'sale', number: 'SALE-1', status: SaleStatus.PAID,
    items: [{ quantity: new Prisma.Decimal(1), product }],
    payments: [{ amount: new Prisma.Decimal(10), paymentMethodId: 'cash-method' }] };
  const order = { id: 'order', number: 'CMD-1', status: OrderTicketStatus.PAID,
    type: 'COUNTER', tableId: null, cashSessionId: 'cash', sale, items: [], notes: null };
  const cashLocks: unknown[][] = [];
  const query = (sql: TemplateStringsArray | string, ...values: unknown[]) => {
    if (String(sql).includes('cash_sessions')) {
      cashLocks.push(values);
      return [{ id: 'cash', status: lockedStatus }];
    }
    return [];
  };
  const tx = {
    $queryRaw: jest.fn(async (sql: TemplateStringsArray, ...values: unknown[]) => query(sql, ...values)),
    $queryRawUnsafe: jest.fn(async (sql: string, ...values: unknown[]) => query(sql, ...values)),
    orderTicket: { findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({ ...order, status: OrderTicketStatus.OPEN }) },
    // This earlier read is deliberately stale: only the locked read can fence a completed close.
    cashSession: { findFirst: jest.fn().mockResolvedValue({ id: 'cash', status: CashSessionStatus.OPEN }) },
    product: { findUnique: jest.fn().mockResolvedValue(product), update: jest.fn() },
    ingredient: { update: jest.fn() },
    inventoryMovement: { create: jest.fn().mockResolvedValue({ id: 'return-movement' }) },
    saleInventoryDebit: {
      findMany: jest.fn().mockResolvedValue([{
        id: 'original-debit', saleId: 'sale', productId: 'product',
        ingredientId: null, quantity: new Prisma.Decimal(1), reversal: null,
        movement: { unitCost: new Prisma.Decimal(2) },
      }]),
    },
    saleInventoryReversal: { create: jest.fn() },
    cashMovement: { create: jest.fn() }, sale: { update: jest.fn() },
  };
  const prisma = { orderTicket: { findUnique: jest.fn().mockResolvedValue(order) },
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) };
  const audit = { log: jest.fn() };
  const realtime = { publishOrderUpdated: jest.fn(), publishOperationalRefresh: jest.fn() };
  const service = new OrdersService(prisma as never, audit as never, {} as never, realtime as never,
    {} as never, {} as never, {} as never, {} as never);
  return { service, tx, audit, realtime, cashLocks };
}

describe('order reopen fences direct cash reversals (no database)', () => {
  it('rejects a closed locked session despite stale OPEN reads before restoring stock or reversing cash', async () => {
    const h = harness(CashSessionStatus.CLOSED);
    await expect(h.service.reopen('order', { reason: 'Customer correction', expectedSaleId: 'sale' },
      'operator', ['products.update'])).rejects.toMatchObject({
      status: 409, response: { code: 'CASH_SESSION_NOT_OPEN' },
    });
    expect(h.cashLocks).toEqual([['cash']]);
    expect(h.tx.product.update).not.toHaveBeenCalled();
    expect(h.tx.ingredient.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.cashMovement.create).not.toHaveBeenCalled();
    expect(h.tx.sale.update).not.toHaveBeenCalled();
    expect(h.tx.orderTicket.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.realtime.publishOrderUpdated).not.toHaveBeenCalled();
  });

  it('retains an open-session reversal using the same cash session after fencing', async () => {
    const h = harness(CashSessionStatus.OPEN);
    await expect(h.service.reopen('order', { reason: 'Customer correction', expectedSaleId: 'sale' },
      'operator', ['products.update'])).resolves.toMatchObject({ success: true });
    expect(h.cashLocks).toEqual([['cash']]);
    expect(h.tx.inventoryMovement.create).toHaveBeenCalledTimes(1);
    expect(h.tx.cashMovement.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      cashSessionId: 'cash', referenceType: 'order_reopen', amount: new Prisma.Decimal(-10),
    }) });
  });
});
