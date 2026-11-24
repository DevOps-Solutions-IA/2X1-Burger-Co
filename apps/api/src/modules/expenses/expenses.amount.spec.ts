import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateExpenseDto } from './dto/create-expense.dto';
import { UpdateExpenseDto } from './dto/update-expense.dto';
import { ExpensesService } from './expenses.service';
import { ExpensesController } from './expenses.controller';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';

describe('Expenses amount and category contracts (no database)', () => {
  const base = { concept: 'Carne', classification: 'Carne' };

  it.each(['80.000', '80000,00', 'COP 80.000', '', '8e4', ' 80000 ', true, 80000.001, 10000000000, Infinity, NaN])(
    'rejects ambiguous or unrepresentable API amount %s on create and update', async (amount) => {
      for (const Dto of [CreateExpenseDto, UpdateExpenseDto]) {
        for (const enableImplicitConversion of [false, true]) {
          const dto = plainToInstance(Dto, { ...base, amount }, { enableImplicitConversion });
          expect((await validate(dto)).some((error) => error.property === 'amount')).toBe(true);
        }
      }
    },
  );

  it.each([80000, '80000', '80000.00', 80000.25, '80000.25', 9999999999.99])(
    'preserves canonical amount %s without scaling', async (amount) => {
      const dto = plainToInstance(CreateExpenseDto, { ...base, amount });
      expect(await validate(dto)).toHaveLength(0);
      expect(dto.amount).toBe(Number(amount));
    },
  );

  it('stores 80000 and returns the same Decimal without changing historical records', async () => {
    const expenseCreate = jest.fn(async ({ data }) => ({ id: 'expense-new', ...data }));
    const tx = { expense: { create: expenseCreate } };
    const prisma = {
      cashSession: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (callback) => callback(tx)),
    };
    const audit = { log: jest.fn() };
    const service = new ExpensesService(prisma as never, audit as never);
    const dto = plainToInstance(CreateExpenseDto, { ...base, amount: JSON.parse('{"amount":80000}').amount });
    const result = await service.create(dto, 'actor');
    expect(result.amount.toFixed(2)).toBe('80000.00');
    expect(expenseCreate).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ newValues: expect.objectContaining({ amount: 80000 }) }), tx);
  });

  it('rejects invalid direct service calls before any persistence', async () => {
    const prisma = { cashSession: { findFirst: jest.fn() } };
    const service = new ExpensesService(prisma as never, {} as never);
    await expect(service.create({ ...base, amount: NaN }, 'actor')).rejects.toThrow();
    expect(prisma.cashSession.findFirst).not.toHaveBeenCalled();
  });

  it('validates direct updates before reading or writing existing records', async () => {
    const prisma = { expense: { findUnique: jest.fn() } };
    const service = new ExpensesService(prisma as never, {} as never);
    await expect(service.update('existing', { amount: 80000.001 }, 'actor')).rejects.toThrow();
    expect(prisma.expense.findUnique).not.toHaveBeenCalled();
  });

  it('preserves amount and linked movement on an authorized open-session update', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'session', status: 'OPEN' }]),
      expense: { update: jest.fn(async ({ data }) => ({ id: 'expense', ...data })) },
      cashMovement: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const existing = { id: 'expense', cashSessionId: 'session', cashSession: { status: 'OPEN' } };
    const prisma = {
      expense: { findUnique: jest.fn().mockResolvedValue(existing) },
      $transaction: jest.fn(async (callback) => callback(tx)),
    };
    const audit = { log: jest.fn() };
    const service = new ExpensesService(prisma as never, audit as never);
    const result = await service.update('expense', { amount: 80000.25 }, 'actor');
    expect(result.amount?.toFixed(2)).toBe('80000.25');
    const movement = tx.cashMovement.updateMany.mock.calls[0]?.[0];
    expect(movement).toMatchObject({ where: { cashSessionId: 'session', referenceType: 'expense', referenceId: 'expense' } });
    expect(movement.data.amount.toFixed(2)).toBe('80000.25');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'UPDATE', oldValues: existing }), tx);
  });

  it('keeps closed-session historical expenses immutable', async () => {
    const prisma = {
      expense: { findUnique: jest.fn().mockResolvedValue({ cashSession: { status: 'CLOSED' } }) },
      $transaction: jest.fn(),
    };
    const service = new ExpensesService(prisma as never, {} as never);
    await expect(service.update('historical', { amount: 80000 }, 'actor')).rejects.toThrow('sesión de caja ya cerrada');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('preserves the creator whitelist and existing read/write roles', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new ExpensesService({ expense: { findMany } } as never, {} as never);
    await service.findAll();
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({ createdBy: { select: { id: true, fullName: true, email: true } } }),
    }));
    expect(Reflect.getMetadata(ROLES_KEY, ExpensesController.prototype.findAll)).toEqual(['expenses.read']);
    expect(Reflect.getMetadata(ROLES_KEY, ExpensesController.prototype.create)).toEqual(['admin', 'cashier', 'supervisor']);
    expect(Reflect.getMetadata(ROLES_KEY, ExpensesController.prototype.update)).toEqual(['admin', 'supervisor']);
  });

  it.each(['Mantenimiento', 'Bolsas', 'Servilletas', 'Gas', ' GAS '])(
    'rejects retired classification %s on new expenses without writes', async (classification) => {
      const prisma = { cashSession: { findFirst: jest.fn() } };
      const service = new ExpensesService(prisma as never, {} as never);
      await expect(service.create({ ...base, classification, amount: 80000 }, 'actor')).rejects.toThrow('retirada');
      expect(prisma.cashSession.findFirst).not.toHaveBeenCalled();
    },
  );

  it('rejects a retired concept used as the new fallback classification', async () => {
    const service = new ExpensesService({} as never, {} as never);
    await expect(service.create({ concept: 'Gas', amount: 80000 }, 'actor')).rejects.toThrow('retirada');
  });

  it('blocks recategorizing an existing expense into a retired category', async () => {
    const prisma = {
      expense: { findUnique: jest.fn().mockResolvedValue({ classification: 'Carne', cashSession: null }) },
      $transaction: jest.fn(),
    };
    const service = new ExpensesService(prisma as never, {} as never);
    await expect(service.update('expense', { classification: 'Gas' }, 'actor')).rejects.toThrow('retirada');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([{ description: 'Nuevo soporte' }, { classification: 'Gas', amount: 80000 }])(
    'allows editing legacy expense while preserving its retired classification: %s', async (command) => {
      const tx = { expense: { update: jest.fn(async ({ data }) => ({ id: 'legacy', ...data })) } };
      const prisma = {
        expense: { findUnique: jest.fn().mockResolvedValue({ classification: 'Gas', cashSession: null }) },
        $transaction: jest.fn(async (callback) => callback(tx)),
      };
      const service = new ExpensesService(prisma as never, { log: jest.fn() } as never);
      await expect(service.update('legacy', command, 'actor')).resolves.toBeDefined();
      expect(tx.expense.update).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['Transporte', 'Arriendo', 'Servicios', 'Caja menor', 'Categoría propia'])(
    'preserves other existing and custom classifications: %s', async (classification) => {
      const tx = { expense: { create: jest.fn(async ({ data }) => ({ id: 'new', ...data })) } };
      const prisma = {
        cashSession: { findFirst: jest.fn().mockResolvedValue(null) },
        $transaction: jest.fn(async (callback) => callback(tx)),
      };
      const service = new ExpensesService(prisma as never, { log: jest.fn() } as never);
      const result = await service.create({ ...base, classification, amount: 80000 }, 'actor');
      expect(result.classification).toBe(classification);
    },
  );
});
