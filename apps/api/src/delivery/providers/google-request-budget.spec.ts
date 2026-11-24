import type { PrismaService } from '../../prisma/prisma.service';
import { DeliveryProviderError } from './provider-errors';
import { GOOGLE_MONTHLY_BUDGETS, GoogleRequestBudgetService, type GoogleBudgetSku } from './google-request-budget.service';

const cases = Object.entries(GOOGLE_MONTHLY_BUDGETS) as [GoogleBudgetSku, number][];

function harness() {
  const query = jest.fn().mockResolvedValue([{ decision: 'RESERVED', request_count: 1 }]);
  const service = new GoogleRequestBudgetService({ $queryRaw: query } as unknown as PrismaService);
  return { service, query };
}

function statement(query: jest.Mock) {
  const [strings, ...values] = query.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
  expect(strings.raw).toBeDefined();
  return { sql: strings.join('?').replace(/\s+/g, ' ').trim(), values };
}

async function expectWarning(promise: Promise<void>, warning: string) {
  await expect(promise).rejects.toMatchObject({
    name: 'DeliveryProviderError', provider: 'google', warning,
  });
  await expect(promise).rejects.toBeInstanceOf(DeliveryProviderError);
}

describe('GoogleRequestBudgetService (pure, no database or HTTP)', () => {
  it('exports exactly the fixed caps as a runtime-frozen shared contract', () => {
    const budgets = GOOGLE_MONTHLY_BUDGETS;
    expect(budgets).toEqual({
      PLACES_SEARCH: 4000, PLACES_DETAILS: 4000, GEOCODING: 8000, ROUTING: 8000,
    });
    expect(Object.isFrozen(budgets)).toBe(true);
    expect(Reflect.set(budgets, 'PLACES_SEARCH', 4001)).toBe(false);
    expect(budgets.PLACES_SEARCH).toBe(4000);
  });

  it.each(cases)('reserves %s with its fixed endpoint and cap', async (sku, cap) => {
    const { service, query } = harness();
    await expect(service.reserve(sku)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
    const { sql, values } = statement(query);
    expect(values).toContain('google-budget-v1');
    expect(values).toContain(sku);
    expect(values).toContain(cap);
    expect(values.filter((value) => typeof value === 'number').every((value) => value === cap)).toBe(true);
    expect(sql).not.toContain('google-budget-v1');
    expect(sql).not.toContain(sku);
  });

  it('only updates a locked existing reconciled monthly row with a nonnegative count below cap', async () => {
    const { service, query } = harness();
    await service.reserve('PLACES_SEARCH');
    const { sql, values } = statement(query);
    expect(sql).toContain('candidate AS MATERIALIZED');
    expect(sql).toContain('FOR UPDATE OF usage');
    expect(sql).toContain('UPDATE "delivery_provider_usage" AS usage');
    expect(sql).toContain('usage."usage_date" = period.month_start');
    expect(sql).toContain('usage."provider" = ?');
    expect(sql).toContain('usage."endpoint" = ?');
    expect(sql).toContain('usage."id" = candidate."id"');
    expect(sql).toContain('"request_count" = usage."request_count" + 1');
    expect(sql).toContain('usage."last_status" = ?');
    expect(values).toContain('BUDGET_RECONCILED');
    expect(sql).toContain('usage."request_count" >= 0');
    expect(sql).toContain('usage."request_count" < ?');
    expect(sql).toContain('RETURNING usage."request_count"');
    expect(sql).toContain('"updated_at" = period.observed_at');
    expect(sql).not.toMatch(/INSERT|DELETE|TRUNCATE|ON CONFLICT|SUM\(|COALESCE|CURRENT_TIMESTAMP/i);
    expect(sql).not.toMatch(/SET "last_status"|"request_count" = 0/);
    expect(values).not.toContain('google');
  });

  it('uses one DB clock snapshot and blocks the first and last five minutes of the Pacific month', async () => {
    const { service, query } = harness();
    await service.reserve('PLACES_DETAILS');
    const { sql, values } = statement(query);
    expect(sql).toContain('clock AS MATERIALIZED');
    expect(sql.match(/clock_timestamp\(\)/g)).toHaveLength(1);
    expect(sql).toContain("observed_at AT TIME ZONE 'America/Los_Angeles'");
    expect(sql).toContain("date_trunc('month', local_now)::date AS month_start");
    expect(sql).toContain("local_now >= date_trunc('month', local_now) + INTERVAL '5 minutes'");
    expect(sql).toContain("local_now < date_trunc('month', local_now) + INTERVAL '1 month' - INTERVAL '5 minutes'");
    expect(sql).toContain('AND period.allowed');
    expect(values.some((value) => value instanceof Date)).toBe(false);
  });

  it('only returns RESERVED from UPDATE RETURNING, never from a diagnostic read', async () => {
    const { service, query } = harness();
    await service.reserve('ROUTING');
    const { sql } = statement(query);
    expect(sql).toContain("WHEN EXISTS (SELECT 1 FROM reserved) THEN 'RESERVED'");
    expect(sql).toContain('WHEN period.allowed AND EXISTS');
    expect(sql).toContain('candidate."last_status" = ?');
    expect(sql).toContain('candidate."request_count" >= ?');
    expect(sql).toContain("THEN 'EXHAUSTED'");
    expect(sql).toContain("ELSE 'UNAVAILABLE'");
    expect(sql).toContain('(SELECT "request_count" FROM reserved) AS request_count');
  });

  it.each(cases)('accepts the last available reservation for %s', async (sku, cap) => {
    const { service, query } = harness();
    query.mockResolvedValue([{ decision: 'RESERVED', request_count: cap }]);
    await expect(service.reserve(sku)).resolves.toBeUndefined();
  });

  it('reports hard limit only for the SQL exhausted decision', async () => {
    const { service, query } = harness();
    query.mockResolvedValue([{ decision: 'EXHAUSTED', request_count: null }]);
    await expectWarning(service.reserve('GEOCODING'), 'PROVIDER_QUOTA_HARD_LIMIT');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('fails closed on absent/unverified/corrupt baseline or blocked month boundary', async () => {
    const { service, query } = harness();
    query.mockResolvedValue([{ decision: 'UNAVAILABLE', request_count: null }]);
    await expectWarning(service.reserve('GEOCODING'), 'PROVIDER_USAGE_UNAVAILABLE');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('fails closed when no result is returned, without initializing or retrying', async () => {
    const { service, query } = harness();
    query.mockResolvedValue([]);
    await expectWarning(service.reserve('GEOCODING'), 'PROVIDER_USAGE_UNAVAILABLE');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('sanitizes SQL failures without retrying an uncertain reservation', async () => {
    const { service, query } = harness();
    query.mockRejectedValue(new Error('sensitive database diagnostic'));
    const promise = service.reserve('ROUTING');
    await expectWarning(promise, 'PROVIDER_USAGE_UNAVAILABLE');
    await expect(promise).rejects.not.toHaveProperty('message', expect.stringContaining('sensitive'));
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([null, undefined, {}, [{}], [null], [{ request_count: 1 }],
    [{ decision: 'UNKNOWN', request_count: 1 }],
    ...[0, -1, '1', 4001, 1.5, null, Number.NaN, Number.POSITIVE_INFINITY].map(
      (count) => [{ decision: 'RESERVED', request_count: count }],
    ),
    [{ decision: 'RESERVED', request_count: 1 }, { decision: 'RESERVED', request_count: 2 }]]
    .map((result) => [result]))(
    'fails closed on malformed database result %#', async (result) => {
      const { service, query } = harness();
      query.mockResolvedValue(result);
      await expectWarning(service.reserve('PLACES_SEARCH'), 'PROVIDER_USAGE_UNAVAILABLE');
    },
  );

  it.each(['UNKNOWN', 'toString', '__proto__', '', null, undefined, 1, {}, Symbol('sku')])(
    'rejects invalid runtime SKU %p before SQL', async (sku) => {
      const { service, query } = harness();
      await expectWarning(service.reserve(sku as GoogleBudgetSku), 'PROVIDER_USAGE_UNAVAILABLE');
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('reserves on every call and across service instances without local allowance or refunds', async () => {
    const { service, query } = harness();
    await service.reserve('ROUTING');
    await service.reserve('ROUTING');
    await new GoogleRequestBudgetService({ $queryRaw: query } as unknown as PrismaService).reserve('ROUTING');
    expect(query).toHaveBeenCalledTimes(3);
  });
});
