# Synthetic production-frontier migration rehearsal (16 → 43)

Run from a clean Git checkout, with Docker, Node.js, Python 3 and the two locally cached pinned images specified in `run.sh`. Supply an existing evidence directory outside the checkout:

```sh
bash infra/testing/migration-16-to-43/run.sh /absolute/path/to/lab-evidence
```

The harness archives the exact committed Prisma source, applies the first 16 migrations to a new temporary PostgreSQL container, inserts explicitly synthetic financial and inventory fixtures, then applies the remaining 27. It verifies all 43 migration checksums, selected financial and inventory row fingerprints, no failed migrations, no unvalidated foreign keys, no fabricated historical inventory-debit links, and repeat-deploy idempotence. It publishes no ports, has no external network, accepts no external database URL, runs no application seed, and removes only its own temporary resources. Evidence is retained outside the repository. The count is intentionally pinned: any future migration frontier requires a reviewed successor harness.

This is **not** a production backup/restore test or deployment approval. It does not reproduce the attested initial-migration file-only checksum discrepancy found in production. A separately authorized, encrypted and independently verified production backup must be restored in isolation and reconciled before a real cutover. No migration SQL is changed by this harness.
