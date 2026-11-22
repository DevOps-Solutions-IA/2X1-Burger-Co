import { PrismaService } from '../../prisma/prisma.service';
import type { Prisma } from '@prisma/client';
import { useGlobalAdjustmentTestDatabase } from '../../tests/helpers/global-adjustment.fixture';
import { GOOGLE_MONTHLY_BUDGETS, GoogleRequestBudgetService } from './google-request-budget.service';
import { reconcileGoogleMonthlyBudget } from './google-budget-reconciliation';
import { fetchJsonWithTimeout } from './provider-http';

describe('Google monthly budget with real isolated PostgreSQL', () => {
  let prisma: PrismaService;
  let month: string;
  let usageDate: Date;
  let url: string;
  const originalFetch = global.fetch;
  const evidence = (usage: Partial<Record<keyof typeof GOOGLE_MONTHLY_BUDGETS, number>> = {}) => ({
    schemaVersion: 1, billingMonth: month, verifiedAt: new Date(Date.now() - 1000).toISOString(),
    evidenceSha256: 'a'.repeat(64), billingScopeHash: 'b'.repeat(64), exclusiveApplicationUse: true,
    source: 'GOOGLE_CLOUD_BILLING_USAGE', usage: { PLACES_SEARCH: 0, PLACES_DETAILS: 0, GEOCODING: 0, ROUTING: 0, ...usage },
  });

  beforeAll(async () => {
    const database = useGlobalAdjustmentTestDatabase();
    const target = new URL(process.env.DATABASE_URL!);
    target.searchParams.set('connection_limit', '2'); url = target.href;
    prisma = new PrismaService({ datasources: { db: { url } } });
    const [identity] = await prisma.$queryRaw<Array<{ name: string; month: string }>>`
      SELECT current_database() AS name, to_char(clock_timestamp() AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM') AS month
    `;
    if (identity?.name !== database) throw new Error('Isolated quota database identity mismatch');
    month = identity.month; usageDate = new Date(`${month}-01T00:00:00Z`);
  });
  beforeEach(async () => {
    await prisma.deliveryProviderUsage.deleteMany({ where: { provider: { in: ['google-budget-v1', 'google'] } } });
    await prisma.auditLog.deleteMany({ where: { action: 'GOOGLE_MONTHLY_BUDGET_RECONCILED' } });
  });
  afterEach(() => { global.fetch = originalFetch; });
  afterAll(async () => { await prisma?.$disconnect(); });

  it('keeps an unreconciled month blocked without creating a row or sending HTTP', async () => {
    const budget = new GoogleRequestBudgetService(prisma);
    global.fetch = jest.fn();
    await expect(fetchJsonWithTimeout('google', 'https://maps.googleapis.com/maps/api/geocode/json?address=synthetic',
      100, 'GEOCODING_UNAVAILABLE', undefined, sku => budget.reserve(sku))).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(await prisma.deliveryProviderUsage.count({ where: { provider: 'google-budget-v1' } })).toBe(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('reconciles conservatively and atomically, records evidence and never resets existing counters', async () => {
    await prisma.deliveryProviderUsage.create({ data: { provider: 'google', endpoint: 'geocoding', usageDate, requestCount: 20 } });
    const result = await reconcileGoogleMonthlyBudget(prisma, evidence({ GEOCODING: 10, ROUTING: 30 }));
    expect(result.baselineUsage.GEOCODING).toBe(20);
    expect(result.baselineUsage.ROUTING).toBe(30);
    expect(await prisma.auditLog.count({ where: { action: 'GOOGLE_MONTHLY_BUDGET_RECONCILED' } })).toBe(1);
    const budget = new GoogleRequestBudgetService(prisma);
    await budget.reserve('GEOCODING');
    await expect(reconcileGoogleMonthlyBudget(prisma, evidence())).rejects.toThrow('GOOGLE_BUDGET_ALREADY_INITIALIZED');
    const row = await prisma.deliveryProviderUsage.findUniqueOrThrow({ where: {
      provider_endpoint_usageDate: { provider: 'google-budget-v1', endpoint: 'GEOCODING', usageDate },
    } });
    expect(row.requestCount).toBe(21);
  });

  it('admits exactly one of 100 concurrent attempts with one slot left across independent connections', async () => {
    await reconcileGoogleMonthlyBudget(prisma, evidence({ GEOCODING: 7999 }));
    const peers = Array.from({ length: 3 }, () => new PrismaService({ datasources: { db: { url } } }));
    const budgets = peers.map(peer => new GoogleRequestBudgetService(peer));
    global.fetch = jest.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    try {
      const results = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => fetchJsonWithTimeout(
        'google', 'https://maps.googleapis.com/maps/api/geocode/json?address=synthetic', 100,
        'GEOCODING_UNAVAILABLE', undefined, sku => budgets[i % budgets.length]!.reserve(sku))));
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ warning: 'PROVIDER_QUOTA_HARD_LIMIT' });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally { await Promise.all(peers.map(peer => peer.$disconnect())); }
    expect(await prisma.deliveryProviderUsage.findUniqueOrThrow({ where: {
      provider_endpoint_usageDate: { provider: 'google-budget-v1', endpoint: 'GEOCODING', usageDate },
    } })).toMatchObject({ requestCount: 8000 });
    await expect(new GoogleRequestBudgetService(prisma).reserve('GEOCODING')).rejects.toMatchObject({ warning: 'PROVIDER_QUOTA_HARD_LIMIT' });
    await expect(new GoogleRequestBudgetService(prisma).reserve('ROUTING')).resolves.toBeUndefined();
  });

  it('allows exactly one concurrent reconciliation and atomically preserves all four budgets with audit', async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 3 }, () => reconcileGoogleMonthlyBudget(prisma, evidence())));
    expect(attempts.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.deliveryProviderUsage.count({ where: { provider: 'google-budget-v1', usageDate } })).toBe(4);
    expect(await prisma.auditLog.count({ where: { action: 'GOOGLE_MONTHLY_BUDGET_RECONCILED' } })).toBe(1);
  });

  it('rolls back every new budget when audit persistence fails', async () => {
    const faulty = {
      $transaction: (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => prisma.$transaction(async tx => run(new Proxy(tx, {
        get(target, field) {
          if (field === 'auditLog') return { create: async () => { throw new Error('synthetic audit persistence failure'); } };
          return Reflect.get(target, field);
        },
      }))),
    } as unknown as PrismaService;
    await expect(reconcileGoogleMonthlyBudget(faulty, evidence())).rejects.toThrow('synthetic audit persistence failure');
    expect(await prisma.deliveryProviderUsage.count({ where: { provider: 'google-budget-v1' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'GOOGLE_MONTHLY_BUDGET_RECONCILED' } })).toBe(0);
  });

  it('never refunds failed, unknown or malformed provider responses', async () => {
    await reconcileGoogleMonthlyBudget(prisma, evidence({ PLACES_SEARCH: 3998 }));
    const budget = new GoogleRequestBudgetService(prisma);
    const fetch = jest.fn().mockResolvedValueOnce(new Response('{}', { status: 403 }))
      .mockRejectedValueOnce(new Error('unknown network outcome'));
    global.fetch = fetch;
    const request = () => fetchJsonWithTimeout('google', 'https://places.googleapis.com/v1/places:searchText', 100,
      'GEOCODING_UNAVAILABLE', { method: 'POST', headers: { 'X-Goog-FieldMask': 'places.id,places.displayName' } }, sku => budget.reserve(sku));
    await expect(request()).rejects.toMatchObject({ warning: 'GEOCODING_UNAVAILABLE' });
    await expect(request()).rejects.toMatchObject({ warning: 'GEOCODING_UNAVAILABLE' });
    await expect(request()).rejects.toMatchObject({ warning: 'PROVIDER_QUOTA_HARD_LIMIT' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await prisma.deliveryProviderUsage.findUniqueOrThrow({ where: {
      provider_endpoint_usageDate: { provider: 'google-budget-v1', endpoint: 'PLACES_SEARCH', usageDate },
    } })).toMatchObject({ requestCount: 4000 });
  });

  it('rejects corrupted or unverified rows without increments', async () => {
    await reconcileGoogleMonthlyBudget(prisma, evidence());
    const where = { provider_endpoint_usageDate: { provider: 'google-budget-v1', endpoint: 'ROUTING', usageDate } };
    await prisma.deliveryProviderUsage.update({ where, data: { requestCount: -1 } });
    await expect(new GoogleRequestBudgetService(prisma).reserve('ROUTING')).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    await prisma.deliveryProviderUsage.update({ where, data: { requestCount: 0, lastStatus: 'UNVERIFIED' } });
    await expect(new GoogleRequestBudgetService(prisma).reserve('ROUTING')).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(await prisma.deliveryProviderUsage.findUniqueOrThrow({ where })).toMatchObject({ requestCount: 0 });
  });

  it('recovers by raising reconciled usage only, never replenishing existing counters', async () => {
    await reconcileGoogleMonthlyBudget(prisma, evidence({ GEOCODING: 500 }));
    const initial = evidence({ GEOCODING: 10, ROUTING: 50 });
    const result = await reconcileGoogleMonthlyBudget(prisma, { ...initial, mode: 'RAISE_ONLY' });
    expect(result.baselineUsage.GEOCODING).toBe(500);
    expect(result.baselineUsage.ROUTING).toBe(50);
    const higher = evidence({ GEOCODING: 8000 });
    await reconcileGoogleMonthlyBudget(prisma, { ...higher, mode: 'RAISE_ONLY' });
    await expect(new GoogleRequestBudgetService(prisma).reserve('GEOCODING')).rejects.toMatchObject({ warning: 'PROVIDER_QUOTA_HARD_LIMIT' });
  });

  it('does not reuse another month and uses Pacific calendar boundaries including DST', async () => {
    const previous = new Date(Date.UTC(usageDate.getUTCFullYear(), usageDate.getUTCMonth() - 1, 1));
    await prisma.deliveryProviderUsage.create({ data: { provider: 'google-budget-v1', endpoint: 'ROUTING',
      usageDate: previous, requestCount: 7999, lastStatus: 'BUDGET_RECONCILED' } });
    await expect(new GoogleRequestBudgetService(prisma).reserve('ROUTING')).rejects.toMatchObject({ warning: 'PROVIDER_USAGE_UNAVAILABLE' });
    expect(await prisma.deliveryProviderUsage.count({ where: { provider: 'google-budget-v1', usageDate } })).toBe(0);
    const months = await prisma.$queryRaw<Array<{ month: string }>>`
      SELECT to_char(value AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM') AS month
      FROM (VALUES (TIMESTAMPTZ '2026-12-01 07:59:59Z'), (TIMESTAMPTZ '2026-12-01 08:00:00Z'),
        (TIMESTAMPTZ '2026-07-01 06:59:59Z'), (TIMESTAMPTZ '2026-07-01 07:00:00Z'),
        (TIMESTAMPTZ '2027-01-01 07:59:59Z'), (TIMESTAMPTZ '2027-01-01 08:00:00Z')) AS dates(value)
    `;
    expect(months.map(value => value.month)).toEqual(['2026-11', '2026-12', '2026-06', '2026-07', '2026-12', '2027-01']);
  });
});
