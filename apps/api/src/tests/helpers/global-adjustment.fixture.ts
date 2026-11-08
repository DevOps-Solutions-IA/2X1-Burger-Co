import { randomUUID } from 'node:crypto';
import { ProductKind } from '@prisma/client';
import type { AuthUser } from '../../common/types/auth-user.type';
import type { PrismaService } from '../../prisma/prisma.service';

// These suites truncate fixtures. Require an explicitly supplied, dedicated local database.
export function useGlobalAdjustmentTestDatabase() {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw new Error('Global adjustment integration requires TEST_DATABASE_URL.');
  const url = new URL(value);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.port || url.port === '55451' ||
    !/^pos_global_adjustment_[a-z0-9_]+_test$/.test(database)
  ) {
    throw new Error('Use a new local pos_global_adjustment_*_test database, never owner port 55451.');
  }
  process.env.DATABASE_URL = value;
  return database;
}

export async function createGlobalAdjustmentActor(prisma: PrismaService, roleName = 'admin') {
  const codes = roleName === 'waiter'
    ? ['orders.read', 'orders.create', 'orders.update']
    : ['orders.read', 'orders.create', 'orders.update', 'orders.checkout',
      'sales.read', 'sales.create', 'cash.read', ...(roleName === 'admin' ? ['products.update'] : [])];
  await prisma.permission.createMany({
    data: codes.map((code) => ({ code, description: code })), skipDuplicates: true,
  });
  const permissions = await prisma.permission.findMany({ where: { code: { in: codes } } });
  const role = await prisma.role.upsert({
    where: { name: roleName }, update: {},
    create: {
      name: roleName,
      permissions: { create: permissions.map(({ id }) => ({ permissionId: id })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${randomUUID()}@adjustment.invalid`,
      fullName: `Adjustment integration ${roleName}`,
      passwordHash: 'unused-no-password-login-in-this-fixture',
      roles: { create: { roleId: role.id } },
    },
  });
  const actor: AuthUser = {
    sub: user.id, email: user.email, fullName: user.fullName,
    sessionVersion: user.sessionVersion, roles: [roleName], permissions: codes,
  };
  return actor;
}

export async function createGlobalAdjustmentFixture(
  prisma: PrismaService,
  prices: [number, number] = [20_000, 15_000],
) {
  const actor = await createGlobalAdjustmentActor(prisma);
  const cashSession = await prisma.cashSession.create({
    data: { openedById: actor.sub, openingAmount: 100_000 },
  });
  const payment = await prisma.paymentMethod.create({ data: { name: 'Fixture cash', code: 'cash' } });
  const unit = await prisma.unit.create({ data: { name: 'Unit', code: 'unit', abbreviation: 'u' } });
  const category = await prisma.category.create({ data: { name: 'Fixture', slug: 'adjustment' } });
  async function createProduct(index: number, price: number) {
    return prisma.product.create({
      data: {
        code: `ADJUSTMENT-${index}`, name: `Fixture product ${index}`,
        unitId: unit.id, categoryId: category.id,
        kind: ProductKind.DIRECT_STOCK, trackStock: true,
        salePrice: price, costPrice: 1_000, currentStock: 20,
      },
    });
  }
  const products = [await createProduct(0, prices[0]), await createProduct(1, prices[1])] as const;
  const item = (product: (typeof products)[number]) => ({
    productId: product.id, quantity: 1, unitPrice: Number(product.salePrice),
  });
  const items = [item(products[0]), item(products[1])] satisfies [ReturnType<typeof item>, ReturnType<typeof item>];
  return { actor, cashSession, payment, products, items };
}

export async function adjustmentOrderSnapshot(prisma: PrismaService, id: string) {
  return prisma.orderTicket.findUniqueOrThrow({
    where: { id }, include: { items: { orderBy: { productId: 'asc' } } },
  });
}

export async function adjustmentOperationSnapshot(prisma: PrismaService) {
  return {
    products: await prisma.product.findMany({
      orderBy: { id: 'asc' }, select: { id: true, currentStock: true, salePrice: true, updatedAt: true },
    }),
    cashSessions: await prisma.cashSession.findMany({ orderBy: { id: 'asc' } }),
    movements: await prisma.inventoryMovement.findMany({ orderBy: { id: 'asc' } }),
    cashMovements: await prisma.cashMovement.findMany({ orderBy: { id: 'asc' } }),
    payments: await prisma.salePayment.findMany({ orderBy: { id: 'asc' } }),
    sales: await prisma.sale.findMany({ orderBy: { id: 'asc' } }),
  };
}
