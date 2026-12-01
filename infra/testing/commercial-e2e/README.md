# Exact commercial E2E laboratory replay

The 45-file plan is pinned to the tests certified at `298f3be2ff0de1f3ba5ff993f68a82a302cbbba3` (121 passed, zero failures, skips or flaky tests, 2026-12-01). Original successful executor SHA-256: `422e70c754232708bca4804c12b57ab095272355d7c921c1ab5704b33e3b578a`.

Run on the authorized local Docker host from a clean checkout with the required locally cached QA image, exact API and web test images, and existing 3301 containers available for read-only before/after identity checks:

```sh
bash infra/testing/commercial-e2e/run.sh /absolute/path/to/artifact-record.json /absolute/path/to/existing/evidence-directory
```

The artifact source must match the checkout except for this runner directory, and every test file must match the committed plan. Changes to the application, fixture contract, dependencies, schema or tests require appropriately rebuilt artifacts and a reviewed successor plan. The runner creates its own unique internal network and disposable databases, both legacy and worker templates, with nonempty matching run markers. It archives tests from Git, checks all 43 migration hashes for each profile and records per-case logs, database metadata and result summaries. It never accepts an external database URL, production artifacts or real messaging activation. It retains only its own scoped resources until cleanup. Credentials embedded in the replay are synthetic fixture values only; runtime database and JWT secrets are generated per execution. The existing Docker image references and local 3301 container names are deliberate laboratory prerequisites. Evidence remains outside the repository.

The prior successful exact application certification is evidence for the original runner. The versioned entrypoint adapts only invocation, plan identity, collision checks and per-case evidence placement; it must also be executed successfully before claiming the new entrypoint is runtime-certified. This is not physical WhatsApp acceptance, a real production restore, or authorization to deploy.
