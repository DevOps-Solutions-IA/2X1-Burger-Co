// Strict, append-only approval of a quota-independent CI transport amendment.
// No application, commercial data, production or real-message behavior is approved here.
import { createHash } from 'node:crypto';
import { inspectCiRunnerAmendedRelease } from './owner-parity.phase5-runner.mjs';
const SOURCE_COMMIT = '79d59ee358dfccd1f786d9100ea779f96a4b7155';
const PARENT_APPROVAL_SHA = '92abd59a08bbb8ec1462ac195fec576be77c795cfc62efbf1903f7a9c249931b';
const PARENT_WORKFLOW_SHA = '89d89ca655597a55f3b61fd4483a52014728984da18538c3fe877392115ee1df';
const PATH = '.github/workflows/ci.yml';
const HASH = /^[a-f0-9]{64}$/;
const EVIDENCE = ['CI_45217161332_QUALITY_44_STEPS_PASS','CI_45217161332_ARTIFACT_STORAGE_QUOTA','GITHUB_ACTIONS_ARTIFACT_COUNT_ZERO','CROSS_JOB_DIGEST_AND_YAML_LOCAL_PASS'];
const REVERSE_EDITS = [{"current":"      - name: Quota-independent candidate identity and private per-run secret contracts\n        run: node --test infra/release/cross-job-candidate.test.mjs infra/release/derive-preprod-ci-secret.test.mjs\n      - name: Generate CycloneDX SBOM\n","previous":"      - name: Generate CycloneDX SBOM\n","count":1},{"current":"RELEASE_REPRODUCIBILITY_SECRET=\"$(node infra/release/derive-preprod-ci-secret.mjs)\"","previous":"RELEASE_REPRODUCIBILITY_SECRET=\"$(openssl rand -hex 32)\"","count":4},{"current":"  canary-rollback:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 120\n    env:\n      CI_REPRODUCIBILITY_SEED: ${{ secrets.PREPROD_CI_REPRODUCIBILITY_SEED }}\n    steps:","previous":"  canary-rollback:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 120\n    steps:","count":1},{"current":"  recovery-drill:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 100\n    env:\n      CI_REPRODUCIBILITY_SEED: ${{ secrets.PREPROD_CI_REPRODUCIBILITY_SEED }}\n    steps:","previous":"  recovery-drill:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 100\n    steps:","count":1},{"current":"  ephemeral-e2e:\n    needs: [quality, artifact]\n    runs-on: ubuntu-24.04\n    timeout-minutes: 100\n    env:\n      CI_REPRODUCIBILITY_SEED: ${{ secrets.PREPROD_CI_REPRODUCIBILITY_SEED }}\n    steps:","previous":"  ephemeral-e2e:\n    needs: [quality, artifact]\n    runs-on: ubuntu-24.04\n    timeout-minutes: 100\n    steps:","count":1},{"current":"  artifact:\n    needs: quality\n    outputs:\n      candidate_sha256: ${{ steps.candidate_identity.outputs.candidate_sha256 }}\n    runs-on: ubuntu-latest\n    timeout-minutes: 60\n    env:\n      CI_REPRODUCIBILITY_SEED: ${{ secrets.PREPROD_CI_REPRODUCIBILITY_SEED }}\n    steps:","previous":"  artifact:\n    needs: quality\n    outputs:\n      candidate_sha256: ${{ steps.candidate_identity.outputs.candidate_sha256 }}\n    runs-on: ubuntu-latest\n    timeout-minutes: 60\n    steps:","count":1},{"current":"      - name: Check quality SBOM and retain digest in signed workflow logs\n        if: always()\n        run: |\n          test -s .release/sbom.cdx.json\n          echo \"Quality SBOM for ${GITHUB_SHA}\" >> \"$GITHUB_STEP_SUMMARY\"\n          sha256sum .release/sbom.cdx.json | tee -a \"$GITHUB_STEP_SUMMARY\"\n\n","previous":"      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        if: always()\n        with:\n          name: ci-evidence-${{ github.sha }}\n          path: |\n            .release/sbom.cdx.json\n            apps/api/coverage\n          if-no-files-found: ignore\n          retention-days: 14\n","count":1},{"current":"  artifact:\n    needs: quality\n    outputs:\n      candidate_sha256: ${{ steps.candidate_identity.outputs.candidate_sha256 }}\n    runs-on:","previous":"  artifact:\n    needs: quality\n    runs-on:","count":1},{"current":"      - name: Verify saved images and export compact cross-job candidate identity\n        id: candidate_identity\n        run: |\n          RECORD=\"$(find \"${{ runner.temp }}/release-artifacts\" -name artifact-record.json -type f -print -quit)\"\n          test -s \"$RECORD\"\n          bash infra/release/load-artifacts.sh \"$RECORD\"\n          node infra/release/cross-job-candidate.mjs emit \"$RECORD\" \"${{ github.sha }}\" | tee -a \"$GITHUB_OUTPUT\"\n\n","previous":"      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        with:\n          name: release-metadata-${{ github.sha }}\n          path: ${{ runner.temp }}/release-artifacts\n          compression-level: 0\n          # Large image bundles are needed only by downstream jobs in this run.\n          # Expired bundle recovery: docs/runbooks/ci-artifact-retention.md\n          retention-days: 1\n","count":1},{"current":"      - name: Rebuild exact candidate and verify against upstream runtime attestation\n        env:\n          RELEASE_OUTPUT_DIR: ${{ runner.temp }}/release-artifacts\n          EXPECTED_CANDIDATE_SHA256: ${{ needs.artifact.outputs.candidate_sha256 }}\n        run: |\n          test -n \"$EXPECTED_CANDIDATE_SHA256\"\n          RELEASE_REPRODUCIBILITY_SECRET=\"$(openssl rand -hex 32)\"\n          export RELEASE_REPRODUCIBILITY_SECRET\n          OUTPUT=\"$(./infra/release/build-artifacts.sh \"${{ github.sha }}\")\"\n          RECORD=\"${OUTPUT##*$'\\n'}\"\n          test -s \"$RECORD\"\n          node infra/release/cross-job-candidate.mjs verify \"$RECORD\" \"$EXPECTED_CANDIDATE_SHA256\" \"${{ github.sha }}\"\n          bash infra/release/load-artifacts.sh \"$RECORD\"\n","previous":"      - uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4\n        with:\n          name: release-metadata-${{ github.sha }}\n          path: ${{ runner.temp }}/release-artifacts\n","count":3},{"current":"  ephemeral-e2e:\n    needs: [quality, artifact]\n    runs-on: ubuntu-24.04\n    timeout-minutes: 100","previous":"  ephemeral-e2e:\n    needs: [quality, artifact]\n    runs-on: ubuntu-24.04\n    timeout-minutes: 45","count":1},{"current":"  recovery-drill:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 100","previous":"  recovery-drill:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 60","count":1},{"current":"  canary-rollback:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 120","previous":"  canary-rollback:\n    needs: [quality, artifact]\n    runs-on: ubuntu-latest\n    timeout-minutes: 75","count":1},{"current":"      - name: Assert ephemeral-e2e evidence and record SHA256 hashes in CI logs\n        if: always()\n        run: |\n          DIRECTORY=\".engineering/evidence/phase-2-3/runs\"\n          test -d \"$DIRECTORY\"\n          test \"$(find \"$DIRECTORY\" -type f | wc -l)\" -gt 0\n          find \"$DIRECTORY\" -type f -print0 | sort -z | xargs -0 sha256sum > \"${{ runner.temp }}/ephemeral-e2e.sha256\"\n          echo \"ephemeral-e2e evidence inventory digest\" >> \"$GITHUB_STEP_SUMMARY\"\n          sha256sum \"${{ runner.temp }}/ephemeral-e2e.sha256\" | tee -a \"$GITHUB_STEP_SUMMARY\"\n\n","previous":"      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        if: always()\n        with:\n          name: ephemeral-e2e-evidence-${{ github.sha }}\n          path: .engineering/evidence/phase-2-3/runs\n          if-no-files-found: error\n          retention-days: 14\n","count":1},{"current":"      - name: Assert recovery-drill evidence and record SHA256 hashes in CI logs\n        if: always()\n        run: |\n          DIRECTORY=\".engineering/evidence/phase-2-4/runs\"\n          test -d \"$DIRECTORY\"\n          test \"$(find \"$DIRECTORY\" -type f | wc -l)\" -gt 0\n          find \"$DIRECTORY\" -type f -print0 | sort -z | xargs -0 sha256sum > \"${{ runner.temp }}/recovery-drill.sha256\"\n          echo \"recovery-drill evidence inventory digest\" >> \"$GITHUB_STEP_SUMMARY\"\n          sha256sum \"${{ runner.temp }}/recovery-drill.sha256\" | tee -a \"$GITHUB_STEP_SUMMARY\"\n\n","previous":"      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        if: always()\n        with:\n          name: recovery-drill-evidence-${{ github.sha }}\n          path: .engineering/evidence/phase-2-4/runs\n          if-no-files-found: error\n          retention-days: 14\n","count":1},{"current":"      - name: Require rollback evidence and log its SHA256 checksum\n        if: always()\n        run: |\n          EVIDENCE=\"${{ runner.temp }}/phase7-canary-state/rollback-drill.json\"\n          test -s \"$EVIDENCE\"\n          sha256sum \"$EVIDENCE\" | tee -a \"$GITHUB_STEP_SUMMARY\"\n","previous":"      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        if: always()\n        with:\n          name: canary-rollback-evidence-${{ github.sha }}\n          path: ${{ runner.temp }}/phase7-canary-state/rollback-drill.json\n          if-no-files-found: error\n          retention-days: 14\n","count":1}];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const ensure = value => { if (!value) throw new Error('OWNER_CI_QUOTA_AMENDMENT_INVALID'); };
const keys = value => Object.keys(value).sort().join(',');
export function validateCiQuotaAmendment(runner, quota) {
  ensure(quota && typeof quota === 'object' && !Array.isArray(quota));
  ensure(keys(quota) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(quota.schemaVersion === 1);
  ensure(quota.approvalId === 'preprod-unified-phase5-quota-independent-rebuild-20261123-v1');
  ensure(quota.parentApprovalSha256 === PARENT_APPROVAL_SHA && quota.sourceCommit === SOURCE_COMMIT);
  ensure(Array.isArray(runner?.changes) && runner.changes.length === 1);
  ensure(runner.changes[0].path === PATH && runner.changes[0].approvedSha256 === PARENT_WORKFLOW_SHA);
  ensure(Array.isArray(quota.changes) && quota.changes.length === 1);
  const x = quota.changes[0];
  ensure(x && typeof x === 'object' && !Array.isArray(x));
  ensure(keys(x) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
  ensure(x.path === PATH && x.classification === 'CI_QUOTA_INDEPENDENT_VERIFIED_REBUILDS');
  ensure(x.previousSha256 === PARENT_WORKFLOW_SHA);
  ensure(HASH.test(x.approvedSha256) && x.approvedSha256 !== x.previousSha256);
  ensure(typeof x.reason === 'string' && x.reason.length >= 100 && x.reason.length <= 480);
  ensure(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(x.reason));
  ensure(Array.isArray(x.evidence) && x.evidence.length === EVIDENCE.length);
  ensure(new Set(x.evidence).size === EVIDENCE.length && x.evidence.every(e => EVIDENCE.includes(e)));
  return x;
}
export function restoreRunnerReviewedWorkflow(source) {
  let text = Buffer.from(source).toString('utf8');
  for (const { current, previous, count } of REVERSE_EDITS) {
    ensure(typeof current === 'string' && current.length > 0 && typeof previous === 'string' && previous.length > 0);
    ensure(Number.isInteger(count) && count > 0);
    const chunks = text.split(current);
    ensure(chunks.length === count + 1);
    text = chunks.join(previous);
  }
  const result = Buffer.from(text, 'utf8');
  ensure(sha256(result) === PARENT_WORKFLOW_SHA);
  return result;
}
export function inspectCiQuotaAmendedRelease(
  baseline, release, phase5, financial, conversion, browser, runner, quota, read,
) {
  const approval = validateCiQuotaAmendment(runner, quota);
  const prior = inspectCiRunnerAmendedRelease(baseline, release, phase5, financial, conversion, browser, runner, read);
  const failures = [...prior.failures];
  const stale = failures.filter(item => item.path === PATH && item.code === 'HASH_MISMATCH');
  if (stale.length !== 1 || prior.runnerApproved !== 0) {
    failures.push({ path: PATH, code: 'CI_QUOTA_AMENDMENT_WITHOUT_PREVIOUS_CHANGE' });
    return { ...prior, quotaApproved: 0, failures };
  }
  let current = null;
  try { current = read(PATH); } catch { /* preserve original missing-path failure */ }
  if (!current || sha256(current) !== approval.approvedSha256) {
    return { ...prior, quotaApproved: 0, failures };
  }
  // Reverse all ten exact, bounded CI transport changes and verify the previously approved bytes.
  try { restoreRunnerReviewedWorkflow(current); } catch {
    failures.push({ path: PATH, code: 'CI_QUOTA_SCOPE_WIDENED' });
    return { ...prior, quotaApproved: 0, failures };
  }
  failures.splice(failures.indexOf(stale[0]), 1);
  return { ...prior, quotaApproved: 1, failures };
}