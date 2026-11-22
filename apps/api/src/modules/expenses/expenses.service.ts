import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CashMovementType, CashSessionStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toDecimal } from '../../common/utils/decimal.util';
import { requireOpenCashSession } from '../../common/utils/cash-session-lock.util';
import { CreateExpenseDto } from './dto/create-expense.dto';
import { UpdateExpenseDto } from './dto/update-expense.dto';
import { requireExpenseAmount } from './expense-amount';
import { requireAvailableExpenseCategory } from './expense-categories';

@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  // A69/A70 (CRITICAL, blind red-team finding): `createdBy: true` used to fetch and serialize the
  // FULL `User` row — including `passwordHash`/`accessCodeHash`/`sessionVersion` — into the JSON
  // response of `GET /expenses`, reachable by any `cashier`. Shaped to the same
  // `{ id, fullName, email }` tier used elsewhere in this codebase for staff (email/password)
  // creators (expenses are only ever recorded by admin/cashier/supervisor).
  findAll() {
    return this.prisma.expense.findMany({
      include: {
        paymentMethod: true,
        cashSession: true,
        createdBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
      orderBy: {
        spentAt: 'desc',
      },
    });
  }

  async create(dto: CreateExpenseDto, actorId: string) {
    const amount = requireExpenseAmount(dto.amount);
    const classification = dto.classification?.trim() || dto.concept.trim();
    requireAvailableExpenseCategory(classification);
    const spentAt = dto.spentAt ? new Date(dto.spentAt) : new Date();
    if (dto.paymentMethodId) {
      const paymentMethod = await this.prisma.paymentMethod.findUnique({
        where: { id: dto.paymentMethodId },
      });

      if (!paymentMethod || !paymentMethod.isActive) {
        throw new BadRequestException('El método de pago no existe o está inactivo.');
      }
    }

    const currentSession = await this.prisma.cashSession.findFirst({
      where: { status: CashSessionStatus.OPEN },
      orderBy: { openedAt: 'desc' },
    });

    return this.prisma.$transaction(async (tx) => {
      if (currentSession) await requireOpenCashSession(tx, currentSession.id);
      const expense = await tx.expense.create({
        data: {
          concept: dto.concept,
          classification,
          description: dto.description,
          amount: toDecimal(amount),
          spentAt,
          paymentMethodId: dto.paymentMethodId,
          cashSessionId: currentSession?.id,
          createdById: actorId,
        },
        include: {
          paymentMethod: true,
          cashSession: true,
        },
      });

      if (currentSession) {
        await tx.cashMovement.create({
          data: {
            cashSessionId: currentSession.id,
            type: CashMovementType.EXPENSE,
            amount: toDecimal(amount),
            description: dto.concept,
            paymentMethodId: dto.paymentMethodId,
            referenceType: 'expense',
            referenceId: expense.id,
            createdById: actorId,
          },
        });
      }

      await this.auditService.log({
        userId: actorId,
        action: 'CREATE',
        module: 'expenses',
        entity: 'expense',
        entityId: expense.id,
        newValues: dto,
      }, tx);

      return expense;
    });
  }

  async update(id: string, dto: UpdateExpenseDto, actorId: string) {
    const amount = dto.amount != null ? requireExpenseAmount(dto.amount) : undefined;
    const existing = await this.prisma.expense.findUnique({
      where: { id },
      include: {
        cashSession: true,
      },
    });

    if (!existing) {
      throw new NotFoundException('No se encontró el gasto.');
    }

    if (existing.cashSession?.status === CashSessionStatus.CLOSED) {
      throw new BadRequestException('No puedes editar un gasto de una sesión de caja ya cerrada.');
    }

    if (dto.classification?.trim()) {
      requireAvailableExpenseCategory(dto.classification, existing.classification);
    }

    const expense = await this.prisma.$transaction(async (tx) => {
      if (existing.cashSessionId) await requireOpenCashSession(tx, existing.cashSessionId);
      const updatedExpense = await tx.expense.update({
        where: { id },
        data: {
          concept: dto.concept,
          classification: dto.classification?.trim() || undefined,
          description: dto.description,
          amount: amount != null ? toDecimal(amount) : undefined,
          paymentMethodId: dto.paymentMethodId,
          spentAt: dto.spentAt ? new Date(dto.spentAt) : undefined,
        },
      });

      // A65: keep the linked CashMovement ledger entry (created in create(), see
      // `referenceType: 'expense'` / `referenceId: expense.id`) in sync when the expense amount
      // is edited while its cash session is still open. close() re-reads Expense.amount live via
      // CashReconciliationService.buildForSession(), so this was never a cash-closing math bug —
      // but the CashMovement row itself (used by the movements list/forensic log) went stale
      // after an edit, which is a ledger-detail inconsistency this closes.
      if (amount != null && existing.cashSessionId) {
        await tx.cashMovement.updateMany({
          where: {
            cashSessionId: existing.cashSessionId,
            referenceType: 'expense',
            referenceId: id,
          },
          data: {
            amount: toDecimal(amount),
          },
        });
      }

      await this.auditService.log({
        userId: actorId,
        action: 'UPDATE',
        module: 'expenses',
        entity: 'expense',
        entityId: id,
        oldValues: existing,
        newValues: dto,
      }, tx);

      return updatedExpense;
    });

    return expense;
  }
}
