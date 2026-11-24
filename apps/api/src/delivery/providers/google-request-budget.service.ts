import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DeliveryProviderError } from './provider-errors';

export type GoogleBudgetSku = 'PLACES_SEARCH' | 'PLACES_DETAILS' | 'GEOCODING' | 'ROUTING';

export const GOOGLE_MONTHLY_BUDGETS = Object.freeze({
  PLACES_SEARCH: 4000,
  PLACES_DETAILS: 4000,
  GEOCODING: 8000,
  ROUTING: 8000,
} as const);

type BudgetResult = { decision: string; request_count: number | null };

@Injectable()
export class GoogleRequestBudgetService {
  constructor(private readonly prisma: PrismaService) {}

  // Await before each HTTP attempt. Failed/aborted requests still consume their reservation.
  async reserve(sku: GoogleBudgetSku): Promise<void> {
    if (typeof sku !== 'string' || !Object.hasOwn(GOOGLE_MONTHLY_BUDGETS, sku)) {
      throw this.unavailable();
    }
    const cap = GOOGLE_MONTHLY_BUDGETS[sku];
    let rows: BudgetResult[];
    try {
      // Reconciliation is offline and explicitly authorized; this path never creates
      // a monthly baseline. One clock snapshot avoids transaction-start month drift.
      rows = await this.prisma.$queryRaw<BudgetResult[]>`
        WITH clock AS MATERIALIZED (
          SELECT clock_timestamp() AS observed_at
        ), pacific AS MATERIALIZED (
          SELECT observed_at, observed_at AT TIME ZONE 'America/Los_Angeles' AS local_now
          FROM clock
        ), period AS MATERIALIZED (
          SELECT observed_at, date_trunc('month', local_now)::date AS month_start,
            local_now >= date_trunc('month', local_now) + INTERVAL '5 minutes'
            AND local_now < date_trunc('month', local_now) + INTERVAL '1 month' - INTERVAL '5 minutes' AS allowed
          FROM pacific
        ), candidate AS MATERIALIZED (
          SELECT usage."id", usage."last_status", usage."request_count"
          FROM "delivery_provider_usage" AS usage, period
          WHERE usage."provider" = ${'google-budget-v1'}
            AND usage."endpoint" = ${sku}
            AND usage."usage_date" = period.month_start
          FOR UPDATE OF usage
        ), reserved AS (
          UPDATE "delivery_provider_usage" AS usage
          SET "request_count" = usage."request_count" + 1,
              "updated_at" = period.observed_at
          FROM candidate, period
          WHERE usage."id" = candidate."id"
            AND usage."last_status" = ${'BUDGET_RECONCILED'}
            AND usage."request_count" >= 0
            AND usage."request_count" < ${cap}
            AND period.allowed
          RETURNING usage."request_count"
        )
        SELECT CASE
          WHEN EXISTS (SELECT 1 FROM reserved) THEN 'RESERVED'
          WHEN period.allowed AND EXISTS (
            SELECT 1 FROM candidate
            WHERE candidate."last_status" = ${'BUDGET_RECONCILED'}
              AND candidate."request_count" >= ${cap}
          ) THEN 'EXHAUSTED'
          ELSE 'UNAVAILABLE'
        END AS decision,
        (SELECT "request_count" FROM reserved) AS request_count
        FROM period
      `;
    } catch {
      // Do not retry: a connection failure can leave the commit outcome unknown.
      throw this.unavailable();
    }

    if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]) {
      throw this.unavailable();
    }
    const { decision, request_count: count } = rows[0];
    if (decision === 'EXHAUSTED' && count === null) {
      throw new DeliveryProviderError('Google monthly request budget exhausted', 'PROVIDER_QUOTA_HARD_LIMIT', 'google');
    }
    if (decision !== 'RESERVED' || typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > cap) {
      throw this.unavailable();
    }
  }

  private unavailable(): DeliveryProviderError {
    return new DeliveryProviderError('Google request budget unavailable', 'PROVIDER_USAGE_UNAVAILABLE', 'google');
  }
}
