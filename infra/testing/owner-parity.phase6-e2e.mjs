// Append-only, exact SHA review for the KDS E2E test and the rollback baseline.
// Previous owner, release, financial, browser and runner approvals remain immutable.
import { createHash } from 'node:crypto';
import { inspectCiRunnerAmendedRelease } from './owner-parity.phase5-runner.mjs';

const SOURCE_COMMIT = '79d59ee358dfccd1f786d9100ea779f96a4b7155';
const PARENT_APPROVAL_SHA = '92abd59a08bbb8ec1462ac195fec576be77c795cfc62efbf1903f7a9c249931b';
const PRIOR_WORKFLOW_SHA = '89d89ca655597a55f3b61fd4483a52014728984da18538c3fe877392115ee1df';
const EXPECTED = [
  {
    path: '.github/workflows/ci.yml', previous: PRIOR_WORKFLOW_SHA,
    classification: 'SCHEMA_COMPATIBLE_ROLLBACK_BASELINE',
    evidence: ['ORIGINAL_CANARY_MIGRATION_HISTORY_INCOMPATIBLE', 'BASELINE_34BABF_MIGRATION_IDENTICAL',
      'ROLLBACK_DB_GUARD_UNCHANGED', 'CANARY_TESTS_6_PASS'],
  },
  {
    path: 'tests/e2e/ephemeral/kitchen-tv-served.spec.ts',
    previous: '90a357639f0b3be375156194c41856798c545d6182a7fb17aecff5e0ae1cd849',
    classification: 'KDS_E2E_CONTRACT_AND_NATIVE_AUDIO',
    evidence: ['SERVER_E2E_33_PASS_17_FAILURES_REPRODUCED', 'KDS_API_PROJECTION_AND_PII_REVIEWED',
      'NATIVE_AUDIO_BUFFER_AND_OSCILLATOR_PROBE_REVIEWED', 'E2E_TYPECHECK_AND_LINT_PASS'],
  },
];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = value => Object.keys(value).sort().join(',');
const ensure = ok => { if (!ok) throw new Error('OWNER_PHASE6_E2E_AMENDMENT_INVALID'); };
const SHA = /^[0-9a-f]{64}$/;

export function validatePhase6E2eAmendment(amendment) {
  ensure(amendment && typeof amendment === 'object' && !Array.isArray(amendment));
  ensure(keys(amendment) === 'approvalId,changes,parentApprovalSha256,schemaVersion,sourceCommit');
  ensure(amendment.schemaVersion === 1);
  ensure(amendment.approvalId === 'preprod-unified-phase6-e2e-kds-native-audio-20261123-v1');
  ensure(amendment.sourceCommit === SOURCE_COMMIT);
  ensure(amendment.parentApprovalSha256 === PARENT_APPROVAL_SHA);
  ensure(Array.isArray(amendment.changes) && amendment.changes.length === EXPECTED.length);
  for (const [index, expected] of EXPECTED.entries()) {
    const entry = amendment.changes[index];
    ensure(entry && typeof entry === 'object' && !Array.isArray(entry));
    ensure(keys(entry) === 'approvedSha256,classification,evidence,path,previousSha256,reason');
    ensure(entry.path === expected.path && entry.classification === expected.classification);
    ensure(entry.previousSha256 === expected.previous);
    ensure(SHA.test(entry.approvedSha256) && entry.approvedSha256 !== entry.previousSha256);
    ensure(typeof entry.reason === 'string' && entry.reason.length >= 100 && entry.reason.length <= 480);
    ensure(!/\/home\/|\/Users\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(entry.reason));
    ensure(Array.isArray(entry.evidence) && entry.evidence.length === expected.evidence.length);
    ensure(new Set(entry.evidence).size === expected.evidence.length &&
      entry.evidence.every(value => expected.evidence.includes(value)));
  }
  return amendment.changes;
}

// Reverse exactly the reviewed GitHub Actions substitution. If ANY other line,
// security control or timeout changes, the parent hash no longer matches.
function restorePriorWorkflow(source) {
  const current = source.toString('utf8');
  const replacement = [
    '          # A code-only rollback must retain its exact migration history; never',
    '          # point the prior binary at a database with incompatible migrations.',
    '          BASELINE_SHA=34babf150c860883a476af9e6015648ee892ff77',
    '          git diff --exit-code "$BASELINE_SHA" "${GITHUB_SHA}" -- prisma/schema.prisma prisma/migrations',
    '          BASELINE_OUTPUT="$(RELEASE_TAG_SUFFIX=-baseline ./infra/release/build-artifacts.sh "$BASELINE_SHA")"',
  ].join('\n');
  const oldLine = '          BASELINE_OUTPUT="$(RELEASE_TAG_SUFFIX=-baseline ./infra/release/build-artifacts.sh 4156efdf27097463aacd6b5a73c3e103404c849c)"';
  ensure(current.split(replacement).length === 2);
  const previous = Buffer.from(current.replace(replacement, oldLine), 'utf8');
  ensure(sha256(previous) === PRIOR_WORKFLOW_SHA);
  return previous;
}

export function inspectPhase6E2eRelease(
  baseline, release, phase5, financial, conversion, browser, runner, amendment, read,
) {
  const [workflowApproval, e2eApproval] = validatePhase6E2eAmendment(amendment);
  const workflowPath = workflowApproval.path;
  let workflow = null;
  try { workflow = read(workflowPath); } catch { /* retain parent error */ }
  const matchingWorkflow = workflow && sha256(workflow) === workflowApproval.approvedSha256;
  let originalWorkflow = null;
  if (matchingWorkflow) {
    try { originalWorkflow = restorePriorWorkflow(workflow); }
    catch { /* fail closed */ }
  }
  const parent = inspectCiRunnerAmendedRelease(
    baseline, release, phase5, financial, conversion, browser, runner,
    filename => filename === workflowPath && originalWorkflow ? originalWorkflow : read(filename),
  );
  const failures = [...parent.failures];
  if (!originalWorkflow) {
    if (!failures.some(item => item.path === workflowPath)) {
      failures.push({ path: workflowPath, code: 'PHASE6_WORKFLOW_NOT_EXACTLY_REVIEWED' });
    }
    return { ...parent, phase6WorkflowApproved: 0, phase6E2eApproved: 0, failures };
  }
  const stale = failures.filter(item => item.path === e2eApproval.path && item.code === 'HASH_MISMATCH');
  if (stale.length !== 1) {
    failures.push({ path: e2eApproval.path, code: 'PHASE6_E2E_WITHOUT_PRIOR_REVIEWED_CHANGE' });
    return { ...parent, phase6WorkflowApproved: 1, phase6E2eApproved: 0, failures };
  }
  let actualE2e = null;
  try { actualE2e = sha256(read(e2eApproval.path)); } catch { /* retain original failure */ }
  if (actualE2e !== e2eApproval.approvedSha256) {
    return { ...parent, phase6WorkflowApproved: 1, phase6E2eApproved: 0, failures };
  }
  failures.splice(failures.indexOf(stale[0]), 1);
  return { ...parent, phase6WorkflowApproved: 1, phase6E2eApproved: 1, failures };
}
