# POS receipts and paid-order recovery

**Goal:** Reuse the owner-approved SOFIA black-and-white thermal receipt in POS and Caja, retain explicit financial adjustments and restore the existing paid-order recovery workflow.

**Architecture:** One server PDF layout based on the existing SOFIA renderer; POS/Caja request the authenticated sale PDF instead of printing a competing HTML design. Delivery commercial/versioning rules stay unchanged. Recovery selects the existing authoritative endpoint according to whether the sale is direct, converted or linked to a normal order.

**Authorization:** Local functional correction only. No production, new migration, historical repair, activation, commit or push. Preserve the already-working migration-40 adjustment and unrelated worktrees.

## Ownership

- Lead: PDF renderer, sale/order PDF mapping, POS wiring, business footer, integration/browser verification and local runtime refresh.
- Recovery agent: Caja recovery UI, pure route-selection helper and focused tests; no backend source edits without integration.
- Preview agent: authenticated PDF-popup helper and its tests only.

## Receipt contract

- Existing SOFIA 58 mm black/white logo/layout, no invented brand identity or fiscal authorization.
- Stored products, frozen delivery, manual charge, manual discount and final total remain separate.
- Preserve legacy discounts already embedded in item prices; never subtract twice.
- Footer address: `Cra 22 # 8A SUR - 04 Local 3`.
- Footer delivery telephone: `3146465414`.
- NIT: `902083395`; email: `2x1bugerco@gmail.com` (exact spelling supplied by owner).
- Thermal printer: future USB-connected PC printer, 80 mm default, 58 mm optional. Browser/OS driver, no silent raw device activation and no fabricated physical verification.
- No customer/provider secrets; no real WhatsApp sending. PDF access remains authenticated and RBAC protected.

## Tasks

- [x] Regression-first PDF tests: charge, discount, cents, legacy discount, logo, black ink, single continuous page, contact footer and non-paid/cancelled truth.
- [x] Reuse the SOFIA layout with a sale-specific document header; preserve default delivery/version behavior and authoritative totals.
- [x] Replace active POS/Caja print paths with the same authenticated PDF endpoint; test popup blocking, auth/error handling and object URL lifecycle.
- [x] Add strict printer configuration and read-only calibration PDF, expose activation/paper/test controls using existing Settings UI. Keep hardware status unverified until a physical device exists.
- [x] Reproduce/fix paid-order recovery UI without bypassing backend cash/stock reversals or RBAC; test ordinary and converted orders, repeat recovery and conflicts.
- [x] Run focused unit/integration/E2E, relevant financial/safety regressions, lint/typecheck/build/audit/secret scan and independent review.
- [x] Build updated local development images, refresh only owned local Web/API, preserve the owner database and verify functional routes.

GitHub publication requires separate authorization; no merge is included.
