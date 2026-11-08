# Kitchen TV and Served Action Implementation Plan

**Goal:** Reuse OrderTicket and its kitchen queue for a private TV and an audited SERVIDA action in waiter/POS, independent of payment.

**Architecture:** Existing kitchen/queue gets an optional TV projection (no PII, money or provider bindings), filtered by pending service evidence. Add MARK_SERVED to the existing kitchen-transition authority, not generic PATCH or waiter-sync; unpaid tickets become SERVED, paid tickets retain PAID, all get servedAt and revision increment atomically. Existing START_PREPARATION/MARK_READY contracts remain for compatibility; no new intermediate states in the requested UI.

**Tech Stack:** NestJS/Prisma/PostgreSQL, Next.js, existing auth, TanStack Query, SSE and existing UI primitives.

**Spec:** Owner definitive rules in this session: waiter DINE_IN; cashier COUNTER/TAKEAWAY/DELIVERY; unpaid or paid; disappear only from TV, preserve financial/stock/cash/history. No production, commit, push, dependency changes or migrations.

## Ownership and constraints

- Lead: orders service/controller/DTO, POS wiring, tests and local artifacts.
- TV worker: new `features/kitchen/` read model/shared action and standalone protected `(kitchen)/TV` route only.
- Waiter worker: waiter page only; use shared served action with exact current revision and existing owner/table permissions.
- Preserve previous uncommitted adjustment/receipt/recovery work. Foreign reserved app.critical and delivery pricing files are not edited.
- Preserve financial status PAID, sale/payment data, product snapshots, all totals and history. Cancellation never appears in TV. Read-only TV does not send operational commands.
- Existing paid-but-unserved historical tickets are not silently marked served; any initial backlog must remain honest. No bulk rewrite or timestamp backfill.

## Review focus

- Paid-before-pickup tickets remain in TV and serving does not reverse payment.
- Double click, stale revision and concurrent checkout/serve have one safe outcome under shared row lock.
- Waiter may serve only their assigned authorized DINE_IN table; no other type/table or legacy kitchen action.
- TV is authenticated, without shell/admin/customer/financial content, with bounded reconnect/polling, all pages and explicit stale/error signal.
- Serve changes no item data, money, stock or cash. Item editing/recovery must not silently become another SERVIDA action.

## Tasks

- [x] Record baseline working-source hashes and inspect active foreign ownership before writes.
- [x] Write failing PostgreSQL/HTTP tests for MARK_SERVED across four order types, paid/unpaid, privacy, duplicate/stale/concurrent requests, assignment and no financial changes.
- [x] Implement action in existing DTO/controller/service under row lock + expectedRevision, audit and realtime. Serve returns a minimal result; preserve existing kitchen actions and guards.
- [x] Add `view=tv` to kitchen/queue, no second queue; reuse filters/FIFO/pagination. TV includes OPEN/IN_PREPARATION/PAYMENT_PENDING/PAID with servedAt null; excludes legacy SERVED/CANCELLED. Include table label, item notes and modifier snapshots only.
- [x] Add shared frontend ServeOrderButton and read-only TV route, SSE invalidation and polling fallback. No navigation/global theme changes.
- [x] Wire SERVIDA beside existing waiter/POS save controls without saving/replacing cart items. TV/read model preserves paid-but-unserved orders for POS service action.
- [x] Run typecheck/lint/build and relevant backend regressions. Update only obsolete tests of intentionally changed behavior; preserve security/functional coverage.
- [x] Add official ephemeral browser acceptance for four flows and paid/unpaid independence; no owner data used for tests.
- [x] Independent challenge review, financial safety/assignment/concurrency/privacy, fix tested defects.
- [x] Build/scan exact local images, refresh only local Web/API after isolated acceptance, preserve DB; verify localhost TV and existing operational routes. No production or activation.

## Audit update / decisions

The earlier audit is superseded only on delivery semantics: SERVIDA is explicitly authorized for DELIVERY at kitchen handover, not proof of rider DELIVERED. It must not change deliveryWorkflowStatus. Serving leaves the record in Caja/history; normal checkout remains available for an unpaid SERVED ticket. PAID remains financial truth. `servedAt` is existing evidence, not an independent queue engine. Reopening a previously served paid ticket must not automatically cause re-preparation merely because its financial status becomes OPEN.

2026-11-04 verification update: A4 official E2E 36/36 PASS (all four types, paid/unpaid), isolated 40/40 migration frontier and complete cleanup. API/Web image scans HIGH=0, CRITICAL=0. No new image applied to owner runtime: explicit historical launch-boundary decision remains pending. A prior broad Jest/Chromium run hit ENOSPC; preserve failures and rerun with isolated RAM-backed test caches/storage, never bypass tests or delete owner evidence.

Final verification: A6 repeats 36/36 browser PASS on source fingerprint `a88731bdc8524143ad2d18ce05f636385916fad1c368d725ce340663112d8fad`, including automatic-note privacy cleanup. Exact API/Web images scanned independently: zero HIGH/CRITICAL. Latest-source backend 36 suites/376 tests, critical integration 94, frontend 188, typechecks and lint PASS (API retains three pre-existing warnings). Official ephemeral cleanup reports zero containers/volumes/networks. Owner runtime is deliberately unchanged; local launch remains pending historical cutover decision, not technical test completion. No commit, push, migration, production access or activation.

Subsequent local launch: exact images installed without a historical cutoff or settings write. The full default query remains honest; any later exclusion still needs an explicit owner decision. All 92 tables retained identical counts/hashes; PostgreSQL was not restarted. `/TV` and `/waiter` return 200. Anonymous browser smoke confirms route/auth boundary and shipped MARK_SERVED code, not an owner-authenticated acceptance. An initial safe rollback exposed unordered UNION ALL snapshot comparison; the local-only comparator was fixed with 11 passing tests and the second refresh passed. See kitchen report `PUESTA_EN_MARCHA_LOCAL.md`. No runtime source changes, migrations, production access or activation.
