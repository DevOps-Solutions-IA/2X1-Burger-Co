# POS global adjustment implementation plan

**Goal:** Preserve item prices and represent the desired final total as a separate charge or discount, using the existing POS design.

**Architecture:** OrderTicket remains authoritative for the open bill. Persist manualCharge and discount separately; Sale receives the same snapshot at checkout. Existing AuditLog records adjustment changes transactionally. Historical rows and migrations are immutable.

**Authorization:** Owner authorized additive migration 40, rehearsal and application to the local database only. No production, provider activation, historical repair, dependency upgrades or shared-worktree edits.

## Contracts and ownership

- Lead: Prisma schema/migration 40; Orders/Sales DTOs and services; calculator/policy; PostgreSQL integration and local application.
- Frontend worker: POS page, helpers/types, cart panel, checkout hook, focused frontend tests only. Keep original item unitPrice. PUT items accepts `desiredTotal?: number | null`, `expectedRevision?: number`, `adjustmentRequestId?: string`. A supplied desiredTotal requires revision and unique request identity; null clears the adjustment. Returned orders contain manualCharge and discount. Existing summary design only.
- Receipt/report worker: thermal receipt, delivery receipt renderer, reports service, cash-register adjustment count and focused tests only. Sale subtotal includes charge before discount; total already includes everything. Never add charge twice. Do not edit Sales/Orders services.

## Review focus

- Retry/concurrent save and checkout must not overwrite a newer total or charge stock twice.
- Legacy Sale.discount may describe already-discounted item snapshots; preserve old semantics without applying the discount twice.
- Delivery fee remains frozen, included exactly once and not recalculated from location.
- Adjustment-only changes must not disappear in the item-identical no-op branch.
- Closed orders, waiters and canonical-payment-bound orders cannot acquire unauthorized adjustments.

## Tasks

- [x] Add failing calculator and server/frontend regression tests: 35,000 to 68,000; 68,000 to 60,000; clearing; cents; invalid negative/overprecision; unchanged prices.
- [x] Add exactly three Decimal(12,2) default-zero columns in migration 40; no UPDATE/backfill. Generate and validate Prisma.
- [x] Compute adjustment on the server, atomically with items and revision, retaining audit evidence and safe replay. Preserve it through item and metadata updates.
- [x] Pass the persisted adjustment into the existing sale transaction. Lock/revalidate the order at checkout. Preserve legacy direct-sale semantics and conversion/reopen compatibility.
- [x] Replace both frontend redistribution paths with unchanged-price payloads and explicit desired totals. Reload explicit fields, show existing-style charge/discount lines.
- [x] Carry the financial breakdown into browser/PDF receipts and reports without altering delivery pricing or duplicating totals.
- [x] Run fresh PostgreSQL and local-clone migration rehearsal, row/evidence reconciliation, adjustment persistence/checkout/RBAC/race tests, relevant regression suites, frozen install, lint/typecheck/build/audit/secret scan.
- [x] Independently review financial correctness and concurrency; fix findings.
- [x] Back up the owner local database, apply only migration 40 locally after rehearsal, update the local app safely and verify health/readiness. Preserve the historical 200,000 order byte-for-byte.

## Verified local result

See `.engineering/reports/pos-global-total-adjustment-2026-11-01/RESULTADO-ACTUAL.md` for exact artifacts, test evidence, local-only migration results and outstanding GitHub authorization. A checked local implementation task is not a claim of remote CI, commit, merge or production readiness.

No completion claim until executable checks pass. No GitHub merge or production action is part of this plan.
