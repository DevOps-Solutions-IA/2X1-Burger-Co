import { OrderTicketStatus, Prisma } from '@prisma/client';
import { OrdersService } from './orders.service';
import { captureKitchenServedSnapshot } from './kitchen-preparation-progress';

const line = { id: 'line', productId: 'burger', quantity: new Prisma.Decimal(3),
  notes: 'Sin cebolla', modifiersSnapshot: [], product: { name: 'Burger', code: 'BG' } };
function ticket(id: string, kitchenServedSnapshot: Prisma.JsonValue | null) {
  return { id, number: `CMD-${id}`, revision: 4, status: 'OPEN', type: 'DINE_IN',
    servedAt: null, openedAt: new Date('2026-11-08T12:00:00Z'),
    updatedAt: new Date('2026-11-08T12:01:00Z'), kitchenPendingSince: null,
    kitchenServedSnapshot, customerName: 'Cliente Privado',
    notes: 'Sin salsa\nCheckout private-reference', table: { label: 'Mesa 1' },
    assignedWaiter: null, items: [{ ...line }] };
}
function harness(rows: ReturnType<typeof ticket>[]) {
  const write = jest.fn();
  const prisma = {
    product: { findMany: jest.fn().mockResolvedValue([]) },
    setting: { findUnique: jest.fn().mockResolvedValue(null), upsert: write },
    orderTicket: { count: jest.fn().mockResolvedValue(rows.length),
      findMany: jest.fn().mockResolvedValue(rows), update: write, updateMany: write },
    orderTicketItem: { createMany: write, deleteMany: write },
    $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  const audit = { log: jest.fn() };
  const service = new OrdersService(prisma as never, audit as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  return { service, prisma, write, audit };
}
const query = { view: 'tv' as const, station: 'preparation' as const,
  snapshot: 'complete' as const, page: 1, limit: 100 };

describe('KDS per-ticket unknown baseline isolation (no database)', () => {
  it.each(['COUNTER','TAKEAWAY','DELIVERY'])('projects only the sanitized customer name for %s, not contacts or financial data',async type=>{
    const row={...ticket('customer',null),type,customerName:'Ana cliente@example.test 3001234567',
      customerPhone:'3001234567',deliveryAddress:'Direccion privada',subtotal:90000};
    const result=await harness([row]).service.listKitchenQueue({view:'tv',snapshot:'complete',page:1,limit:100});
    expect(result.items[0]!.customerName).toContain('Ana');
    const json=JSON.stringify(result);
    expect(json).not.toContain('cliente@example.test');expect(json).not.toContain('3001234567');
    expect(json).not.toContain('Direccion privada');expect(json).not.toContain('90000');
  });
  it('retains blocked legacy/corrupt tickets beside verified incremental preparation without writes', async () => {
    const rows = [ticket('legacy', null), ticket('corrupt', { privateMarker: 'private-baseline' }),
      ticket('valid', captureKitchenServedSnapshot([{ ...line, quantity: 2 }]))];
    const before = JSON.stringify(rows);
    const h = harness(rows);
    const result = await h.service.listKitchenQueue(query);
    expect(result).toMatchObject({ total: 3, page: 1, snapshotComplete: true });
    expect(result.items.map(item => item.id)).toEqual(['corrupt', 'legacy', 'valid']);
    for (const id of ['legacy', 'corrupt']) {
      expect(result.items.find(item => item.id === id)).toMatchObject({ id, revision: 4,
        number: `CMD-${id}`, table: { label: 'Mesa 1' },
        preparationBlocked: 'KITCHEN_BASELINE_INVALID', items: [] });
    }
    const valid = result.items.find(item => item.id === 'valid')!;
    expect(valid).not.toHaveProperty('preparationBlocked');
    expect(valid.items).toHaveLength(1);
    expect(String(valid.items[0]!.quantity)).toBe('1');
    const json = JSON.stringify(result);
    for (const privateValue of ['private-baseline', 'Cliente Privado', 'private-reference', 'kitchenServedSnapshot']) {
      expect(json).not.toContain(privateValue);
    }
    expect(JSON.stringify(rows)).toBe(before);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('never reports an all-blocked snapshot as an empty queue', async () => {
    const result = await harness([ticket('legacy', null)]).service.listKitchenQueue(query);
    expect(result).toMatchObject({ total: 1, snapshotComplete: true,
      items: [{ id: 'legacy', preparationBlocked: 'KITCHEN_BASELINE_INVALID', items: [] }] });
  });

  it('still omits verified tickets with no remaining preparation, not blocked tickets', async () => {
    const result = await harness([ticket('served', captureKitchenServedSnapshot([line])),
      ticket('legacy', null)]).service.listKitchenQueue(query);
    expect(result.total).toBe(1);
    expect(result.items.map(item => item.id)).toEqual(['legacy']);
  });

  it('does not widen the default TV contract or suppress its commercial quantities', async () => {
    const result = await harness([ticket('legacy', null)]).service.listKitchenQueue({
      view: 'tv', snapshot: 'complete', page: 1, limit: 100,
    });
    expect(result.items[0]).not.toHaveProperty('preparationBlocked');
    expect(String(result.items[0]!.items[0]!.quantity)).toBe('3');
  });

  it('isolates protected served quantities with their exact reason beside a valid ticket', async () => {
    const rows = [ticket('protected', captureKitchenServedSnapshot([{ ...line, quantity: 4 }])),
      ticket('valid', captureKitchenServedSnapshot([{ ...line, quantity: 2 }]))];
    const before = JSON.stringify(rows);
    const h = harness(rows);
    const result = await h.service.listKitchenQueue(query);
    expect(result).toMatchObject({ total: 2, snapshotComplete: true });
    expect(result.items.map(item => item.id)).toEqual(['protected', 'valid']);
    expect(result.items[0]).toMatchObject({ id: 'protected',
      preparationBlocked: 'KITCHEN_SERVED_QUANTITY_PROTECTED', items: [] });
    expect(result.items[1]).not.toHaveProperty('preparationBlocked');
    expect(result.items[1]!.items).toHaveLength(1);
    expect(String(result.items[1]!.items[0]!.quantity)).toBe('1');
    expect(JSON.stringify(rows)).toBe(before);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('still rejects incremental mutation with unknown evidence as 409 before any write', async () => {
    const current = { ...ticket('legacy', null), status: OrderTicketStatus.OPEN };
    const h = harness([current]);
    await expect(h.service['kitchenProgressAfterEdit'](
      {} as Prisma.TransactionClient, current, [line], current.revision, 'fixture-actor',
    )).rejects.toMatchObject({ status: 409, response: { code: 'KITCHEN_SERVED_BASELINE_REQUIRED' } });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('preserves snapshot overflow and database failures as transport failures', async () => {
    const h = harness([ticket('legacy', null)]);
    h.prisma.orderTicket.count.mockResolvedValue(10001);
    await expect(h.service.listKitchenQueue(query)).rejects.toMatchObject({
      response: { code: 'KITCHEN_COMPLETE_SNAPSHOT_UNAVAILABLE' },
    });
    h.prisma.orderTicket.count.mockRejectedValue(new Error('database unavailable'));
    await expect(h.service.listKitchenQueue(query)).rejects.toThrow('database unavailable');
  });
});
