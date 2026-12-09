import { OrderTicketType } from '@prisma/client';
import { publicKitchenOrder } from './kitchen-public-projection';
import { OrdersService } from './orders.service';

it('TV preserves kitchen instructions but never returns customer contacts or internal checkout references from free text', async () => {
  const ticket = { id: 'tv-1', type: 'TAKEAWAY', notes: 'Sin cebolla\nCheckout SOFIA:private-reference\nOrigen: FAC-987654\nReabierta: motivo de caja\nRestaurada desde FAC-654987: motivo financiero\nLlamar a Ana Pérez +57 300 123 4567 test@example.invalid',
    customerName: 'Ana Pérez', customerPhone: '573001234567',
    items: [{ notes: 'Salsa aparte, Cliente Privado', modifiersSnapshot: [{ label: 'Sin queso', token: 'internal-token' }] }] };
  const prisma = { setting: { findUnique: jest.fn().mockResolvedValue(null) }, orderTicket: {
    count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([ticket]),
  }, $transaction: (queries: Promise<unknown>[]) => Promise.all(queries) };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  const response = await service.listKitchenQueue({ view: 'tv', page: 1, limit: 100 });
  const serialized = JSON.stringify(response);
  for (const forbidden of ['300 123 4567', '573001234567', 'test@example.invalid', 'private-reference', 'internal-token', 'FAC-987654', 'motivo de caja', 'motivo financiero']) {
    expect(serialized).not.toContain(forbidden);
  }
  expect(response.items[0]).toMatchObject({ customerName: 'Ana Pérez' });
  expect(serialized).toContain('Sin cebolla');
  expect(serialized).toContain('Salsa aparte');
  expect(serialized).toContain('Sin queso');
  expect(ticket.notes).toContain('private-reference');
});

it('applies an explicitly configured launch scope without updating any historical ticket', async () => {
  const startedAt = '2026-11-04T19:00:00.000Z';
  const prisma = { setting: { findUnique: jest.fn().mockResolvedValue({ value: { startedAt, initialPendingOrderIds: ['existing-open'] } }) },
    orderTicket: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: (queries: Promise<unknown>[]) => Promise.all(queries) };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  await service.listKitchenQueue({ view: 'tv', page: 1, limit: 100 });
  expect(prisma.orderTicket.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
    AND: [{ OR: [{ status: { not: 'PAID' } }, { openedAt: { gte: new Date(startedAt) } }, { id: { in: ['existing-open'] } }] }],
  }) }));
});

it('scopes the public preparation read to active cash and keeps the protected TV projection available', async () => {
  const ticket = {
    id: 'ticket-A', type: 'DINE_IN', openedAt: new Date(), notes: 'Sin cebolla, dato personal',
    kitchenServedSnapshot: { version: 1, items: [] },
    table: { label: '08' }, assignedWaiter: { id: 'waiter-A', fullName: 'Mesera Prueba' },
    items: [{ id: 'line', productId: 'burger', quantity: 1, notes: null, modifiersSnapshot: null,
      product: { name: 'Burger' } }],
  };
  const startedAt = new Date('2026-11-04T19:00:00.000Z');
  const prisma = {
    setting: { findUnique: jest.fn().mockResolvedValue({
      value: { startedAt: startedAt.toISOString(), initialPendingOrderIds: ['grandfathered'] },
    }) },
    product: { findMany: jest.fn().mockResolvedValue([]) },
    orderTicket: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([ticket]) },
    $transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
  };
  const service = new OrdersService(prisma as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  const publicItems = await service.listPublicKitchenQueue('cash-A', scope => scope.padEnd(32, '0'));
  const publicRead = prisma.orderTicket.findMany.mock.calls[0]?.[0];
  expect(publicRead.where).toMatchObject({
    cashSessionId: 'cash-A', cashSession: { status: 'OPEN' }, servedAt: null,
    status: { in: ['OPEN', 'IN_PREPARATION', 'PAYMENT_PENDING', 'PAID'] },
    AND: [{ OR: [{ status: { not: 'PAID' } }, { openedAt: { gte: startedAt } }, { id: { in: ['grandfathered'] } }] }],
  });
  expect(prisma.orderTicket.count.mock.calls).toEqual([[{ where: publicRead.where }]]);
  expect(publicRead.select).not.toHaveProperty('customerName');
  expect(publicRead.select.assignedWaiter).toEqual({ select: { fullName: true } });
  expect(publicItems[0]).toMatchObject({
    table: { label: '08' }, waiterLabel: 'Mesera Prueba',
    notes: 'sin cebolla · Consultar indicaciones en el POS',
  });
  expect(JSON.stringify(publicItems)).not.toMatch(/ticket-A|waiter-A|dato personal/);

  const operator = await service.listKitchenQueue({ view: 'tv', page: 1, limit: 100 });
  expect(operator.items[0]).toMatchObject({ table: { label: '08' }, assignedWaiter: { fullName: 'Mesera Prueba' } });
  const operatorRead = prisma.orderTicket.findMany.mock.calls[1]?.[0];
  expect(operatorRead.where).not.toHaveProperty('cashSessionId');
  expect(operatorRead.where).not.toHaveProperty('cashSession');
});

it('publishes exactly the restaurant instruction without disclosing adjacent private data', () => {
  const ticket = { id: 'private-id', type: OrderTicketType.TAKEAWAY,
    openedAt: new Date('2026-12-09T22:17:00Z'), table: null, assignedWaiter: null, items: [] };
  const display = (notes: string) => publicKitchenOrder({ ...ticket, notes }, () => 'a'.repeat(32));
  expect(display('Para comer en 2X1')).toMatchObject({
    type: OrderTicketType.TAKEAWAY, notes: 'Para comer en 2x1',
  });
  expect(display('Para comer en 2x1; Contacto de prueba 573001234567').notes)
    .toBe('Para comer en 2x1 · Consultar indicaciones en el POS');
  expect(display('Para comer en 2x1 573001234567').notes)
    .toBe('Consultar indicaciones en el POS');
});
