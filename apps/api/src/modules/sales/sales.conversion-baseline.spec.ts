import { OrderTicketType, Prisma, ProductKind } from '@prisma/client';
import { SalesService } from './sales.service';
import { captureKitchenServedSnapshot } from '../orders/kitchen-preparation-progress';

describe('owner sale conversion baseline and financial snapshots retained (no DB)', () => {
  function harness() {
    const decimal = (value: string) => new Prisma.Decimal(value);
    const product = { id: 'product', name: 'Product', kind: ProductKind.DIRECT_STOCK,
      isActive: true, currentStock: decimal('5'), costPrice: decimal('2') };
    const item = { productId: 'product', quantity: decimal('1.001'), unitPrice: decimal('10.01'),
      totalPrice: decimal('10.02'), notes: 'Original', product };
    const sale = { id: 'sale', number: 'SALE-001', status: 'PAID', orderTicketId: null,
      conversion: null, cashSessionId: 'cash', cashSession: { status: 'OPEN' },
      subtotal: decimal('13.02'), total: decimal('13.02'), deliveryFee: decimal('2'),
      manualCharge: decimal('1'), discount: decimal('0'), items: [item], payments: [] };
    const order = { id: 'order', number: 'MOSTRADOR-001', items: [item] };
    const tx = {
      $queryRaw: jest.fn(async (sql: TemplateStringsArray) => sql.join('').includes('"cash_sessions"')
        ? [{ id: 'cash', status: 'OPEN' }] : []),
      $queryRawUnsafe: jest.fn(), $executeRaw: jest.fn(),
      sale: { findUnique: jest.fn().mockResolvedValue(sale), update: jest.fn() },
      // A conversion must reverse the exact immutable debit evidence rather
      // than infer today's consumption from the product or recipe snapshot.
      saleInventoryDebit: { findMany: jest.fn().mockResolvedValue([{
        id: 'original-debit', saleId: 'sale', productId: 'product', ingredientId: null,
        quantity: decimal('1.001'), reversal: null, movement: { unitCost: decimal('2') },
      }]) },
      saleInventoryReversal: { create: jest.fn().mockResolvedValue({ id: 'reversal' }) },
      product: { findUnique: jest.fn().mockResolvedValue(product), update: jest.fn() },
      inventoryMovement: { create: jest.fn().mockResolvedValue({ id: 'reversal-movement' }) },
      orderTicket: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue(order) },
      saleConversion: { create: jest.fn().mockResolvedValue({ id: 'conversion' }) },
    };
    const audit = { log: jest.fn() };
    const service = new SalesService({ $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never,
      audit as never);
    return { service, sale, tx, audit };
  }

  it('creates an explicit zero-served baseline without reconstructing rounded lines or adjustments', async () => {
    const h = harness();
    await h.service.convertToOrder('sale', { type: OrderTicketType.COUNTER, reason: 'Customer correction' }, 'operator');
    expect(h.tx.orderTicket.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      status: 'OPEN', kitchenServedSnapshot: captureKitchenServedSnapshot([]),
      subtotal: h.sale.total, manualCharge: h.sale.manualCharge, discount: h.sale.discount,
      deliveryFee: h.sale.deliveryFee,
      items: { create: [{ productId: 'product', quantity: h.sale.items[0]!.quantity,
        unitPrice: h.sale.items[0]!.unitPrice, totalPrice: h.sale.items[0]!.totalPrice, notes: 'Original' }] },
    }) }));
    expect(h.tx.saleInventoryDebit.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { saleId: 'sale' }, include: { reversal: true, movement: { select: { unitCost: true } } },
    }));
    expect(h.tx.saleInventoryReversal.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      debitId: 'original-debit', inventoryMovementId: 'reversal-movement',
      reason: 'sale_conversion', actorId: 'operator',
    }) });
    expect(h.audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'CONVERT_TO_ORDER' }), h.tx);
  });

  it('rejects a duplicate conversion before restoring stock or creating another order', async () => {
    const h = harness();
    h.tx.sale.findUnique.mockResolvedValue({ ...h.sale, conversion: { id: 'existing' } });
    await expect(h.service.convertToOrder('sale', {
      type: OrderTicketType.COUNTER, reason: 'Customer correction',
    }, 'operator')).rejects.toMatchObject({ status: 409 });
    expect(h.tx.product.update).not.toHaveBeenCalled();
    expect(h.tx.orderTicket.create).not.toHaveBeenCalled();
  });
  it('requires historical debit evidence before any conversion writes', async () => {
    const h = harness();
    h.tx.saleInventoryDebit.findMany.mockResolvedValue([]);
    await expect(h.service.convertToOrder('sale', {
      type: OrderTicketType.COUNTER, reason: 'Customer correction',
    }, 'operator')).rejects.toMatchObject({ status: 409 });
    expect(h.tx.product.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.sale.update).not.toHaveBeenCalled();
    expect(h.tx.orderTicket.create).not.toHaveBeenCalled();
    expect(h.tx.saleConversion.create).not.toHaveBeenCalled();
  });

  it('rejects converting a paid sale into a new order containing an inactive product', async () => {
    const h = harness();
    h.sale.items[0]!.product.isActive = false;
    await expect(h.service.convertToOrder('sale', {
      type: OrderTicketType.COUNTER, reason: 'Customer correction',
    }, 'operator')).rejects.toMatchObject({ status: 400 });
    expect(h.tx.product.update).not.toHaveBeenCalled();
    expect(h.tx.inventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.sale.update).not.toHaveBeenCalled();
    expect(h.tx.orderTicket.create).not.toHaveBeenCalled();
  });

});
