# KDS Dense Corporate Board Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development. No commit, push, merge, production action or migration.

**Goal:** Replace the rejected one-row TV with an adaptive equal-card board, up to 12 visible FIFO orders, matching Caja and using Bogota 12-hour time.

**Architecture:** Preserve the complete authorized kitchen snapshot, SSE/polling, audio, OrderTicket and SERVIDA. Only the first viewport-capacity orders are displayed; later orders enter when preceding orders leave. Each visible order has one equal-sized card; long content advances inside it without changing the fixed header or losing source text. No whole-board page rotation.

**Tech Stack:** Existing React/Next.js, CSS Modules/Grid, ResizeObserver and native Web Animations API. No dependencies.

**Spec:** Owner approved 12 maximum, large cards for few orders, no further shrinking after capacity, existing Caja visual identity, clean copy, exact labels, leader/next and movement on SERVIDA. Previously approved complete notes and startup/recovery sound behavior remain binding.

## Global Constraints

- Same isolated worktree/dirty preceding financial-receipt overlay; preserve all other worktrees.
- Backend, Prisma, migrations, payment/stock/cash mutations and global design files unchanged by this increment.
- Local API/Web refresh only after exact images pass isolated acceptance; original PostgreSQL/data unchanged.
- Reuse Caja stone borders, white surfaces, soft elevation, existing brand orange/yellow/ink and fonts; no invented colors or identity.
- 12 is a maximum, not a promise to make 12 unreadably small on a low-resolution screen. Minimum card width320 and height260 logical pixels; scale2 on4K,1 on720/1080. Reduce capacity on smaller viewports rather than hiding text or zooming out.
- Layout preferences for1..12: 1x1,2x1,3x1,2x2,3x2,3x2,4x2,4x2,3x3,4x3,4x3,4x3, constrained to safe viewport dimensions.
- Extra queue orders remain in canonical data; show a compact remaining count, no silent deletion/cutoff. Historical backlog unchanged.
- Audio implementation and query/auth contracts unchanged. Motion honors reduced-motion and must not block queue updates.

## Ownership And Interfaces

- Lead: new `kitchen-board.ts`, `useKitchenDisplay.ts`, `useKitchenBoardMotion.ts`, `kitchen-display.ts` time formatter, pure/animation tests, build/acceptance/local refresh.
- Visual worker: `KitchenTvDisplay.tsx`, `KitchenTvPage.tsx`, `kitchen-display.module.css`, `kitchen-ui.test.mjs` only.
- Acceptance worker: `tests/e2e/ephemeral/kitchen-tv-served.spec.ts` only; preserve auth/privacy/paid-unpaid SERVIDA/audio/recovery assertions; replace obsolete global-rotation geometry with equal-card density/internal-content evidence.
- Shared hook returns `{cards, columns, rows, capacity, waitingCount, viewportRef, measurementRef, ready, error}`. Each card `{order, position, fragments:KitchenFragment[]}`. Each fragment retains original source IDs/offsets/context. Render testid `kitchen-page` as fixed board with data-columns/data-rows/data-capacity/data-waiting and each `kitchen-ticket` with data-order-id/data-position/data-part/data-parts. Visible source blocks/context retain existing testids/data attributes.
- Measurement DOM retains data-measure header/title/reference/waiter/turn/block/part/badge/created/elapsed. Hook measures only first capacity orders at uniform grid cell dimensions. Its CSS has `--kds-unit`, `.viewport` font20*unit, gap12*unit, card border/body/pager reserve accounted explicitly.
- `useKitchenBoardMotion(ref, ids)` is lead-owned. Visual worker passes actual board `ref` and visible ordered IDs. No measured nodes/ghost cards are kitchen tickets.
- Header labels `Cocina`, pending count, meaningful connection/audio status, logo and clock only; no generic slogans or instruction paragraphs in healthy state. Safety/error/setup messages remain truthful.

## Review Focus

- 2 vs12 vs13 orders: full equal cards, first12 only, FIFO compaction when first is served.
- Long multi-item notes: one order per card, all source ranges reconstructed over automatic internal parts; product context repeated.
- Same12 IDs with clock/poll updates: no layout/motion restart or swapped leader; changed content must remeasure.
- 720/1080/4K, very narrow/short screens: no overflow or unreadably shrinking fonts; explicit unsupported geometry error.
- Revoked auth/recovery/startup/duplicate SSE/audio behavior must remain as previously proven.

## Task 1: Density And Readable Per-Card Content

- [ ] Add failing tests for adaptive layout1/2/4/6/12, cap12 on13+, small viewport lower capacity, invalid geometry, FIFO and input immutability.
- [ ] Implement pure geometry and hook using existing lossless paginator independently per visible order; uniform measured card height, no whole-board rotation.
- [ ] Bogota 12-hour formatter tests morning/noon/midnight independent of host timezone.

## Task 2: Corporate Visuals And Meaningful Motion

- [ ] Rewrite scoped TV CSS/components using Caja surfaces, responsive card grid, clean header and fixed card metadata.
- [ ] Automatic internal part selection per card, stable across snapshots, no clipped notes. Preserve source IDs/context and all privacy/auth assertions.
- [ ] Animate only actual queue identity changes via transform/opacity; leader/next non-clickable, same card dimensions, no constant flashing.

## Task 3: Acceptance And Local Installation

- [ ] Run full web tests, lint/typecheck API/Web/E2E and diff guard; independent scoped review.
- [ ] Build exact local images, scan/SBOM, official isolated acceptance with genuine API/browser and controlled fixtures.
- [ ] Inspect captured 2/12/overflow layouts and 720/1080/4K. Preserve all previous financial/security/audio/recovery scenarios.
- [ ] Refresh local API/Web with successful exact-image gate, compare92 table counts/hashes, keep originalPG, smoke/flags/version checks.
- [ ] Report actual results, URLs and physical-TV/speaker/long-soak limitations. No commit/production.
