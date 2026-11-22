import { OrderTicketType, Prisma, ProductKind } from '@prisma/client';
import { SalesService } from './sales.service';

function harness() {
  const amount = new Prisma.Decimal('10.01');
  const product = { id: 'product', name: 'Product', kind: ProductKind.DIRECT_STOCK,
    isActive: true, trackStock: true, salePrice: amount,
    currentStock: new Prisma.Decimal(5), costPrice: new Prisma.Decimal(2) };
  const item = { productId: 'product', quantity: new Prisma.Decimal(1), unitPrice: amount,
    totalPrice: amount, notes: null, product };
  const order = { id: 'order', number: 'CMD-001', type: OrderTicketType.COUNTER, status: 'PAID',
    cashSessionId: 'cash-original', items: [item], tableId: null, kitchenServedSnapshot: null,
    sale: { id: 'final-sale', status: 'PAID', items: [item], payments: [] } };
  const sale = { id: 'sale', number: 'SALE-001', status: 'PAID', orderTicketId: null,
    cashSessionId: 'cash-original', cashSession: { status: 'OPEN' }, conversion: null as unknown,
    items: [item], payments: [], subtotal: amount, total: amount, deliveryFee: new Prisma.Decimal(0),
    manualCharge: new Prisma.Decimal(0), discount: new Prisma.Decimal(0) };
  const writes: jest.Mock[] = [];
  const mutations = () => {
    const create = jest.fn().mockResolvedValue({});
    const update = jest.fn().mockResolvedValue({});
    const createMany = jest.fn().mockResolvedValue({});
    const deleteMany = jest.fn().mockResolvedValue({});
    writes.push(create, update, createMany, deleteMany);
    return { create, update, createMany, deleteMany };
  };
  const tx = {
    $queryRaw: jest.fn(), $queryRawUnsafe: jest.fn(), $executeRaw: jest.fn(),
    sale: { ...mutations(), findUnique: jest.fn().mockResolvedValue(sale) },
    saleConversion: { ...mutations(), findUnique: jest.fn().mockResolvedValue({ orderTicketId: order.id }) },
    orderTicket: { ...mutations(), findMany: jest.fn().mockResolvedValue([]), findUniqueOrThrow: jest.fn() },
    orderTicketItem: mutations(), product: {
      ...mutations(),
      findUnique: jest.fn().mockResolvedValue(product),
      findMany: jest.fn().mockResolvedValue([{...product,recipes:[],bundleVersions:[]}]),
    },
    ingredient: mutations(), inventoryMovement: mutations(), saleInventoryDebit: mutations(),
    cashMovement: mutations(), diningTable: mutations(),
    paymentMethod: { findMany: jest.fn().mockResolvedValue([]) },
  };
  writes.push(tx.$executeRaw);
  // Run the real shared helper; only the transactional SQL transport is simulated.
  const fence = jest.fn().mockResolvedValue([{ id: 'cash-original', status: 'CLOSED' }]);
  tx.$queryRaw.mockImplementation((sql: TemplateStringsArray, ...values: unknown[]) => {
    if (sql.join('').includes('"cash_sessions"')) return fence(...values);
    return Promise.resolve([]);
  });
  const audit = { log: jest.fn() };
  const service = new SalesService({ $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never, audit as never);
  return { service, tx, sale, order, writes, audit, fence };
}

describe('Sales financial writes require the transaction cash-session fence (pure, no DB)', () => {
  it('rejects a stale CLOSED session before createInTransaction performs any write', async () => {
    const h = harness();
    await expect(h.service.createInTransaction(h.tx as never, { items: [], payments: [] },
      'operator', 'cash-original')).rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
    expect(h.fence).toHaveBeenCalledWith('cash-original');
    for (const write of h.writes) expect(write).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it.each(['convert', 'reopen'] as const)('fences %s after the existing OPEN read but before reversals', async mode => {
    const h = harness();
    if (mode === 'reopen') h.sale.conversion = { orderTicketId: h.order.id, orderTicket: h.order };
    h.fence.mockImplementation(async id => {
      expect(id).toBe('cash-original');
      expect(h.tx.sale.findUnique).toHaveBeenCalledTimes(1);
      return [{ id, status: 'CLOSED' }];
    });
    const before = JSON.stringify(h.sale);
    const action = mode === 'convert'
      ? h.service.convertToOrder('sale', { type: OrderTicketType.COUNTER, reason: 'Customer correction' }, 'operator')
      : h.service.reopenConvertedOrder('sale', { reason: 'Customer correction' }, 'operator');
    await expect(action).rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
    expect(h.fence).toHaveBeenCalledTimes(1);
    for (const write of h.writes) expect(write).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(JSON.stringify(h.sale)).toBe(before);
  });

  it('awaits the create fence before proceeding to payment reads', async () => {
    const h = harness();
    let release!: (rows: { id: string; status: string }[]) => void;
    h.fence.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const stop = new Error('Payment validation reached only after the fence');
    h.tx.paymentMethod.findMany.mockRejectedValue(stop);
    const pending = h.service.createInTransaction(h.tx as never, { items: [], payments: [] }, 'operator', 'cash-original');
    const completion = expect(pending).rejects.toBe(stop);
    await Promise.resolve();
    expect(h.fence).toHaveBeenCalledWith('cash-original');
    expect(h.tx.paymentMethod.findMany).not.toHaveBeenCalled();
    release([{ id: 'cash-original', status: 'OPEN' }]);
    await completion;
    for (const write of h.writes) expect(write).not.toHaveBeenCalled();
  });

  it('also fences the actual reversal session when converted order and source sessions differ', async () => {
    const h = harness();
    h.order.cashSessionId = 'cash-reversal';
    h.sale.conversion = { orderTicketId: h.order.id, orderTicket: h.order };
    h.fence.mockImplementation(async id => [{ id, status: id === 'cash-original' ? 'OPEN' : 'CLOSED' }]);
    await expect(h.service.reopenConvertedOrder('sale', { reason: 'Customer correction' }, 'operator'))
      .rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
    expect(h.fence.mock.calls).toEqual([['cash-original'], ['cash-reversal']]);
    for (const write of h.writes) expect(write).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('preserves OPEN-session sale amounts, quantities and cash binding after the shared fence', async () => {
    const h = harness();
    h.fence.mockResolvedValue([{ id: 'cash-original', status: 'OPEN' }]);
    h.tx.paymentMethod.findMany.mockResolvedValue([{ id: 'cash-payment', code: 'cash' }]);
    h.tx.sale.create.mockResolvedValue({ ...h.sale, id: 'created' });
    await h.service.createInTransaction(h.tx as never, {
      items: [{ productId: 'product', quantity: 1, unitPrice: 10.01 }],
      payments: [{ paymentMethodId: 'cash-payment', amount: 10.01 }],
    }, 'operator', 'cash-original');
    expect(h.tx.sale.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      total: new Prisma.Decimal('10.01'), cashSessionId: 'cash-original',
      items: { create: [expect.objectContaining({ quantity: new Prisma.Decimal(1),
        unitPrice: new Prisma.Decimal('10.01'), totalPrice: new Prisma.Decimal('10.01') })] },
    }) }));
    expect(h.tx.cashMovement.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      cashSessionId: 'cash-original', amount: new Prisma.Decimal('10.01'),
    }) }));
    expect(h.tx.product.update).toHaveBeenCalledWith({ where: { id: 'product' },
      data: { currentStock: new Prisma.Decimal(4) } });
    const fenceCall = h.fence.mock.invocationCallOrder[0]!;
    for (const write of h.writes) for (const call of write.mock.invocationCallOrder) expect(call).toBeGreaterThan(fenceCall);
  });
});
