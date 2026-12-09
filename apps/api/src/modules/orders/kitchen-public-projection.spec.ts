import { OrderTicketType } from '@prisma/client';
import { publicKitchenOrder } from './kitchen-public-projection';

const ticket = {
  id: 'internal-ticket', type: OrderTicketType.DINE_IN, openedAt: new Date('2026-12-09T18:00:00Z'),
  table: { label: 'Terraza #2' },
  assignedWaiter: { id: 'internal-staff', fullName: 'María de Prueba', accessName: 'private-login' },
  customerName: 'Private Contact', customerPhone: '573001234567', customerAddress: 'Private address',
  notes: 'sin cebolla; Private Contact 573001234567', items: [],
};
const opaque = () => 'a'.repeat(32);

it('publishes the assigned display labels without exposing the rest of the POS record', () => {
  const display = publicKitchenOrder(ticket, opaque);
  expect(display).toMatchObject({ table: { label: 'Terraza #2' }, waiterLabel: 'María de Prueba' });
  const output = JSON.stringify(display);
  expect(output).not.toMatch(/internal-ticket|internal-staff|private-login|Private Contact|573001234567|Private address|customerName|customerPhone/);
  expect(output).toContain('sin cebolla');
});

it('rejects mislabeled contacts and identifier-like names rather than replacing them with hashes', () => {
  const display = publicKitchenOrder({ ...ticket, table: { label: '+57 300 123 4567' },
    assignedWaiter: { fullName: 'operator@example.invalid' } }, opaque);
  expect(display.table).toEqual({ label: 'Mesa' });
  expect(display.waiterLabel).toBeNull();
  const counter = publicKitchenOrder({ ...ticket, type: OrderTicketType.COUNTER }, opaque);
  expect(counter.counterLabel).toBe('Mostrador');
  expect(counter.waiterLabel).toBeNull();
});
