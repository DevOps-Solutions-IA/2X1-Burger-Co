# Operational receipts and delivery implementation plan

> **For agentic workers:** Use subagent-driven-development with disjoint write ownership. No commit, publish or merge until local validation and owner review of the running version.

**Goal:** Apply the owner's operational corrections without replacing canonical orders, delivery, financial or messaging authorities.

**Architecture:** Extend existing receipt renderers and read models; reuse canonical POS paid-order serving and delivery mutations. Preserve current corporate identity and all previous uncommitted local fixes. Real provider activation is a separate verified physical gate, not an admin toggle.

**Tech Stack:** Next.js, NestJS, Prisma, PostgreSQL, PDFKit, node:test, Jest, Playwright.

**Spec:** Owner request of 2026-11-05: remove separate paid-serving POS box; include server/cashier in receipt header; align delivery with waiter interface; format manual cash amounts; simplify closing PDF and include observations; investigate QR and governed document sending.

## Global Constraints

- Worktree `/home/wundah/inventario-phase8-crm-v2`, branch `fix/pos-global-total-adjustment`; preserve existing dirty overlay and all owner files.
- No production, migrations, financial data repair, synthetic owner data, destructive cleanup or provider effects.
- Existing local database remains 41/41; keep all runtime safety flags OFF during implementation.
- Claude-reserved pricing engine/tests/provider tests and `app.critical.spec.ts` remain untouched.
- Do not claim an uninstalled build or unbound WhatsApp account is active.
- Preserve item prices, persisted fees, independent serving/payment states, PII/RBAC and idempotency.

## Ownership

| Owner | Write scope |
| --- | --- |
| Lead | Receipt operator projection, thermal renderer and service wiring; integration/report/build helpers |
| POS reviewer | POS list/paid details and dedicated POS tests; root POS page stays lead-only |
| Cash agent | Cash page, cash-only helpers/tests; no backend or PDF renderer |
| Delivery agent | Delivery-specific layout/page/helpers/tests; no global client/theme or backend |
| PDF agent | New pure closing report renderer/tests; lead serializes reports-service integration |
| WhatsApp auditor | Read-only gateway/binding/document chain analysis; no activation |

## Review Focus

- Never attribute a historical waiter sale to the current session or silently fabricate missing staff names.
- Preserve exact money when inserting thousands separators: `20000` becomes `20.000`, not `200.000`.
- Paid serving remains read-only and cannot submit checkout, edit items or duplicate payment.
- Delivery errors and stale/auth-lost data must not permit actions; never add the persisted delivery fee twice.
- Closing PDF must retain reconciliation essentials, scoped cost visibility and exact closing observations without dumping suppliers/PII.
- Unknown WhatsApp results never trigger blind retry; binding and send consent need real evidence.

## Tasks

### 1. Remove redundant POS presentation
- [x] Verify source no longer mounts paid-pending box; keep integrated selectable paid tickets and existing SERVIDA.
- [x] Run dedicated POS source/behavior regressions; no owner cashier/payment mutation from validation.

### 2. Receipt staff identity
- [x] Add renderer and actor-resolution tests (DINE_IN waiter vs cashier, missing identity, malicious text).
- [x] Read narrow staff relations for ticket creator and sale creator; no credential projection.
- [x] Render staff name in first metadata block, preserving thermal black/white design and all financial fields.
- [x] Verify existing delivery/sale receipt regressions.

### 3. Cash amount entry
- [x] Reuse existing COP parser/formatter and preserve manual movement validation.
- [x] Test typing, paste, empty/invalid input and unchanged request amount.

### 4. Delivery work surface
- [x] Audit available endpoints and waiter presentation before implementation.
- [x] Adapt existing delivery-only surface using existing identity and canonical actions.
- [x] Test address/contact/items/permissions/loading/error and delivered flow; no duplicate state engine.

### 5. Closing PDF
- [x] Audit existing closure payload and persisted observations; preserve summary/financial authority.
- [x] Add pure compact renderer with corporate logo/colors, actual product quantities, closing notes and safe pagination.
- [x] Lead wires existing operational/daily/session PDF paths; keep routes, read permissions and historical evidence intact.
- [x] Test long notes/items, no suppliers/credential leakage, accounting values and branding.

### 6. WhatsApp readiness
- [x] Trace existing QR and document send routes; report exact external gates and any missing canonical transport.
- [ ] Implement only safe prerequisites where existing architecture supports them; do not enable legacy direct-send bypasses.

Blocked: physical binding/custody not demonstrated, canonical document transport
and governed group policy missing. See current `WHATSAPP_GATES.md`. No activation.

### 7. Integrated validation and local release
- [x] Frozen install, Prisma validation without schema changes, lint/typechecks/build, focused/unit/integration tests, audit and secret scan.
- [x] Fresh exact-image build/scan and isolated E2E using bounded disk guards.
- [x] Guarded local app refresh only with stable all-table baseline; no weakening preservation checks or changing owner data.
- [x] Running browser verification and owner URLs; explicitly enumerate incomplete provider/binding gates.
- [ ] Publish to GitHub only after validated owner-approved local version, with honest exact-SHA CI status.
