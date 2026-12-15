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


describe('public instructions across Cocina order types', () => {
  it.each(Object.values(OrderTicketType))('renders built-in choices and combined instructions for %s', type => {
    const project = publicKitchenOrder({ ...ticket, type,
      notes: 'Sin cebolla Sin salsas Bien asada Para llevar',
      items: [{ id: 'private-item', quantity: 1 as never, product: { name: 'Hamburguesa' },
        notes: 'Salsa tártara aparte y pan tostado, empacar por separado',
        modifiersSnapshot: [{ label: 'Sin verduras' }] }],
    }, opaque);
    expect(project.notes).toBe('sin cebolla · sin salsas · bien asada · para llevar');
    expect(project.items[0]).toMatchObject({
      notes: 'salsa tártara aparte · pan tostado · empacar por separado',
      modifiersSnapshot: [{ label: 'sin verduras' }],
    });
  });

  it('supports approved dine-here spellings and common operator punctuation', () => {
    expect(publicKitchenOrder({ ...ticket, notes: '¡Para comer en 2 × 1! Por favor sin cebolla ni tomate.' }, opaque).notes)
      .toBe('Para comer en 2x1 · sin cebolla ni tomate');
  });

  it.each([
    'para llevar a Calle 20',
    'para comer en 2x1 573001234567',
    'Sin cebolla a nombre de Ana',
    'bien asada test@example.invalid',
    'sin salsa y Cliente Privado',
  ])('withholds an entire ambiguous clause (%s) while preserving separately entered instructions', raw => {
    const project = publicKitchenOrder({ ...ticket, notes: raw + '; pan tostado',
      items: [{ id: 'item', quantity: 1 as never, notes: raw, product: { name: 'Hamburguesa' },
        modifiersSnapshot: [{ label: raw }] }],
    }, opaque);
    expect(project.notes).toBe('pan tostado · Consultar indicaciones en el POS');
    expect(project.items[0]).toMatchObject({ notes: 'Consultar indicaciones en el POS',
      modifiersSnapshot: [{ label: 'Consultar indicaciones en el POS' }] });
    expect(JSON.stringify(project)).not.toContain(raw);
  });
});

it.each([OrderTicketType.COUNTER, OrderTicketType.TAKEAWAY])('exposes only the approved name on public %s tickets', type => {
  for (const raw of ['Ana +57 300 123 4567', 'ana@example.invalid', 'https://example.invalid', 'Calle 20 # 15', 'Nombre\u0000', '   ']) {
    expect(publicKitchenOrder({ ...ticket, type }, opaque, raw)).not.toHaveProperty('counterCustomerLabel');
  }
  const result = publicKitchenOrder({ ...ticket, type }, opaque, '  Ana O’Connor-Pérez  ');
  expect(result.counterCustomerLabel).toBe('Ana O’Connor-Pérez');
  expect(JSON.stringify(result)).not.toMatch(/Private Contact|573001234567|Private address|customerName|customerPhone/);
  for (const other of [OrderTicketType.DINE_IN, OrderTicketType.DELIVERY]) {
    expect(publicKitchenOrder({ ...ticket, type: other }, opaque, 'Ana de Prueba'))
      .not.toHaveProperty('counterCustomerLabel');
  }
});


it('v3 supports all quick instructions and a separate safe note without exposing delivery contact information', () => {
  const display = publicKitchenOrder({ ...ticket, type: OrderTicketType.DELIVERY,
    notes: 'Sin cebolla Sin papitas Sin salsa Extra queso Primero bebidas Para llevar; cortar por la mitad',
  }, opaque, 'Ana Apellido', true);
  expect(display.counterCustomerLabel).toBe('Ana');
  expect(display.notes).toBe('sin cebolla · sin papitas · sin salsa · extra queso · primero bebidas · para llevar · cortar por la mitad');
  expect(JSON.stringify(display)).not.toMatch(/Apellido|573001234567|Private address|customerPhone/);
  expect(publicKitchenOrder({ ...ticket, type: OrderTicketType.DELIVERY }, opaque, 'Ana Apellido')).not.toHaveProperty('counterCustomerLabel');
  expect(publicKitchenOrder({ ...ticket, type: OrderTicketType.DELIVERY }, opaque, 'Ana 123456789', true)).not.toHaveProperty('counterCustomerLabel');
});
