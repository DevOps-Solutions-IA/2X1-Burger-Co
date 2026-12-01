import { Injectable, NotFoundException } from '@nestjs/common';
import { CashMovementType, Prisma, SaleChannel, SaleStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { toDecimal, toNumber } from '../../common/utils/decimal.util';
import { singleOpenCashSession } from './single-open-cash-session';

type MethodBucket = 'cash' | 'nequi' | 'bold' | 'daviplata' | 'transfer' | 'card' | 'other';

type PaymentMethodLike = {
  id?: string | null;
  code?: string | null;
  name?: string | null;
};

type AmountByMethod = Record<MethodBucket, number>;

type ReconciliationMovement = {
  type: CashMovementType;
  amount: Prisma.Decimal;
  referenceType: string | null;
  paymentMethod: PaymentMethodLike | null;
};

type ReconciliationPayment = {
  amount: Prisma.Decimal;
  paymentMethod: PaymentMethodLike;
};

const METHOD_BUCKETS: MethodBucket[] = ['cash', 'nequi', 'bold', 'transfer', 'daviplata', 'card', 'other'];
const DIGITAL_METHOD_BUCKETS = METHOD_BUCKETS.filter(method => method !== 'cash');

function emptyByMethod(): AmountByMethod {
  return {
    cash: 0,
    nequi: 0,
    bold: 0,
    transfer: 0,
    daviplata: 0,
    card: 0,
    other: 0,
  };
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeMethodBucket(paymentMethod?: PaymentMethodLike | null): MethodBucket {
  const code = paymentMethod?.code?.toLowerCase().trim();

  if (!code || code === 'cash' || code === 'efectivo') {
    return 'cash';
  }

  if (code === 'nequi') {
    return 'nequi';
  }

  if (code === 'bold') {
    return 'bold';
  }

  if (code === 'daviplata' || code === 'daviplata ') {
    return 'daviplata';
  }

  if (['transfer', 'transferencia', 'bank_transfer'].includes(code)) {
    return 'transfer';
  }

  if (['card', 'tarjeta', 'credit_card', 'debit_card'].includes(code)) {
    return 'card';
  }

  return 'other';
}

function addAmount(target: AmountByMethod, paymentMethod: PaymentMethodLike | null | undefined, amount: number) {
  const bucket = normalizeMethodBucket(paymentMethod);
  target[bucket] = roundMoney(target[bucket] + amount);
}

function sumMethods(amounts: AmountByMethod, buckets: MethodBucket[] = METHOD_BUCKETS) {
  return roundMoney(buckets.reduce((sum, bucket) => sum + amounts[bucket], 0));
}

function toCents(amount: Prisma.Decimal) {
  return BigInt(toDecimal(amount).mul(100).toFixed(0));
}

function allocateDeliveryFee(fee: bigint, payments: ReconciliationPayment[], totals: Map<MethodBucket, bigint>) {
  const weights = new Map<MethodBucket, bigint>();
  for (const payment of payments) {
    const amount = toCents(payment.amount);
    if (amount <= 0n) continue;
    const method = normalizeMethodBucket(payment.paymentMethod);
    weights.set(method, (weights.get(method) ?? 0n) + amount);
  }
  const totalWeight = [...weights.values()].reduce((sum, weight) => sum + weight, 0n);
  if (totalWeight === 0n) {
    totals.set('other', (totals.get('other') ?? 0n) + fee);
    return;
  }

  // Allocate whole cents, then award leftover cents by largest remainder, with stable method order for ties.
  const absoluteFee = fee < 0n ? -fee : fee;
  const shares = METHOD_BUCKETS.filter((method) => weights.has(method)).map((method) => {
    const weightedFee = absoluteFee * weights.get(method)!;
    return { method, cents: weightedFee / totalWeight, remainder: weightedFee % totalWeight };
  });
  let remaining = absoluteFee - shares.reduce((sum, share) => sum + share.cents, 0n);
  shares.sort((a, b) => a.remainder === b.remainder ? 0 : a.remainder > b.remainder ? -1 : 1);
  for (const { method, cents } of shares) {
    const share = cents + (remaining > 0n ? 1n : 0n);
    if (remaining > 0n) remaining--;
    totals.set(method, (totals.get(method) ?? 0n) + (fee < 0n ? -share : share));
  }
}

@Injectable()
export class CashReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  async buildCurrent(countedPhysicalCash?: number | null) {
    const session = singleOpenCashSession(await this.prisma.cashSession.findMany({
      where: { status: 'OPEN' },
      orderBy: [{ openedAt: 'desc' }, { id: 'asc' }],
      take: 2,
    }));

    if (!session) {
      return this.emptySummary(countedPhysicalCash ?? null);
    }

    return this.buildForSession(session.id, countedPhysicalCash);
  }

  async buildForSession(sessionId: string, countedPhysicalCash?: number | null) {
    const session = await this.prisma.cashSession.findUnique({
      where: { id: sessionId },
      include: {
        openedBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
        closedBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
        movements: {
          include: {
            paymentMethod: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!session) {
      throw new NotFoundException('No se encontró la sesión de caja.');
    }

    const [sales, expenses, purchases] = await Promise.all([
      this.prisma.sale.findMany({
        where: {
          cashSessionId: session.id,
          status: SaleStatus.PAID,
        },
        include: {
          payments: {
            include: {
              paymentMethod: true,
            },
          },
        },
      }),
      this.prisma.expense.findMany({
        where: {
          cashSessionId: session.id,
        },
        include: {
          paymentMethod: true,
        },
      }),
      this.prisma.purchase.findMany({
        where: {
          cashSessionId: session.id,
          status: 'RECEIVED',
        },
        include: {
          paymentMethod: true,
        },
      }),
    ]);

    return this.buildFromRecords({
      session,
      movements: session.movements,
      sales,
      expenses,
      purchases,
      countedPhysicalCash: countedPhysicalCash ?? (session.closingAmount != null ? toNumber(session.closingAmount) : null),
    });
  }

  async buildForPeriod(start: Date, end: Date, options?: { sessionId?: string; countedPhysicalCash?: number | null }) {
    if (options?.sessionId) {
      return this.buildForSession(options.sessionId, options.countedPhysicalCash);
    }

    // Expense and purchase mirrors are EXPENSE movements and are already counted from their source records.
    const manualOutflow = {
      type: CashMovementType.OTHER_EXPENSE,
      createdAt: { gte: start, lt: end },
    };
    const [sales, expenses, purchases, sessionsWithOutflows] = await Promise.all([
      this.prisma.sale.findMany({
        where: {
          soldAt: { gte: start, lt: end },
          status: SaleStatus.PAID,
        },
        include: {
          payments: {
            include: {
              paymentMethod: true,
            },
          },
        },
      }),
      this.prisma.expense.findMany({
        where: {
          spentAt: { gte: start, lt: end },
        },
        include: {
          paymentMethod: true,
        },
      }),
      this.prisma.purchase.findMany({
        where: {
          purchasedAt: { gte: start, lt: end },
          status: 'RECEIVED',
        },
        include: {
          paymentMethod: true,
        },
      }),
      this.prisma.cashSession.findMany({
        where: { movements: { some: manualOutflow } },
        select: {
          movements: {
            where: manualOutflow,
            select: {
              type: true,
              amount: true,
              referenceType: true,
              paymentMethod: { select: { code: true } },
            },
          },
        },
      }),
    ]);

    return this.buildFromRecords({
      session: null,
      movements: sessionsWithOutflows.flatMap((session) => session.movements),
      sales,
      expenses,
      purchases,
      countedPhysicalCash: options?.countedPhysicalCash ?? null,
    });
  }

  private buildFromRecords(input: {
    session: {
      id: string;
      status: string;
      openedAt: Date;
      closedAt: Date | null;
      openingAmount: Prisma.Decimal;
      closingAmount: Prisma.Decimal | null;
      expectedAmount: Prisma.Decimal | null;
      difference: Prisma.Decimal | null;
      openedBy?: { id: string; fullName: string; email: string } | null;
      closedBy?: { id: string; fullName: string; email: string } | null;
    } | null;
    movements: ReconciliationMovement[];
    sales: Array<{
      id: string;
      channel: SaleChannel;
      deliveryFee: Prisma.Decimal;
      payments: ReconciliationPayment[];
    }>;
    expenses: Array<{
      id: string;
      amount: Prisma.Decimal;
      paymentMethod: PaymentMethodLike | null;
    }>;
    purchases: Array<{
      id: string;
      total: Prisma.Decimal;
      paymentMethod: PaymentMethodLike | null;
    }>;
    countedPhysicalCash: number | null;
  }) {
    const salesByMethod = emptyByMethod();
    const expensesByMethod = emptyByMethod();
    const purchasesByMethod = emptyByMethod();
    const deliveryFeeCentsByMethod = new Map<MethodBucket, bigint>();
    let deliveryFeeCents = 0n;
    let deliveryCount = 0;

    for (const sale of input.sales) {
      for (const payment of sale.payments) {
        addAmount(salesByMethod, payment.paymentMethod, toNumber(payment.amount));
      }

      if (sale.channel === SaleChannel.DOMICILIO) deliveryCount++;
      const fee = toCents(sale.deliveryFee);
      deliveryFeeCents += fee;
      if (fee !== 0n) allocateDeliveryFee(fee, sale.payments, deliveryFeeCentsByMethod);
    }

    for (const expense of input.expenses) {
      addAmount(expensesByMethod, expense.paymentMethod, toNumber(expense.amount));
    }

    for (const purchase of input.purchases) {
      addAmount(purchasesByMethod, purchase.paymentMethod, toNumber(purchase.total));
    }

    const manualCash = this.calculateManualCash(input.movements, expensesByMethod);
    const openingCash = toNumber(input.session?.openingAmount ?? 0);
    const cashRevenue = salesByMethod.cash;
    const digitalRevenue = sumMethods(salesByMethod, DIGITAL_METHOD_BUCKETS);
    const totalSales = sumMethods(salesByMethod);
    const totalRevenue = roundMoney(cashRevenue + digitalRevenue);
    const cashExpenses = expensesByMethod.cash;
    const digitalExpenses = sumMethods(expensesByMethod, DIGITAL_METHOD_BUCKETS);
    const cashPurchases = purchasesByMethod.cash;
    const digitalPurchases = sumMethods(purchasesByMethod, DIGITAL_METHOD_BUCKETS);
    const totalExpenses = roundMoney(cashExpenses + digitalExpenses + cashPurchases + digitalPurchases + manualCash.otherExpense);
    const expectedPhysicalCash = roundMoney(
      openingCash + cashRevenue + manualCash.otherIncome + manualCash.adjustment - cashExpenses - cashPurchases - manualCash.otherExpense,
    );
    const countedPhysicalCash = input.countedPhysicalCash;
    const cashDifference =
      countedPhysicalCash == null ? null : roundMoney(countedPhysicalCash - expectedPhysicalCash);
    const operationalResult = roundMoney(totalRevenue - totalExpenses);

    const deliveryFeeByMethod = emptyByMethod();
    for (const [method, cents] of deliveryFeeCentsByMethod) {
      deliveryFeeByMethod[method] = Number(cents) / 100;
    }

    return {
      session: input.session
        ? {
            id: input.session.id,
            status: input.session.status,
            openedAt: input.session.openedAt.toISOString(),
            closedAt: input.session.closedAt?.toISOString() ?? null,
            openedBy: input.session.openedBy ?? null,
            closedBy: input.session.closedBy ?? null,
          }
        : null,
      openingCash,
      salesByMethod,
      expensesByMethod,
      purchasesByMethod,
      cashRevenue,
      digitalRevenue,
      totalSales,
      totalRevenue,
      totalExpenses,
      expectedPhysicalCash,
      countedPhysicalCash,
      cashDifference,
      operationalResult,
      manualCash,
      delivery: {
        count: deliveryCount,
        totalFee: Number(deliveryFeeCents) / 100,
        feeByMethod: deliveryFeeByMethod,
      },
      methodLabels: {
        cash: 'Efectivo',
        nequi: 'Nequi',
        bold: 'Bold',
        transfer: 'Transferencia',
        daviplata: 'Daviplata',
        card: 'Tarjeta',
        other: 'Otros',
      },
      formulas: {
        expectedPhysicalCash:
          'openingCash + cashSales + cashOtherIncome + cashAdjustments - cashExpenses - cashPurchases - cashOtherExpense',
        digitalRevenue: 'nequiSales + boldSales + transferSales + daviplataSales + cardSales + otherSales',
        totalRevenue: 'cashRevenue + digitalRevenue',
        totalExpenses: 'cashExpenses + digitalExpenses + cashPurchases + digitalPurchases + manualCashOtherExpense',
        cashDifference: 'countedPhysicalCash - expectedPhysicalCash',
      },
    };
  }

  private calculateManualCash(
    movements: ReconciliationMovement[],
    expensesByMethod: AmountByMethod,
  ) {
    return movements.reduce(
      (totals, movement) => {
        const amount = toNumber(movement.amount);
        const method = normalizeMethodBucket(movement.paymentMethod);
        const isLinkedSale = movement.type === CashMovementType.SALE && movement.referenceType === 'sale';
        const isLinkedExpense = movement.type === CashMovementType.EXPENSE && movement.referenceType === 'expense';
        const isLinkedPurchase = movement.type === CashMovementType.EXPENSE && movement.referenceType === 'purchase';

        // Conversion/reopen cash reversals exactly cancel SALE movements for
        // the now-CANCELLED source receipts. Only PAID sale payments contribute
        // to cashRevenue above, so subtracting their linked reversal AGAIN
        // would double-refund the customer in the projected physical cash.
        // Manual adjustments without these reserved referenceTypes still count.
        const isAutomaticSaleReversal = movement.type === CashMovementType.ADJUSTMENT
          && ['sale_conversion', 'order_reopen', 'sale_reopen'].includes(movement.referenceType ?? '');
        if (isLinkedSale || isLinkedExpense || isLinkedPurchase || isAutomaticSaleReversal) {
          return totals;
        }

        if (movement.type === CashMovementType.OTHER_EXPENSE) {
          if (movement.referenceType === 'expense' || movement.referenceType === 'purchase') return totals;
          if (method === 'cash') {
            totals.otherExpense = roundMoney(totals.otherExpense + amount);
          } else {
            addAmount(expensesByMethod, movement.paymentMethod, amount);
          }
        }
        if (method !== 'cash') {
          return totals;
        }

        if (movement.type === CashMovementType.OTHER_INCOME) {
          totals.otherIncome = roundMoney(totals.otherIncome + amount);
        }

        if (movement.type === CashMovementType.ADJUSTMENT) {
          totals.adjustment = roundMoney(totals.adjustment + amount);
        }

        return totals;
      },
      { otherIncome: 0, otherExpense: 0, adjustment: 0 },
    );
  }

  private emptySummary(countedPhysicalCash: number | null) {
    const zero = emptyByMethod();

    return {
      session: null,
      openingCash: 0,
      salesByMethod: { ...zero },
      expensesByMethod: { ...zero },
      purchasesByMethod: { ...zero },
      cashRevenue: 0,
      digitalRevenue: 0,
      totalSales: 0,
      totalRevenue: 0,
      totalExpenses: 0,
      expectedPhysicalCash: 0,
      countedPhysicalCash,
      cashDifference: countedPhysicalCash == null ? null : countedPhysicalCash,
      operationalResult: 0,
      manualCash: { otherIncome: 0, otherExpense: 0, adjustment: 0 },
      delivery: {
        count: 0,
        totalFee: 0,
        feeByMethod: { ...zero },
      },
      methodLabels: {
        cash: 'Efectivo',
        nequi: 'Nequi',
        bold: 'Bold',
        transfer: 'Transferencia',
        daviplata: 'Daviplata',
        card: 'Tarjeta',
        other: 'Otros',
      },
      formulas: {
        expectedPhysicalCash:
          'openingCash + cashSales + cashOtherIncome + cashAdjustments - cashExpenses - cashPurchases - cashOtherExpense',
        digitalRevenue: 'nequiSales + boldSales + transferSales + daviplataSales + cardSales + otherSales',
        totalRevenue: 'cashRevenue + digitalRevenue',
        totalExpenses: 'cashExpenses + digitalExpenses + cashPurchases + digitalPurchases + manualCashOtherExpense',
        cashDifference: 'countedPhysicalCash - expectedPhysicalCash',
      },
    };
  }
}
