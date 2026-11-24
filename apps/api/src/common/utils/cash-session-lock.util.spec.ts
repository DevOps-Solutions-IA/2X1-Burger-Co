import { CashSessionStatus, Prisma } from '@prisma/client';
import { requireOpenCashSession } from './cash-session-lock.util';

describe('canonical cash-session financial write fence', () => {
  it('locks and verifies the exact OPEN session before a financial write', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 'session', status: CashSessionStatus.OPEN }]);
    await requireOpenCashSession({ $queryRaw: query } as unknown as Prisma.TransactionClient, 'session');
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, id] = query.mock.calls[0]!;
    expect(sql.join('?')).toMatch(/SELECT[\s\S]*FROM "cash_sessions"[\s\S]*FOR SHARE/);
    expect(id).toBe('session');
  });

  it.each([{ rows: [] }, { rows: [{ id: 'session', status: CashSessionStatus.CLOSED }] },
    { rows: [{ id: 'other', status: CashSessionStatus.OPEN }] }])('rejects absent, closed or mismatched evidence: %j', async ({ rows }) => {
    const query = jest.fn().mockResolvedValue(rows);
    await expect(requireOpenCashSession({ $queryRaw: query } as unknown as Prisma.TransactionClient, 'session'))
      .rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OPEN' } });
  });

  it('propagates database failure, never accepting cached session state', async () => {
    const query = jest.fn().mockRejectedValue(new Error('database unavailable'));
    await expect(requireOpenCashSession({ $queryRaw: query } as unknown as Prisma.TransactionClient, 'session'))
      .rejects.toThrow('database unavailable');
  });
});
