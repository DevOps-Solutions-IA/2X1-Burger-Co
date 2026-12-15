import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import type { INestApplication } from '@nestjs/common';
import { OrderTicketStatus, OrderTicketType } from '@prisma/client';
import request from 'supertest';
import type { AuthUser } from '../../common/types/auth-user.type';
import { PrismaService } from '../../prisma/prisma.service';
import { closeTestApp, createTestApp } from '../../tests/helpers/test-app';
import { resetDatabase, seedTestData } from '../../tests/helpers/test-data';
import { AuditService } from '../audit/audit.service';
import { CashRegisterService } from '../cash-register/cash-register.service';
import { OrdersService } from './orders.service';

describe('OrdersService Phase 8 kitchen authority persistence', () => {
  let app: INestApplication;
  let audit: AuditService;
  let orders: OrdersService;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!process.env.DATABASE_URL?.includes('_test')) {
      throw new Error('Kitchen authority integration tests require an isolated _test database.');
    }
    const testApp = await createTestApp();
    app = testApp.app;
    prisma = testApp.prisma;
    audit = app.get(AuditService);
    orders = app.get(OrdersService);
  });

  afterAll(async () => closeTestApp(app));
  beforeEach(async () => resetDatabase(prisma));

  function actor(
    user: { id: string; email: string; fullName: string },
    roles: string[],
    permissions: string[] = [],
  ): AuthUser {
    return {
      sub: user.id,
      email: user.email,
      fullName: user.fullName,
      sessionVersion: 0,
      roles,
      permissions,
    };
  }

  async function fixture(status: OrderTicketStatus) {
    const seed = await seedTestData(prisma);
    const cashSession = await prisma.cashSession.create({
      data: { openedById: seed.adminUser.id, openingAmount: 0 },
    });
    const order = await prisma.orderTicket.create({
      data: {
        number: `P8-KITCHEN-${status}-${Date.now()}-${Math.random()}`,
        type: OrderTicketType.DINE_IN,
        status,
        tableId: seed.tableOne.id,
        cashSessionId: cashSession.id,
        createdById: seed.adminUser.id,
        assignedWaiterId: seed.waiterUser.id,
        subtotal: 25_000,
        kitchenServedSnapshot: { version: 1, items: [] },
        items: {
          create: {
            productId: seed.burger.id,
            quantity: 1,
            unitPrice: 25_000,
            totalPrice: 25_000,
          },
        },
      },
    });
    return {
      seed,
      order,
      admin: actor(seed.adminUser, ['admin'], ['orders.update']),
      adminWithoutPermission: actor(seed.adminUser, ['admin']),
      waiter: actor(seed.waiterUser, ['waiter']),
    };
  }

  it('sends Meseros Mostrador name, line and combined notes to the public display contract', async () => {
    const seed = await seedTestData(prisma);
    const cash = await prisma.cashSession.create({
      data: { openedById: seed.adminUser.id, openingAmount: 0 },
    });
    const token = await app.get(JwtService).signAsync({
      sub: seed.waiterUser.id, sessionVersion: seed.waiterUser.sessionVersion, type: 'access',
    });
    const http = request(app.getHttpServer());
    await http.post('/orders/waiter-sync').set('Authorization', 'Bearer ' + token).send({
      type: 'TAKEAWAY', expectedCashSessionId: cash.id, clientMutationId: randomUUID(),
      customerName: 'Ana de Prueba', customerPhone: '573001234567', notes: 'Sin cebolla Sin salsas Bien asada Para llevar', status: 'OPEN',
      items: [{ productId: seed.burger.id, quantity: 2 }],
    }).expect(201);
    const { body } = await http.get('/kitchen-display/snapshot')
      .set('X-Kitchen-Display-Contract', 'counter-name-v2').expect(200);
    expect(body.orders).toHaveLength(1);
    expect(body.orders[0]).toMatchObject({
      type: 'TAKEAWAY', counterCustomerLabel: 'Ana de Prueba',
      notes: 'sin cebolla · sin salsas · bien asada · para llevar',
      items: [{ product: { name: seed.burger.name } }],
    });
    expect(Number(body.orders[0].items[0].quantity)).toBe(2);
  });

  it('shows a Mostrador customer by name on the anonymous TV without showing delivery contacts', async () => {
    const { order } = await fixture(OrderTicketStatus.OPEN);
    const http = request(app.getHttpServer());
    for (const type of [OrderTicketType.COUNTER, OrderTicketType.TAKEAWAY, OrderTicketType.DELIVERY]) {
      await prisma.orderTicket.update({ where: { id: order.id }, data: {
        type, tableId: null, customerName: 'Ana de Prueba', customerPhone: '573001234567',
      } });
      const legacy = await http.get('/kitchen-display/snapshot').expect(200);
      expect(legacy.body.orders[0]).not.toHaveProperty('counterCustomerLabel');
      const { body } = await http.get('/kitchen-display/snapshot')
        .set('X-Kitchen-Display-Contract', 'counter-name-v2').expect(200);
      expect(body.orders).toHaveLength(1);
      const [card] = body.orders;
      expect(card).toMatchObject({ type });
      expect(card).not.toHaveProperty('customerName');
      expect(card).not.toHaveProperty('customerPhone');
      expect(JSON.stringify(card)).not.toContain('573001234567');
      if (type === OrderTicketType.DELIVERY) expect(card).not.toHaveProperty('counterCustomerLabel');
      else expect(card.counterCustomerLabel).toBe('Ana de Prueba');
    }
  });

  it('keeps simultaneous table, Meseros Mostrador and delivery preparation visible anonymously and updates them without leaking contacts', async () => {
    const { seed, order, admin } = await fixture(OrderTicketStatus.OPEN);
    const http = request(app.getHttpServer());
    const token = await app.get(JwtService).signAsync({
      sub: seed.waiterUser.id, sessionVersion: seed.waiterUser.sessionVersion, type: 'access',
    });
    const combined = 'Sin cebolla Sin salsas Bien asada Para llevar';
    const expected = 'sin cebolla · sin salsas · bien asada · para llevar';
    await prisma.orderTicket.update({ where: { id: order.id }, data: { notes: combined } });
    await http.post('/orders/waiter-sync').set('Authorization', 'Bearer ' + token).send({
      type: 'TAKEAWAY', expectedCashSessionId: order.cashSessionId, clientMutationId: randomUUID(),
      customerName: 'Ana de Prueba', customerPhone: '573001234567', notes: combined, status: 'OPEN',
      items: [{ productId: seed.burger.id, quantity: 2 }],
    }).expect(201);
    await prisma.orderTicket.create({ data: {
      number: 'PRIVATE-DELIVERY-' + randomUUID(), type: OrderTicketType.DELIVERY,
      status: OrderTicketStatus.OPEN, cashSessionId: order.cashSessionId,
      createdById: seed.adminUser.id, subtotal: 25000, customerName: 'Cliente Privado',
      customerPhone: '573009876543', deliveryReference: 'Calle Privada', notes: combined,
      kitchenServedSnapshot: { version: 1, items: [] },
      items: { create: { productId: seed.burger.id, quantity: 1, unitPrice: 25000, totalPrice: 25000,
        notes: 'Salsa aparte', modifiersSnapshot: [{ label: 'Sin verduras' }] } },
    } });
    const read = async () => (await http.get('/kitchen-display/snapshot')
      .set('X-Kitchen-Display-Contract', 'counter-name-v2').expect(200)).body;
    const staff = await orders.listKitchenQueue({ view: 'tv', station: 'preparation', snapshot: 'complete', page: 1, limit: 100 }, order.cashSessionId);
    expect(staff.items).toHaveLength(3);
    expect(staff.items.find(item => item.type === OrderTicketType.TAKEAWAY)?.customerName).toBe('Ana de Prueba');
    const initial = await read();
    expect(initial.orders).toHaveLength(3);
    expect(initial.orders.map((item: { type: string }) => item.type).sort()).toEqual(['DELIVERY', 'DINE_IN', 'TAKEAWAY']);
    for (const card of initial.orders) expect(card.notes).toBe(expected);
    expect(initial.orders.find((item: { type: string }) => item.type === 'TAKEAWAY')).toMatchObject({ counterCustomerLabel: 'Ana de Prueba' });
    const delivery = initial.orders.find((item: { type: string }) => item.type === 'DELIVERY');
    expect(delivery).not.toHaveProperty('counterCustomerLabel');
    const v3 = (await http.get('/kitchen-display/snapshot').set('X-Kitchen-Display-Contract', 'unified-kitchen-v3').expect(200)).body;
    expect(v3.orders.find((item: { type: string }) => item.type === 'DELIVERY')).toMatchObject({counterCustomerLabel:'Cliente'});
    expect(JSON.stringify(v3)).not.toMatch(/Cliente Privado|573009876543|Calle Privada|customerPhone|customerName|25000/);
    expect(v3.orders.map((item: { id: string }) => item.id)).toEqual(initial.orders.map((item: { id: string }) => item.id));
    expect(delivery.items[0]).toMatchObject({ notes: 'salsa aparte', modifiersSnapshot: [{ label: 'sin verduras' }] });
    expect(JSON.stringify(initial)).not.toMatch(/customerName|customerPhone|customerAddress|Cliente Privado|573009876543|Calle Privada|PRIVATE-DELIVERY|25000/);
    await prisma.orderTicket.update({ where: { id: order.id }, data: { notes: 'Sin salsas; Pan tostado' } });
    const updated = await read();
    expect(updated.orders.find((item: { type: string }) => item.type === 'DINE_IN').notes).toBe('sin salsas · pan tostado');
    expect(updated.orders.find((item: { type: string }) => item.type === 'TAKEAWAY').counterCustomerLabel).toBe('Ana de Prueba');
    expect(admin.roles).toContain('admin');
  });

  it('reads the active preparation queue anonymously across cash changes and keeps privacy, history and writes isolated', async () => {
    const { seed, order } = await fixture(OrderTicketStatus.PAID);
    const cash = app.get(CashRegisterService);
    const http = request(app.getHttpServer());
    const read = async () => (await http.get('/kitchen-display/snapshot').expect(200)).body;
    const legacyKey = 'operations.kitchen-device.v1';
    const legacy = await prisma.setting.create({ data: {
      key: legacyKey, value: { deviceHash: 'a'.repeat(64) }, category: 'kitchen', isPublic: false,
    } });
    const before = await read();
    expect(before).toMatchObject({ cashState: 'OPEN', sessionKey: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(before.orders).toHaveLength(1);
    expect(before.orders[0]).toMatchObject({
      table: { label: seed.tableOne.label }, waiterLabel: seed.waiterUser.fullName,
    });
    expect(before.orders[0].id).not.toBe(order.id);
    expect(before.sessionKey).not.toBe(order.cashSessionId);
    expect(await read()).toEqual(before);
    for (const url of ['/orders/kitchen/queue?view=tv', '/orders', `/orders/${order.id}`, '/settings']) {
      await http.get(url).expect(401);
    }
    await http.post(`/orders/${order.id}/kitchen-transition`).send({ action: 'MARK_SERVED' }).expect(401);

    await cash.close({ actualAmount: 0 }, seed.adminUser.id);
    expect(await read()).toMatchObject({ cashState: 'CLOSED', sessionKey: null, orders: [] });

    const next = await cash.open({ openingAmount: 0 }, seed.adminUser.id);
    const insert = (number: string, openedAt: Date, quantity: number) => prisma.orderTicket.create({ data: {
      number, openedAt, type: OrderTicketType.TAKEAWAY, cashSessionId: next.id,
      createdById: seed.adminUser.id, assignedWaiterId: seed.waiterUser.id,
      customerName: 'Cliente Cocina QA', customerPhone: '573008765432', deliveryReference: 'Carrera Privada',
      subtotal: 25000, kitchenServedSnapshot: { version: 1, items: [] }, notes: 'Sin cebolla Sin salsas Bien asada Para llevar; calle 12 # 9-10, Cliente Cocina QA; cobrar $25000',
      items: { create: {
        productId: seed.burger.id, quantity, unitPrice: 25000, totalPrice: 25000,
        notes: 'Salsa aparte\nTelegram privado @nombre_ajeno\nAna María Pérez',
        modifiersSnapshot: [
          { kind: 'ADD', label: 'queso', quantity: 2, token: 'private-token' },
          { label: 'sin leche', price: 25000, extra: 'hidden-text' },
          { label: 'Entregar a María López en Calle Privada' },
        ],
      } },
    } });
    const later = await insert('DEVICE-LATER', new Date(next.openedAt.getTime() + 2000), 1);
    const earlier = await insert('DEVICE-EARLIER', new Date(next.openedAt.getTime() + 1000), 2);
    const tied = await insert('DEVICE-TIED', earlier.openedAt, 3);
    const auditBefore = await prisma.auditLog.count();
    const current = await read();
    expect(current.cashState).toBe('OPEN');
    expect(current.sessionKey).not.toBe(before.sessionKey);
    expect(Object.keys(current).sort()).toEqual(['cashState', 'orders', 'sessionKey', 'timing']);
    expect(Object.keys(current.timing).sort()).toEqual(['attention', 'delayed']);
    expect(current.orders.map((ticket: { openedAt: string }) => ticket.openedAt)).toEqual(
      [earlier.openedAt, tied.openedAt, later.openedAt].map(time => time.toISOString()),
    );
    const earlierQuantities = earlier.id < tied.id ? [2, 3] : [3, 2];
    expect(current.orders.map((ticket: { items: { quantity: string }[] }) => Number(ticket.items[0]?.quantity)))
      .toEqual([...earlierQuantities, 1]);
    const first = current.orders[0];
    expect(first).toMatchObject({
      waiterLabel: before.orders[0].waiterLabel,
      notes: 'sin cebolla · sin salsas · bien asada · para llevar · Consultar indicaciones en el POS',
      counterLabel: null,
      items: [{
        notes: 'salsa aparte · Consultar indicaciones en el POS',
        modifiersSnapshot: [{ label: 'agregar 2 x queso' }, { label: 'sin leche' }, { label: 'Consultar indicaciones en el POS' }],
        product: { name: seed.burger.name },
      }],
    });
    expect(Object.keys(first).sort()).toEqual([
      'counterLabel', 'id', 'items', 'kitchenPendingSince', 'kitchenRoundId', 'notes', 'openedAt', 'table', 'type', 'waiterLabel',
    ]);
    expect(Object.keys(first.items[0]).sort()).toEqual(['id', 'modifiersSnapshot', 'notes', 'product', 'quantity']);
    expect(Object.keys(first.items[0].product)).toEqual(['name']);
    expect(first.kitchenRoundId).toMatch(/^[a-f0-9]{32}$/);
    expect(first.items[0].id).toMatch(/^[a-f0-9]{32}$/);
    const serialized = JSON.stringify(current);
    for (const value of [earlier.id, later.id, tied.id, next.id, order.id, seed.waiterUser.id, seed.burger.id]) {
      expect(serialized).not.toContain(value);
    }
    expect(serialized).not.toMatch(/573008765432|Cliente Cocina QA|Carrera Privada|calle 12|25000|nombre_ajeno|María|private-token|hidden-text|DEVICE-/);
    expect(await read()).toEqual(current);
    expect(await prisma.auditLog.count()).toBe(auditBefore);
    expect(await prisma.setting.findUnique({ where: { key: legacyKey } })).toEqual(legacy);
    expect((await orders.listKitchenQueue({ view: 'tv', snapshot: 'complete', page: 1, limit: 100 }))
      .items.map(item => item.id)).toContain(order.id);
  });

  it.each([
    [OrderTicketStatus.OPEN, OrderTicketStatus.SERVED],
    [OrderTicketStatus.IN_PREPARATION, OrderTicketStatus.OPEN],
  ])('persists zero rows for generic %s -> %s bypass attempts', async (current, requested) => {
    const context = await fixture(current);

    await expect(orders.update(
      context.order.id,
      { status: requested, expectedRevision: context.order.revision },
      context.admin,
    )).rejects.toMatchObject({
      response: { code: 'KITCHEN_TRANSITION_REQUIRES_GOVERNED_ENDPOINT' },
    });

    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: context.order.id } }))
      .toMatchObject({ status: current, revision: context.order.revision });
  });

  it('allows one concurrent kitchen transition winner for the same expected revision', async () => {
    const context = await fixture(OrderTicketStatus.OPEN);

    const results = await Promise.allSettled([
      orders.transitionKitchen(
        context.order.id,
        { action: 'START_PREPARATION', expectedRevision: context.order.revision },
        context.admin,
      ),
      orders.transitionKitchen(
        context.order.id,
        { action: 'START_PREPARATION', expectedRevision: context.order.revision },
        context.admin,
      ),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: context.order.id } }))
      .toMatchObject({ status: OrderTicketStatus.IN_PREPARATION, revision: 1 });
    expect(await prisma.auditLog.count({
      where: {
        action: 'KITCHEN_TRANSITION',
        entityId: context.order.id,
      },
    })).toBe(1);
  });

  it('rolls back status and revision when transactional audit creation fails', async () => {
    const context = await fixture(OrderTicketStatus.OPEN);
    const auditCountBefore = await prisma.auditLog.count();
    const auditFailure = jest.spyOn(audit, 'log').mockRejectedValueOnce(
      new Error('injected audit persistence failure'),
    );

    await expect(orders.transitionKitchen(
      context.order.id,
      { action: 'START_PREPARATION', expectedRevision: context.order.revision },
      context.admin,
    )).rejects.toThrow('injected audit persistence failure');

    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: context.order.id } }))
      .toMatchObject({ status: OrderTicketStatus.OPEN, revision: 0 });
    expect(await prisma.auditLog.count()).toBe(auditCountBefore);
    auditFailure.mockRestore();
  });

  it('rejects waiter kitchen transitions through both generic update and waiter sync', async () => {
    const context = await fixture(OrderTicketStatus.OPEN);

    await expect(orders.transitionKitchen(
      context.order.id,
      { action: 'START_PREPARATION', expectedRevision: context.order.revision },
      context.waiter,
    )).rejects.toMatchObject({ response: { code: 'KITCHEN_TRANSITION_FORBIDDEN' } });

    await expect(orders.update(
      context.order.id,
      { status: 'IN_PREPARATION', expectedRevision: context.order.revision },
      context.waiter,
    )).rejects.toMatchObject({
      response: { code: 'KITCHEN_TRANSITION_REQUIRES_GOVERNED_ENDPOINT' },
    });

    await expect(orders.syncWaiterOrder({
      orderId: context.order.id,
      tableId: context.seed.tableOne.id,
      status: 'IN_PREPARATION',
      expectedRevision: context.order.revision,
      clientMutationId: `p8-kitchen-bypass-${context.order.id}`,
      items: [{ productId: context.seed.burger.id, quantity: 1 }],
    }, context.waiter)).rejects.toMatchObject({
      response: { code: 'KITCHEN_TRANSITION_REQUIRES_GOVERNED_ENDPOINT' },
    });

    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: context.order.id } }))
      .toMatchObject({ status: OrderTicketStatus.OPEN, revision: 0 });
    expect(await prisma.waiterOrderSyncReceipt.count({
      where: { clientMutationId: `p8-kitchen-bypass-${context.order.id}` },
    })).toBe(0);
  });

  it('rejects a privileged role without orders.update before reading the order', async () => {
    const context = await fixture(OrderTicketStatus.OPEN);
    const findUnique = jest.spyOn(prisma.orderTicket, 'findUnique');

    await expect(orders.transitionKitchen(
      context.order.id,
      { action: 'START_PREPARATION', expectedRevision: context.order.revision },
      context.adminWithoutPermission,
    )).rejects.toMatchObject({ response: { code: 'KITCHEN_TRANSITION_FORBIDDEN' } });

    expect(findUnique).not.toHaveBeenCalled();
    findUnique.mockRestore();
  });

  it.each([
    OrderTicketStatus.PAYMENT_PENDING,
    OrderTicketStatus.CANCELLED,
  ])('preserves generic transition to non-kitchen status %s', async (requested) => {
    const context = await fixture(OrderTicketStatus.OPEN);

    await expect(orders.update(
      context.order.id,
      { status: requested, expectedRevision: context.order.revision },
      context.admin,
    )).resolves.toMatchObject({ status: requested, revision: 1 });

    expect(await prisma.orderTicket.findUniqueOrThrow({ where: { id: context.order.id } }))
      .toMatchObject({ status: requested, revision: 1 });
  });
});
