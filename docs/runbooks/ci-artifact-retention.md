# CI Artifact Retention And Recovery

Large `release-metadata-<sha>` bundles contain the exact candidate images used by
`ephemeral-e2e`, `recovery-drill` and `canary-rollback`. Their retention is one day
to bound GitHub Actions storage. This does not change artifact contents or checks.

## Retry After Expiration

If a bundle has expired, do not retry only a consumer or only failed jobs: a
previously successful `artifact` job will not necessarily run again. Re-run the
entire CI workflow for the exact candidate SHA, including `quality` and `artifact`.
The new run must rebuild and verify reproducibility before consumers execute.

Use the GitHub Actions **Re-run all jobs** action, not **Re-run failed jobs**.
Verify that `artifact` actually executed and that all required checks completed
successfully for the current PR head before accepting the result.

Never substitute another SHA's artifact, bypass a download failure, mark a
skipped job as passed, or remove a required test to work around storage limits.

Small test/recovery evidence and GHCR publication evidence retain their separate
retention policies. Preserve release/rollback evidence independently before
deleting any historical remote artifacts; validate local archive checksums.

This procedure does not deploy or modify production.
