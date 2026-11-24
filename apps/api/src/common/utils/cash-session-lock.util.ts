import { ConflictException } from '@nestjs/common';
import { CashSessionStatus, Prisma } from '@prisma/client';

// Writers hold this shared row lock until commit. Closing takes FOR UPDATE on
// the same row, so its immutable snapshot cannot omit a late financial write.
export async function requireOpenCashSession(tx: Prisma.TransactionClient, cashSessionId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string; status: CashSessionStatus }>>`
    SELECT "id", "status" FROM "cash_sessions" WHERE "id" = ${cashSessionId} FOR SHARE
  `;
  if (rows.length !== 1 || rows[0]?.id !== cashSessionId || rows[0].status !== CashSessionStatus.OPEN) {
    throw new ConflictException({ code: 'CASH_SESSION_NOT_OPEN',
      message: 'La caja ya no esta abierta. Actualiza antes de registrar la operacion.' });
  }
}
