import { z } from 'zod';
import type { PrismaService } from '../../prisma/prisma.service';
import { GOOGLE_MONTHLY_BUDGETS, type GoogleBudgetSku } from './google-request-budget.service';

const count = z.number().int().min(0).max(2_000_000_000);
const schema = z.object({
  mode: z.enum(['INITIALIZE', 'RAISE_ONLY']).default('INITIALIZE'),
  schemaVersion: z.literal(1), billingMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  verifiedAt: z.iso.datetime(), evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  billingScopeHash: z.string().regex(/^[a-f0-9]{64}$/), exclusiveApplicationUse: z.literal(true),
  source: z.literal('GOOGLE_CLOUD_BILLING_USAGE'),
  usage: z.object({ PLACES_SEARCH: count, PLACES_DETAILS: count, GEOCODING: count, ROUTING: count }).strict(),
}).strict();

export function parseGoogleBudgetReconciliation(input: unknown, now: Date) {
  const result = schema.safeParse(input);
  if (!result.success || !Number.isFinite(now.getTime())) throw new Error('GOOGLE_BUDGET_EVIDENCE_INVALID');
  const age = now.getTime() - Date.parse(result.data.verifiedAt);
  if (age < 0 || age > 24 * 60 * 60 * 1000) throw new Error('GOOGLE_BUDGET_EVIDENCE_EXPIRED');
  return result.data;
}

const legacyEndpoints: Record<GoogleBudgetSku, string> = {
  PLACES_SEARCH: 'places', PLACES_DETAILS: 'place-details', GEOCODING: 'geocoding', ROUTING: 'routing',
};

// Offline operator procedure only. Never exposed by a controller or called at startup.
export async function reconcileGoogleMonthlyBudget(prisma: PrismaService, input: unknown) {
  return prisma.$transaction(async tx => {
    const [clock] = await tx.$queryRaw<Array<{ observed_at: Date; billing_month: string }>>`
      SELECT clock_timestamp() AS observed_at,
        to_char(clock_timestamp() AT TIME ZONE 'America/Los_Angeles', 'YYYY-MM') AS billing_month
    `;
    if (!clock) throw new Error('GOOGLE_BUDGET_CLOCK_UNAVAILABLE');
    const evidence = parseGoogleBudgetReconciliation(input, clock.observed_at);
    if (evidence.billingMonth !== clock.billing_month) throw new Error('GOOGLE_BUDGET_MONTH_MISMATCH');
    const month = new Date(`${evidence.billingMonth}-01T00:00:00Z`);
    const nextMonth = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 2));
    const previous = await tx.$queryRaw<Array<{ endpoint: string; request_count: number }>>`
      SELECT endpoint, request_count FROM delivery_provider_usage
      WHERE provider = ${'google-budget-v1'} AND usage_date = ${`${evidence.billingMonth}-01`}::date
      ORDER BY endpoint FOR UPDATE
    `;
    if (evidence.mode === 'INITIALIZE' && previous.length) {
      throw new Error('GOOGLE_BUDGET_ALREADY_INITIALIZED');
    }
    const previousUsage: Partial<Record<GoogleBudgetSku, number>> = {};
    for (const row of previous) {
      if (!Object.hasOwn(GOOGLE_MONTHLY_BUDGETS, row.endpoint) || !Number.isInteger(row.request_count) || row.request_count < 0) {
        throw new Error('GOOGLE_BUDGET_EXISTING_USAGE_INVALID');
      }
      previousUsage[row.endpoint as GoogleBudgetSku] = row.request_count;
    }
    if (evidence.mode === 'RAISE_ONLY' && previous.length !== 4) throw new Error('GOOGLE_BUDGET_COMPLETE_BASELINE_REQUIRED');
    const baselines = {} as Record<GoogleBudgetSku, number>;
    for (const sku of Object.keys(GOOGLE_MONTHLY_BUDGETS) as GoogleBudgetSku[]) {
      const known = await tx.deliveryProviderUsage.aggregate({
        where: { provider: 'google', endpoint: legacyEndpoints[sku], usageDate: { gte: month, lt: nextMonth } },
        _sum: { requestCount: true },
      });
      const legacy = known._sum.requestCount ?? 0;
      if (!Number.isSafeInteger(legacy) || legacy < 0) throw new Error('GOOGLE_BUDGET_LEGACY_USAGE_INVALID');
      baselines[sku] = Math.max(evidence.usage[sku], legacy, previousUsage[sku] ?? 0);
    }
    if (evidence.mode === 'INITIALIZE') {
      await tx.deliveryProviderUsage.createMany({ data: (Object.keys(baselines) as GoogleBudgetSku[]).map(sku => ({
        provider: 'google-budget-v1', endpoint: sku, usageDate: month, requestCount: baselines[sku],
        lastStatus: 'BUDGET_RECONCILED',
      })) });
    } else {
      for (const sku of Object.keys(baselines) as GoogleBudgetSku[]) {
        await tx.deliveryProviderUsage.update({ where: {
          provider_endpoint_usageDate: { provider: 'google-budget-v1', endpoint: sku, usageDate: month },
        }, data: { requestCount: baselines[sku], lastStatus: 'BUDGET_RECONCILED' } });
      }
    }
    await tx.auditLog.create({ data: {
      action: 'GOOGLE_MONTHLY_BUDGET_RECONCILED', module: 'DELIVERY', entity: 'GoogleMonthlyBudget',
      entityId: evidence.billingMonth, actorType: 'SYSTEM', actorRole: 'OFFLINE_OPERATOR',
      source: 'offline-google-budget-reconciliation', reasonCode: 'EXTERNAL_USAGE_VERIFIED',
      metadata: { policyVersion: '2026-11-09-v1', billingMonth: evidence.billingMonth,
        billingScopeHash: evidence.billingScopeHash, evidenceSha256: evidence.evidenceSha256,
        verifiedAt: evidence.verifiedAt, mode: evidence.mode, previousUsage, baselineUsage: baselines, limits: GOOGLE_MONTHLY_BUDGETS },
    } });
    return { billingMonth: evidence.billingMonth, baselineUsage: baselines, limits: GOOGLE_MONTHLY_BUDGETS };
  });
}
