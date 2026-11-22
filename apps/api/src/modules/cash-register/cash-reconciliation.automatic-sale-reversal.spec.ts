import { CashMovementType, Prisma } from '@prisma/client';
import { CashReconciliationService } from './cash-reconciliation.service';

const cash = { code: 'cash', name: 'Efectivo' };
const amount = (value: number) => new Prisma.Decimal(value);
const movement = (
  type: CashMovementType,
  value: number,
  referenceType: string | null,
  method: { code: string; name?: string } | null = cash,
) => ({
  type, amount: amount(value), referenceType, referenceId: referenceType ? 'linked-sale' : null,
  paymentMethod: method,
});

function mockReconciliation(input: {
  movements: ReturnType<typeof movement>[];
  activeSaleAmounts?: number[];
  opening?: number;
}) {
  const session = {
    id: 'cash-clone', status: 'OPEN', openedAt: new Date('2026-11-22T12:00:00Z'),
    closedAt: null, openingAmount: amount(input.opening ?? 50000),
    closingAmount: null, expectedAmount: null, difference: null,
    movements: input.movements,
  };
  const prisma = {
    cashSession: { findUnique: jest.fn().mockResolvedValue(session) },
    sale: { findMany: jest.fn().mockResolvedValue(
      (input.activeSaleAmounts ?? [32000]).map((value, index) => ({
        id: 'paid-'+index, channel: 'MOSTRADOR', deliveryFee: amount(0),
        total: amount(value), payments: [{ amount: amount(value), paymentMethod: cash }],
      })),
    ) },
    expense: { findMany: jest.fn().mockResolvedValue([]) },
    purchase: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return {
    service: new CashReconciliationService(prisma as never),
    prisma,
  };
}

describe('Cash reconciliation after sale conversion and paid-order reopen', () => {
  it('counts only the final PAID receipt after multiple linked CANCELLED receipt refunds', async () => {
    const events=[
      movement(CashMovementType.OPENING,50000,null,null),
      movement(CashMovementType.SALE,32000,'sale'),
      movement(CashMovementType.ADJUSTMENT,-32000,'sale_conversion'),
      movement(CashMovementType.SALE,32000,'sale'),
      movement(CashMovementType.ADJUSTMENT,-32000,'order_reopen'),
      movement(CashMovementType.SALE,32000,'sale'),
    ];
    const {service,prisma}=mockReconciliation({movements:events});
    const result=await service.buildForSession('cash-clone',82000);
    expect(prisma.sale.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where:expect.objectContaining({status:'PAID'}),
    }));
    expect(result.salesByMethod.cash).toBe(32000);
    expect(result.manualCash.adjustment).toBe(0);
    expect(result.expectedPhysicalCash).toBe(82000);
    expect(result.cashDifference).toBe(0);
  });

  it.each(['sale_conversion','order_reopen','sale_reopen'])(
    'does not double-count a reversed receipt from %s', async referenceType => {
      const {service}=mockReconciliation({
        movements:[
          movement(CashMovementType.SALE,32000,'sale'),
          movement(CashMovementType.ADJUSTMENT,-32000,referenceType),
          movement(CashMovementType.SALE,32000,'sale'),
        ],
      });
      const result=await service.buildForSession('cash-clone',82000);
      expect(result.expectedPhysicalCash).toBe(82000);
      expect(result.manualCash.adjustment).toBe(0);
    },
  );

  it('still includes genuine manual cash adjustments and ignores digital reversals', async () => {
    const {service}=mockReconciliation({
      movements:[
        movement(CashMovementType.ADJUSTMENT,-32000,'order_reopen'),
        movement(CashMovementType.ADJUSTMENT,500,'MANUAL_CORRECTION'),
        movement(CashMovementType.ADJUSTMENT,-100,'cashbox_manual'),
        movement(CashMovementType.ADJUSTMENT,-32000,'sale_reopen',{code:'nequi'}),
        movement(CashMovementType.OTHER_INCOME,200,null),
        movement(CashMovementType.OTHER_EXPENSE,100,null),
      ],
    });
    const result=await service.buildForSession('cash-clone',82500);
    expect(result.manualCash).toEqual({otherIncome:200,otherExpense:100,adjustment:400});
    expect(result.expectedPhysicalCash).toBe(82500);
    expect(result.cashDifference).toBe(0);
  });
});
