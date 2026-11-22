# Google Maps Monthly Budget Implementation Plan

**Goal:** Block outbound Google Maps requests before they exceed conservative application monthly budgets. Never claim control of external account usage or activate billing/providers.

**Architecture:** Reuse `delivery_provider_usage` for durable, atomic reservations in a separate namespace. Require admission at the common Google HTTP boundary, not only UI or best-effort telemetry. Keep the existing pricing authority and saved fees unchanged.

**Constraints:** No schema/migration, production, real messages/payments, owner credential changes, commits or pushes. Preserve other worktrees and pre-existing edits. Google remains unavailable until its external account gates pass.

## Tasks

- [x] Implement and test PostgreSQL monthly reservation: search/details 4,000 each, geocoding/routes 8,000 each; Pacific US billing month; failures remain consumed; no configurable increase or reset API.
- [x] Test then enforce approved endpoint/field-mask/body classification and mandatory reservation before every Google HTTP fetch, including reverse geocoding and each retry. Missing guard/storage fails closed; cache hits require no new request.
- [x] Wire the guard through existing Places, geocoding and routing adapters and Nest DI. Preserve daily telemetry and non-Google providers. Update positive test fixtures to supply explicit test-only admission rather than weaken assertions.
- [x] Run actual isolated PostgreSQL concurrency, exhaustion, persistence and legacy-usage tests, focused regressions, typecheck/build/lint and independent challenge review. Pin only explicitly reviewed files in preservation guards.
- [x] Document operational limits: aggregate billing-account use, existing untracked usage, database restore/rollback, changing provider terms and required Cloud quotas cannot be controlled by this application alone. Keep the local running source/artifact state explicit.
