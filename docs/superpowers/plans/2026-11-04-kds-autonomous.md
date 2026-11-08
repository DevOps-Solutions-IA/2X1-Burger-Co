# KDS Autonomous Display Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development. No commit, push, merge or production action.

**Goal:** Upgrade the existing private /TV to an autonomous, readable corporate kitchen display with exact POS labels, waiter identity, automatic FIFO pages and bounded deduplicated arrival audio.

**Architecture:** Reuse OrderTicket, servedAt, existing kitchen queue and SSE. Add a complete bounded snapshot option to the same read endpoint so visual pagination never stitches moving database offsets. Separate visual fragments/pages and audio from operational state; no actions or financial data on TV.

**Tech Stack:** Current Next.js/React/TanStack Query/NestJS/Prisma and Playwright; no new dependencies or schema changes.

**Spec:** Owner-approved proposal and subsequent clarification in this session: SIGUIENTE is a non-clickable label, not a control. Exact table label from POS, plain Mostrador for counter, separate waiter/turn/hour/elapsed fields. Preserve original 2X1 logo, colors and typography; no invented identity.

## Global Constraints

- Worktree /home/wundah/inventario-phase8-crm-v2, branch fix/pos-global-total-adjustment; preserve preceding dirty POS/receipt/recovery overlay.
- No production, provider activation, owner data fixtures, migrations, dependency upgrades, global theme or operational POS/waiter edits.
- Claude reserved delivery pricing and app.critical source remain untouched.
- Audio cannot bypass browser autoplay. Attempt automatically where allowed; expose truthful setup state and one explicit setup activation if required. Do not claim physical audio verification or all-day operation without evidence.
- Preserve financial status and privacy. A waiter display name is operational context explicitly requested; no email, phone, auth or customer identity.

## Review Focus

- Same-total queue replacement during multi-page reads must not omit pending tickets.
- Oversize notes/items must continue across readable visual pages without clipping or infinite layout loops.
- Reconnect/startup/update/StrictMode must not create repeated or historical sounds.
- Revoked permissions hide cached tickets; failed/transient refresh must not leave polling permanently hung.
- Auto rotation must not restart on every clock tick or new SSE event; every fragment receives bounded exposure.

## Ownership

- Lead: existing backend read projection + DTO, frontend queue contracts/query hook, security/recovery fixes, integration, isolated validation and local-only image refresh.
- Display worker: KitchenTvPage.tsx, new kitchen display layout/helpers/style files, kitchen-ui presentation tests and dedicated display tests only.
- Audio worker: new kitchen-arrival/audio hook/controller files and dedicated audio tests only. No shared query side effects.
- Test worker after integration: existing ephemeral KDS E2E and new dedicated KDS acceptance only.

## Task 1: Coherent kitchen facts and labels

- [x] Add failing tests for snapshot completeness and same-total race prevention, exact table label and assigned waiter name only.
- [x] Extend existing DTO with snapshot=complete; return a bounded single consistent read with snapshotComplete=true and total, preserving legacy pages.
- [x] Preserve nullable assignedWaiter {fullName}; no customer/financial expansion.
- [x] Use complete snapshot parser in shared hook, retain legacy parser for compatibility, fail closed over bounds and malformed payload.

## Task 2: Display and automatic visual pages

- [x] Implement corporate logo/header, isolated clock, large exact table/counter title, separate elapsed and hour, turn and waiter metadata.
- [x] SIGUIENTE is static visual queue position, no clickable order state.
- [x] Measure available viewport and content, split long instructions/items into labelled continuation pages, auto advance without manual scroll.
- [x] Preserve ordering and stable position across live updates; no clipping or unreadably shrinking text. No administrative buttons.
- [x] Test short/long notes, 0/1/many tickets and multiple TV resolutions.

## Task 3: Arrival audio

- [x] Pure tests for initial baseline silence, one attempt per new ID, duplicate events, updates, reconnect, failure and bounded state.
- [x] Audio hook mounted only on /TV; short serial sound, generation cancellation, no blind retries or backlog replay.
- [x] Show checking/ready/blocked/unavailable truthfully; explicit setup activation only where browser requires it.
- [x] Document unmanaged browser restrictions, no global autoplay security bypass.

## Task 4: Recovery, privacy and verification

- [x] Bound transient refresh/SSE recovery using existing authority; never bypass expired/revoked sessions. Hide cached data on 401/403.
- [x] Tighten only kitchen projection privacy with regression tests, preserving stored notes.
- [x] Run web tests, API relevant PG suites, lint/typecheck/build, secret/dependency/image scans.
- [x] Run official isolated acceptance with actual API/sessions, TV geometry, sound attempt counters, reconnect and existing paid/unpaid service flows; distinguish synthetic test fixtures from owner data. Final run kdsb5: 41/41 PASS, cleanup 0/0/0.
- [x] Independent review. Rebuild identified local images and refresh local API/Web only after gates pass, preserving all owner data. Local refresh1793831509067 PASS, 92 exact table snapshots unchanged, original PostgreSQL not restarted; anonymous browser smoke PASS. Physical TV/speaker/8-hour soak NOT EXECUTED.
