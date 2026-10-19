# Phase 8 CRM Workspace Implementation Plan

> **For agentic workers:** This plan is executed in isolated, reviewable frontend waves.

**Goal:** Rebuild the authenticated CRM experience around real CRM APIs using the 2X1 Burger Co visual language.

**Architecture:** Keep CRM state in existing backend services and typed query hooks. Add a CRM overview and route hierarchy that reuses current API contracts, masked identity display and authorization. Use existing Inventario shell, typography, orange/black brand tokens and shared accessible controls.

**Tech Stack:** Next.js App Router, React, TypeScript, TanStack Query, Zod, Tailwind, Playwright.

**Spec:** `.engineering/sofia-production/phases/phase-08/architecture.md`, `route-audit.md`, and `test-plan.md`.

## Global Constraints

- Render real API data, genuine empty/error/loading states, and no sample business records.
- Keep backend authority for CRM identity, consent, permissions and lifecycle transitions.
- Preserve masked identity and existing Zod response validation.
- Keep outbound WhatsApp, auto reply and Bold disabled.
- Keep all work off production and do not add migrations.
- Do not edit the shared AppShell or global tokens in this wave.

## Review Focus

- Partial failures across CRM summary queries remain visible and do not become zero counts.
- Empty collections are distinguished from failed requests.
- Customer identifiers remain masked and all detail links retain their exact ID.
- CRM routes remain protected by the existing authenticated application layout.
- Narrow mobile layouts do not overflow or hide primary customer actions.

### Task 1: CRM overview and customers route

**Files:**
- Modify: `apps/web/src/features/sofia/navigation.ts`
- Modify: `apps/web/src/app/(app)/sofia/crm/page.tsx`
- Create: `apps/web/src/app/(app)/sofia/crm/customers/page.tsx`
- Create: `apps/web/src/features/sofia/crm/CrmOverview.tsx`
- Test: `tests/e2e/ephemeral/operator-console.spec.ts`

**Interfaces:** Consume `useSofiaCrmCustomers`, `useSofiaCrmPipelines`, `useSofiaCrmLeads`, and `useSofiaCrmTasks`; no backend contract changes.

- [x] Add route assertions for overview and customer directory.
- [ ] Run the isolated route test and verify it fails on the current behavior (not yet proven; initial harness attempt was cancelled before Playwright).
- [x] Implement the overview from server pagination totals, with independent query states.
- [x] Add Customers as a dedicated CRM tab and keep `/sofia/crm` as the overview.
- [x] Run web lint, typecheck, build, E2E lint and E2E typecheck. Targeted runtime E2E remains pending.

### Task 2: CRM module coverage

**Files:**
- Extend CRM routes and existing feature views for Leads, Pipelines, Tasks, Follow-ups, Segments, Activity, Recovery and Customer 360.
- Extend targeted Playwright and accessibility workflows.

- [ ] Map each view to an existing typed API contract and state its permission requirements.
- [ ] Complete one route at a time with loading, empty, error, retry and responsive states.
- [ ] Verify no mutation bypasses backend policy or creates an outbound provider side effect.

### Task 3: Integration and review

**Files:**
- Integrate with the shared authenticated navigation after the reserved AppShell branch is reviewed.

- [ ] Reconcile this branch with current main without rewriting active work.
- [ ] Run Phase 8 suites twice and accessibility/security regression.
- [ ] Obtain independent architecture and functional review before PR merge.
