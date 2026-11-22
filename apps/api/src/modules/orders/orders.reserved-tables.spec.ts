import 'reflect-metadata';
import { DiningTableStatus, OrderTicketType } from '@prisma/client';
import { OrdersService } from './orders.service';

function setup(status: DiningTableStatus, currentTableId: string | null = null) {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    diningTable: { findUnique: jest.fn().mockResolvedValue({ id: 'table-1', isActive: true, status, orderTickets: [] }) },
    orderTicket: { findUnique: jest.fn().mockResolvedValue(currentTableId ? { tableId: currentTableId } : null) },
  };
  const service = new OrdersService({} as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never);
  const resolve = (orderId?: string) => (service as unknown as {
    resolveTableForOrder(client: unknown, tableId: string, type: OrderTicketType, currentOrderId?: string): Promise<unknown>;
  }).resolveTableForOrder(tx, 'table-1', OrderTicketType.DINE_IN, orderId);
  return { tx, resolve };
}

it('rejects creating a ticket at a reserved table under the existing table row lock', async () => {
  const { tx, resolve } = setup(DiningTableStatus.RESERVED);
  await expect(resolve()).rejects.toMatchObject({ status: 409 });
  expect(tx.$queryRawUnsafe).toHaveBeenCalledWith('SELECT id FROM dining_tables WHERE id = $1 FOR UPDATE', 'table-1');
  expect(tx.orderTicket.findUnique).not.toHaveBeenCalled();
});

it('cannot move a ticket from another table into a reserved table', async () => {
  const { resolve } = setup(DiningTableStatus.RESERVED, 'table-2');
  await expect(resolve('order-1')).rejects.toMatchObject({ status: 409 });
});

it('a missing previous ticket cannot authorize using a reservation', async () => {
  const { resolve } = setup(DiningTableStatus.RESERVED);
  await expect(resolve('missing-order')).rejects.toMatchObject({ status: 409 });
});

it('preserves updates to an already existing ticket on the same table', async () => {
  const { resolve } = setup(DiningTableStatus.RESERVED, 'table-1');
  await expect(resolve('order-1')).resolves.toMatchObject({ id: 'table-1', status: 'RESERVED' });
});

it('continues allowing a free table and blocks out-of-service tables', async () => {
  await expect(setup(DiningTableStatus.FREE).resolve()).resolves.toMatchObject({ id: 'table-1' });
  await expect(setup(DiningTableStatus.OUT_OF_SERVICE).resolve()).rejects.toMatchObject({ status: 400 });
});
