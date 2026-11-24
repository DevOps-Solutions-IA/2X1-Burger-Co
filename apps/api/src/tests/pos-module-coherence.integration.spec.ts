import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { useGlobalAdjustmentTestDatabase } from './helpers/global-adjustment.fixture';
import { closeTestApp, createTestApp } from './helpers/test-app';
import { resetDatabase, seedTestData } from './helpers/test-data';

describe('Module coherence against explicitly isolated PostgreSQL', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let seed: Awaited<ReturnType<typeof seedTestData>>;
  let token: string;

  beforeAll(async () => {
    const name = useGlobalAdjustmentTestDatabase();
    const context = await createTestApp();
    app = context.app;
    prisma = context.prisma;
    const [identity] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (identity?.name !== name) throw new Error('Disposable module database identity mismatch.');
    await resetDatabase(prisma);
    seed = await seedTestData(prisma);
    await prisma.cashSession.create({ data: { openedById: seed.adminUser.id, openingAmount: 100000 } });
    const login = await request(app.getHttpServer()).post('/auth/login')
      .send({ email: seed.adminUser.email, password: seed.adminPassword });
    expect(login.status).toBe(201);
    token = login.body.accessToken as string;
  });
  afterAll(async () => closeTestApp(app));

  it('stores canonical COP 80000 from the formatted input and its linked cash movement without scaling', async () => {
    const created = await request(app.getHttpServer()).post('/expenses')
      .set('Authorization', `Bearer ${token}`)
      .send({ concept: 'Operacion de prueba', classification: 'Nómina', amount: 80000,
        paymentMethodId: seed.paymentCash.id });
    expect(created.status).toBe(201);
    expect(Number(created.body.amount)).toBe(80000);
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(Number(stored.amount)).toBe(80000);
    const movement = await prisma.cashMovement.findFirstOrThrow({ where: { referenceType: 'expense', referenceId: stored.id } });
    expect(Number(movement.amount)).toBe(80000);
    const listing = await request(app.getHttpServer()).get('/expenses').set('Authorization', `Bearer ${token}`);
    expect(listing.status).toBe(200);
    const row = listing.body.find((item: { id: string }) => item.id === stored.id);
    expect(row.createdBy.fullName).toBe(seed.adminUser.fullName);
    expect(row.createdBy.passwordHash).toBeUndefined();
    expect(row.createdBy.accessCodeHash).toBeUndefined();
  });

  it('rejects ambiguous locale-formatted payloads rather than silently interpreting them as decimal pesos', async () => {
    const before = await prisma.expense.count();
    const response = await request(app.getHttpServer()).post('/expenses')
      .set('Authorization', `Bearer ${token}`)
      .send({ concept: 'Operacion de prueba', classification: 'Nómina', amount: '80.000',
        paymentMethodId: seed.paymentCash.id });
    expect(response.status).toBe(400);
    expect(await prisma.expense.count()).toBe(before);
  });

  it('retains retired expense history while rejecting the category for new expenses', async () => {
    const legacy = await prisma.expense.create({ data: { concept: 'Gas', classification: 'Gas',
      amount: 15000, createdById: seed.adminUser.id, paymentMethodId: seed.paymentCash.id } });
    const denied = await request(app.getHttpServer()).post('/expenses')
      .set('Authorization', `Bearer ${token}`)
      .send({ concept: 'Gas', classification: 'Gas', amount: 15000, paymentMethodId: seed.paymentCash.id });
    expect(denied.status).toBe(400);
    const edited = await request(app.getHttpServer()).patch(`/expenses/${legacy.id}`)
      .set('Authorization', `Bearer ${token}`).send({ description: 'Conservar soporte historico' });
    expect(edited.status).toBe(200);
    expect(edited.body.classification).toBe('Gas');
    expect(Number(edited.body.amount)).toBe(15000);
  });

  it('projects only active rider IDs and names to authorized assignment operators', async () => {
    const response = await request(app.getHttpServer()).get('/orders/delivery-riders')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body).toContainEqual({ id: seed.deliveryUser.id, fullName: seed.deliveryUser.fullName });
    for (const row of response.body) expect(Object.keys(row).sort()).toEqual(['fullName', 'id']);
  });

  it('archives a recipe idempotently, retaining ingredients, product identity and audited history', async () => {
    const recipe = await prisma.recipe.findUniqueOrThrow({ where: { productId: seed.burger.id }, include: { items: true } });
    const beforeIngredients = await prisma.ingredient.findMany({ orderBy: { id: 'asc' } });
    for (let retry = 0; retry < 2; retry++) {
      const archived = await request(app.getHttpServer()).delete(`/recipes/${seed.burger.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(archived.status).toBe(200);
      expect(archived.body.isActive).toBe(false);
    }
    const retained = await prisma.recipe.findUniqueOrThrow({ where: { id: recipe.id }, include: { items: true } });
    expect(retained.items).toEqual(recipe.items);
    expect(await prisma.ingredient.findMany({ orderBy: { id: 'asc' } })).toEqual(beforeIngredients);
    expect(await prisma.product.findUnique({ where: { id: seed.burger.id } })).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { module: 'recipes', action: 'ARCHIVE', entityId: recipe.id } })).toBe(1);
    const sale = await request(app.getHttpServer()).post('/sales')
      .set('Authorization', `Bearer ${token}`)
      .send({ channel: 'MOSTRADOR', items: [{ productId: seed.burger.id, quantity: 1 }],
        payments: [{ paymentMethodId: seed.paymentCash.id, amount: Number(seed.burger.salePrice) }] });
    expect(sale.status).toBe(400);
    expect(await prisma.sale.count()).toBe(0);
    expect(await prisma.ingredient.findMany({ orderBy: { id: 'asc' } })).toEqual(beforeIngredients);
  });

  it('keeps protected expenses, recipe archive and delivery routes inaccessible without auth', async () => {
    for (const route of ['/expenses', '/recipes/example', '/orders/delivery-active']) {
      expect((await request(app.getHttpServer()).get(route)).status).toBe(401);
    }
    expect((await request(app.getHttpServer()).delete(`/recipes/${seed.burger.id}`)).status).toBe(401);
  });
});
