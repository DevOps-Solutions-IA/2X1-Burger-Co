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
