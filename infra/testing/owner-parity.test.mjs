import { createSuccessorReview } from './owner-parity.successor-review-20261130.mjs';
import { createF36SourceGuard } from './owner-parity.f36-source-identity.mjs';
import { createStableCandidateGuard } from './owner-parity.phase13-stable-candidate-20261127.mjs';
// Run from any directory: node --test <checkout>/infra/testing/owner-parity.test.mjs
// Node built-ins only. This checks source integrity, not runtime/DB/provider health.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectParity, reviewPolicy } from './owner-parity.guard-fixture.mjs';
import { inspectReviewedRelease } from './owner-parity.release-approval.mjs';
import { inspectPhase5AmendedRelease } from './owner-parity.phase5-amendment.mjs';
import { inspectFinancialAmendedRelease } from './owner-parity.phase5-financial.mjs';
import { inspectConversionFixtureAmendedRelease } from './owner-parity.phase5-owner-cash.mjs';
import { inspectCiBrowserAmendedRelease } from './owner-parity.phase5-browser.mjs';
import { inspectCiRunnerAmendedRelease } from './owner-parity.phase5-runner.mjs';
import { inspectCiQuotaAmendedRelease, restoreRunnerReviewedWorkflow } from './owner-parity.phase5-quota.mjs';
import { restoreBeforeCiRemediation, validateCiRemediation } from './owner-parity.phase5-remediation.mjs';
import { verifyPhase6E2eAmendment } from './owner-parity.phase6-e2e.mjs';
import { verifyPhase7CiE2eApproval } from './owner-parity.phase7-ci-e2e.mjs';
import { verifyPhase8ReleaseApproval } from './owner-parity.phase8-release-20261124.mjs';
import { verifyPhase9OperatorE2eApproval } from './owner-parity.phase9-operator-e2e-20261124.mjs';
import { verifyPhase10ButtonContrastApproval } from './owner-parity.phase10-button-contrast-20261124.mjs';
import { verifyPhase11PosWaiterApproval } from './owner-parity.phase11-pos-waiters-20261124.mjs';
import { verifySharedTableSchema, schemaPath, migrationPath, sourceCommit as phase12SourceCommit } from './owner-parity.phase12-shared-table-groups-20261126.mjs';
import { verifyPhase14RecipesDirtyInputApproval } from './owner-parity.phase14-recipes-dirty-input-20261201.mjs';
import { verifyPhase15WsSecurityFix } from './owner-parity.phase15-ws-security-fix-20261201.mjs';
import { verifyPhase16 } from './owner-parity.phase16-rollback-frontier-aria-20261201.mjs';

const fixture = JSON.parse(readFileSync(new URL('./owner-parity.fixture.json', import.meta.url), 'utf8'));
const approvedReleaseBytes = readFileSync(new URL('./owner-parity.release-20261122.json', import.meta.url));
const approvedRelease = JSON.parse(approvedReleaseBytes.toString('utf8'));
const phase5AmendmentBytes = readFileSync(new URL('./owner-parity.phase5-amendment-20261123.json', import.meta.url));
const phase5Amendment = JSON.parse(phase5AmendmentBytes.toString('utf8'));
const financialAmendmentBytes = readFileSync(new URL('./owner-parity.phase5-financial-20261123.json', import.meta.url));
const financialAmendment = JSON.parse(financialAmendmentBytes.toString('utf8'));
const conversionAmendmentBytes = readFileSync(new URL('./owner-parity.phase5-owner-cash-20261123.json', import.meta.url));
const conversionAmendment = JSON.parse(conversionAmendmentBytes.toString('utf8'));
const browserAmendmentBytes = readFileSync(new URL('./owner-parity.phase5-browser-20261123.json', import.meta.url));
const browserAmendment = JSON.parse(browserAmendmentBytes.toString('utf8'));
const runnerAmendmentBytes = readFileSync(new URL('./owner-parity.phase5-runner-20261123.json', import.meta.url));
const runnerAmendment = JSON.parse(runnerAmendmentBytes.toString('utf8'));
const quotaAmendmentBytes = readFileSync(new URL('./owner-parity.phase5-quota-20261123.json', import.meta.url));
const quotaAmendment = JSON.parse(quotaAmendmentBytes.toString('utf8'));
const remediationBytes = readFileSync(new URL('./owner-parity.phase5-remediation-20261123.json', import.meta.url));
const remediationApproval = JSON.parse(remediationBytes.toString('utf8'));
const e2eAmendmentBytes = readFileSync(new URL('./owner-parity.phase6-e2e-20261123.json', import.meta.url));
const e2eAmendment = JSON.parse(e2eAmendmentBytes.toString('utf8'));
const phase7ApprovalBytes = readFileSync(new URL('./owner-parity.phase7-ci-e2e-20261124.json', import.meta.url));
const phase7Approval = JSON.parse(phase7ApprovalBytes.toString('utf8'));
const phase8ApprovalBytes = readFileSync(new URL('./owner-parity.phase8-release-20261124.json', import.meta.url));
const phase8Approval = JSON.parse(phase8ApprovalBytes.toString('utf8'));
const phase9ApprovalBytes = readFileSync(new URL('./owner-parity.phase9-operator-e2e-20261124.json', import.meta.url));
const phase9Approval = JSON.parse(phase9ApprovalBytes.toString('utf8'));
const phase10ApprovalBytes = readFileSync(new URL('./owner-parity.phase10-button-contrast-20261124.json', import.meta.url));
const phase10Approval = JSON.parse(phase10ApprovalBytes.toString('utf8'));
const phase11ApprovalBytes = readFileSync(new URL('./owner-parity.phase11-pos-waiters-20261124.json', import.meta.url));
const phase11Approval = JSON.parse(phase11ApprovalBytes.toString('utf8'));
const phase14ApprovalBytes = readFileSync(new URL('./owner-parity.phase14-recipes-dirty-input-20261201.json', import.meta.url));
const phase14Approval = JSON.parse(phase14ApprovalBytes.toString('utf8'));
const phase14Paths = new Set(phase14Approval.changes.map(change => change.path));
const phase15Approval = JSON.parse(readFileSync(new URL('./owner-parity.phase15-ws-security-fix-20261201.json', import.meta.url), 'utf8'));
const phase15Paths = new Set(['package.json', 'pnpm-lock.yaml']);
function readHistoricalPhase15(commit, path) {
  if (commit !== '932dfacf7838daf8a7f600558c9c59da0d20eec0' || !phase15Paths.has(path)) throw new Error('OWNER_PHASE15_HISTORICAL_SCOPE');
  return execFileSync('git', ['show', `${commit}:${path}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
}
function verifyPhase15() {
  return verifyPhase15WsSecurityFix(phase15Approval, readRawRepository, readHistoricalPhase15, phase14ApprovalBytes);
}


const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const exceptionCount = Object.keys(reviewPolicy.exceptions).length;
const supplementCount = Object.keys(reviewPolicy.supplements).length;

function readF41Owner3354PhysicalRepository(path) {
  const target = resolve(root, path);
  if (!lstatSync(target).isFile()) throw new Error('NOT_REGULAR_FILE');
  const inside = relative(root, realpathSync(target));
  if (inside === '..' || inside.startsWith(`..${sep}`) || resolve(root, inside) !== target) {
    throw new Error('OUTSIDE_CHECKOUT');
  }
  return readFileSync(target);
}

// BEGIN F41 OWNER 3354 SUCCESSOR
const f41Owner3354VerifierPath = 'infra/testing/owner-parity.f41-owner3354-review.mjs';
const f41Owner3354VerifierSha = '5c41a7a9524c6ed45ed988841f830a2cffa2edfe91d2765ef0ef74b0d02c02df';
assert.equal(sha256(readF41Owner3354PhysicalRepository(f41Owner3354VerifierPath)), f41Owner3354VerifierSha, 'F41_VERIFIER_INVALID');
const { createF41Owner3354Review, readF41RegularFile, verifyF41Approval, verifyF41DirectOwnerApproval } = await import('./owner-parity.f41-owner3354-review.mjs');
const f41Owner3354 = createF41Owner3354Review(root, readF41Owner3354PhysicalRepository);
function readF4012CriticalPhysicalRepository(path) {
  return f41Owner3354.readPrevious(path);
}
await test('F41 identifies the exact eight paths and separate Reports proposal', () => {
  assert.deepEqual(f41Owner3354.verifyIntegrity(), { owner: 8, reports: 1 });
  assert.throws(() => f41Owner3354.verifyCurrent('prisma/seed.ts'), /F41_UNKNOWN_PATH/);
});
await test('F41 rejects changed, deleted, symlinked and wrongly permissioned scoped files', async () => {
  const { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const scratch = mkdtempSync(resolve(tmpdir(), 'owner-parity-f41-'));
  try {
    for (const path of f41Owner3354.paths) {
      const target = resolve(scratch, path);
      const reader = p => readF41RegularFile(scratch, p);
      mkdirSync(dirname(target), { recursive: true });
      assert.throws(() => f41Owner3354.verifyCurrent(path, reader), { code: 'ENOENT' });
      writeFileSync(target, 'changed');
      chmodSync(target, 0o644);
      assert.throws(() => f41Owner3354.verifyCurrent(path, reader), /F41_CURRENT_INVALID/);
      chmodSync(target, 0o755);
      assert.throws(() => f41Owner3354.verifyCurrent(path, reader), /F41_MODE_INVALID/);
      unlinkSync(target);
      symlinkSync(resolve(root, path), target);
      assert.throws(() => f41Owner3354.verifyCurrent(path, reader), { code: 'ELOOP' });
    }
  } finally {
    rmSync(scratch, { recursive: true });
  }
});
await test('F41 rejects fabricated provenance, broadened, duplicated, or omitted scope', () => {
  const bytes = readF41RegularFile(root, 'infra/testing/owner-parity.f41-owner3354-review.json');
  for (const mutate of [
    data => { data.predecessor = '0'.repeat(40); },
    data => { data.patchTree = '0'.repeat(40); },
    data => { data.status = 'APPROVED'; },
    data => { data.changes.push(data.reports); },
    data => { data.changes[1] = data.changes[0]; },
    data => { data.changes.pop(); },
  ]) {
    const proposal = JSON.parse(bytes);
    mutate(proposal);
    assert.throws(() => createF41Owner3354Review(root, readF41Owner3354PhysicalRepository, Buffer.from(JSON.stringify(proposal))), /F41_DOSSIER_INVALID/);
  }
});
await test('F41 protects the adapter, verifier pin and the historical guard bytes', () => {
  const content = readF41RegularFile(root, 'infra/testing/owner-parity.test.mjs').toString();
  assert.throws(() => f41Owner3354.verifyGuard(Buffer.from(content.replace(
    'return f41Owner3354.readPrevious(path);', 'return readF41Owner3354PhysicalRepository(path);'))), /F41_ADAPTER_INVALID/);
  assert.throws(() => f41Owner3354.verifyGuard(Buffer.from(content.replace(
    f41Owner3354VerifierSha, 'f'.repeat(64)))), /F41_VERIFIER_INVALID/);
  assert.throws(() => f41Owner3354.verifyGuard(Buffer.from(content + '\n')), /F41_GUARD_INVALID/);
});
await test('F41 signature validation rejects an untrusted key or approval for another group', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const reviewed = generateKeyPairSync('ed25519');
  const unrelated = generateKeyPairSync('ed25519');
  const publicKey = reviewed.publicKey.export({ type: 'spki', format: 'pem' });
  const otherKey = unrelated.publicKey.export({ type: 'spki', format: 'pem' });
  const payload = Buffer.from('F41 TEST ONLY: exact eight');
  const receipt = Buffer.from(JSON.stringify({ signature: sign(null, payload, reviewed.privateKey).toString('base64') }));
  verifyF41Approval(receipt, publicKey, payload);
  assert.throws(() => verifyF41Approval(receipt, null, payload), /F41_INDEPENDENT_AUTHORITY_UNENROLLED/);
  assert.throws(() => verifyF41Approval(receipt, otherKey, payload), /F41_APPROVAL_SIGNATURE_INVALID/);
  assert.throws(() => verifyF41Approval(receipt, publicKey, Buffer.from('F41 TEST ONLY: reports')), /F41_APPROVAL_SIGNATURE_INVALID/);
  assert.throws(() => verifyF41Approval(Buffer.from('{}'), publicKey, payload), /F41_APPROVAL_FORMAT_INVALID/);
});
await test('F41 direct OWNER governance is explicit, scope-bound and not an independent signature', () => {
  const path = 'infra/testing/owner-parity.f41-owner3354-direct-owner.json';
  const bytes = readF41RegularFile(root, path);
  assert.equal(verifyF41DirectOwnerApproval(bytes, 'OWNER_3354_EXACT_EIGHT'), true);
  assert.equal(verifyF41DirectOwnerApproval(bytes, 'REPORTS_MOBILE_ONLY'), true);
  assert.throws(() => verifyF41DirectOwnerApproval(bytes, 'UNAPPROVED_GROUP'), /F41_OWNER_GROUP_INVALID/);
  for (const mutate of [
    d => { d.policy = 'INDEPENDENT_SIGNATURE'; },
    d => { d.independentReview = true; },
    d => { d.scopeSha256 = '0'.repeat(64); },
    d => { d.groups.pop(); },
    d => { d.authorization = ''; },
    d => { d.evidence = {}; },
  ]) {
    const doc = JSON.parse(bytes); mutate(doc);
    assert.throws(() => verifyF41DirectOwnerApproval(Buffer.from(JSON.stringify(doc)), 'OWNER_3354_EXACT_EIGHT'), /F41_OWNER_DECISION_INVALID/);
  }
});
await test('F41 direct OWNER decision rejects missing, replaced, linked and wrongly permissioned records', async () => {
  const { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const scratch = mkdtempSync(resolve(tmpdir(), 'owner-direct-f41-'));
  const path = 'infra/testing/owner-parity.f41-owner3354-direct-owner.json';
  const target = resolve(scratch, path);
  try {
    mkdirSync(dirname(target), { recursive: true });
    assert.throws(() => readF41RegularFile(scratch, path), { code: 'ENOENT' });
    writeFileSync(target, '{}'); chmodSync(target, 0o644);
    assert.throws(() => verifyF41DirectOwnerApproval(readF41RegularFile(scratch, path), 'REPORTS_MOBILE_ONLY'), /F41_OWNER_DECISION_INVALID/);
    chmodSync(target, 0o600);
    assert.throws(() => readF41RegularFile(scratch, path), /F41_MODE_INVALID/);
    unlinkSync(target); symlinkSync(resolve(root, path), target);
    assert.throws(() => readF41RegularFile(scratch, path), { code: 'ELOOP' });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
// END F41 OWNER 3354 SUCCESSOR
// BEGIN F40.12 EXACT CRITICAL SUCCESSOR
const f4012criticalVerifierPath = 'infra/testing/owner-parity.f40.12-critical-review.mjs';
const f4012criticalVerifierSha = 'e199c923add81403508b22dea36b3ae079b9617557fde61d4575a7ed4963ebb9';
assert.equal(sha256(readF4012CriticalPhysicalRepository(f4012criticalVerifierPath)), f4012criticalVerifierSha, 'F4012CRITICAL_VERIFIER_INVALID');
const { createF4012CRITICALReview } = await import('./owner-parity.f40.12-critical-review.mjs');
const f4012critical = createF4012CRITICALReview(root, readF4012CriticalPhysicalRepository);
function readF4012EphemeralPhysicalRepository(path) {
  return f4012critical.readPrevious(path);
}
test('F40.12 Critical successor verifies the exact reviewed tests before historical replay', () => {
  assert.equal(f4012critical.verifyAll(), 1);
  for (const path of f4012critical.paths) {
    assert.throws(() => f4012critical.verifyCurrent(path, () => Buffer.from('mutation')), /F4012CRITICAL_CURRENT_INVALID/);
    assert.throws(() => f4012critical.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f4012critical.verifyCurrent(path, readF4012CriticalPhysicalRepository, () => '100755'), /F4012CRITICAL_MODE_INVALID/);
  }
  assert.throws(() => f4012critical.verifyCurrent('prisma/seed.ts'), /F4012CRITICAL_UNKNOWN_PATH/);
  assert.throws(() => createF4012CRITICALReview(root, readF4012CriticalPhysicalRepository, Buffer.from('{}')), /F4012CRITICAL_DOSSIER_INVALID/);
  assert.throws(() => createF4012CRITICALReview(root, path => path === 'infra/testing/owner-parity.test.mjs'
    ? Buffer.from(readF4012CriticalPhysicalRepository(path).toString().replace('F40.12 Critical successor verifies', 'F40.12 Critical altered verifies'))
    : readF4012CriticalPhysicalRepository(path)), /F4012CRITICAL_ADAPTER_INVALID/);
});
// END F40.12 EXACT CRITICAL SUCCESSOR
// BEGIN F40.12 EXACT EPHEMERAL SUCCESSOR
const f4012e2eVerifierPath = 'infra/testing/owner-parity.f40.12-ephemeral-review.mjs';
const f4012e2eVerifierSha = 'a2f6ffd65f3c964e935b4aac698239c3a195be8cf8a6093c976e185b5ee7a7d9';
assert.equal(sha256(readF4012EphemeralPhysicalRepository(f4012e2eVerifierPath)), f4012e2eVerifierSha, 'F4012E2E_VERIFIER_INVALID');
const { createF4012E2EReview } = await import('./owner-parity.f40.12-ephemeral-review.mjs');
const f4012e2e = createF4012E2EReview(root, readF4012EphemeralPhysicalRepository);
function readF4012RootfsPhysicalRepository(path) {
  return f4012e2e.readPrevious(path);
}
test('F40.12 Ephemeral successor verifies the exact reviewed tests before historical replay', () => {
  assert.equal(f4012e2e.verifyAll(), 2);
  for (const path of f4012e2e.paths) {
    assert.throws(() => f4012e2e.verifyCurrent(path, () => Buffer.from('mutation')), /F4012E2E_CURRENT_INVALID/);
    assert.throws(() => f4012e2e.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f4012e2e.verifyCurrent(path, readF4012EphemeralPhysicalRepository, () => '100755'), /F4012E2E_MODE_INVALID/);
  }
  assert.throws(() => f4012e2e.verifyCurrent('prisma/seed.ts'), /F4012E2E_UNKNOWN_PATH/);
  assert.throws(() => createF4012E2EReview(root, readF4012EphemeralPhysicalRepository, Buffer.from('{}')), /F4012E2E_DOSSIER_INVALID/);
  assert.throws(() => createF4012E2EReview(root, path => path === 'infra/testing/owner-parity.test.mjs'
    ? Buffer.from(readF4012EphemeralPhysicalRepository(path).toString().replace('F40.12 Ephemeral successor verifies', 'F40.12 Ephemeral altered verifies'))
    : readF4012EphemeralPhysicalRepository(path)), /F4012E2E_ADAPTER_INVALID/);
});
// END F40.12 EXACT EPHEMERAL SUCCESSOR
// BEGIN F40.12 EXACT ROOTFS SUCCESSOR
const f4012fsVerifierPath = 'infra/testing/owner-parity.f40.12-rootfs-review.mjs';
const f4012fsVerifierSha = '4177918f52614781394f4e032bff2e61b5db7cbe1045049e05a78d7901c2e279';
assert.equal(sha256(readF4012RootfsPhysicalRepository(f4012fsVerifierPath)), f4012fsVerifierSha, 'F4012FS_VERIFIER_INVALID');
const { createF4012FSReview } = await import('./owner-parity.f40.12-rootfs-review.mjs');
const f4012fs = createF4012FSReview(root, readF4012RootfsPhysicalRepository);
function readF4012ReportPhysicalRepository(path) {
  return f4012fs.readPrevious(path);
}
test('F40.12 RootFS successor verifies the exact reviewed test before historical replay', () => {
  assert.equal(f4012fs.verifyAll(), 3);
  for (const path of f4012fs.paths) {
    assert.throws(() => f4012fs.verifyCurrent(path, () => Buffer.from('mutation')), /F4012FS_CURRENT_INVALID/);
    assert.throws(() => f4012fs.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f4012fs.verifyCurrent(path, readF4012RootfsPhysicalRepository, () => '100755'), /F4012FS_MODE_INVALID/);
  }
  assert.throws(() => f4012fs.verifyCurrent('prisma/seed.ts'), /F4012FS_UNKNOWN_PATH/);
  assert.throws(() => createF4012FSReview(root, readF4012RootfsPhysicalRepository, Buffer.from('{}')), /F4012FS_DOSSIER_INVALID/);
  assert.throws(() => createF4012FSReview(root, path => path === 'infra/testing/owner-parity.test.mjs'
    ? Buffer.from(readF4012RootfsPhysicalRepository(path).toString().replace('F40.12 RootFS successor verifies', 'F40.12 RootFS altered verifies'))
    : readF4012RootfsPhysicalRepository(path)), /F4012FS_ADAPTER_INVALID/);
});
// END F40.12 EXACT ROOTFS SUCCESSOR
// BEGIN F40.12 EXACT REPORT SUCCESSOR
const f4012rVerifierPath = 'infra/testing/owner-parity.f40.12-report-review.mjs';
const f4012rVerifierSha = '4f801c3196ef483bb4280c7008cf258119f0ec837d927da16fc89154c996765d';
assert.equal(sha256(readF4012ReportPhysicalRepository(f4012rVerifierPath)), f4012rVerifierSha, 'F4012R_VERIFIER_INVALID');
const { createF4012RReview } = await import('./owner-parity.f40.12-report-review.mjs');
const f4012r = createF4012RReview(root, readF4012ReportPhysicalRepository);
function readF4012PhysicalRepository(path) {
  return f4012r.readPrevious(path);
}
test('F40.12 Report successor verifies the exact reviewed test before historical replay', () => {
  assert.equal(f4012r.verifyAll(), 1);
  for (const path of f4012r.paths) {
    assert.throws(() => f4012r.verifyCurrent(path, () => Buffer.from('mutation')), /F4012R_CURRENT_INVALID/);
    assert.throws(() => f4012r.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f4012r.verifyCurrent(path, readF4012ReportPhysicalRepository, () => '100755'), /F4012R_MODE_INVALID/);
  }
  assert.throws(() => f4012r.verifyCurrent('prisma/seed.ts'), /F4012R_UNKNOWN_PATH/);
  assert.throws(() => createF4012RReview(root, readF4012ReportPhysicalRepository, Buffer.from('{}')), /F4012R_DOSSIER_INVALID/);
  assert.throws(() => createF4012RReview(root, path => path === 'infra/testing/owner-parity.test.mjs'
    ? Buffer.from(readF4012ReportPhysicalRepository(path).toString().replace('F40.12 Report successor verifies', 'F40.12 Report altered verifies'))
    : readF4012ReportPhysicalRepository(path)), /F4012R_ADAPTER_INVALID/);
});
// END F40.12 EXACT REPORT SUCCESSOR
// BEGIN F40.12 EXACT POS SUCCESSOR
const f4012VerifierPath = 'infra/testing/owner-parity.f40.12-review.mjs';
const f4012VerifierSha = '623e1f4aa007899b3a639a7ebfab6edd5dcd430808dd55193a1af14d6ef90458';
assert.equal(sha256(readF4012PhysicalRepository(f4012VerifierPath)), f4012VerifierSha, 'F4012_VERIFIER_INVALID');
const { createF4012Review } = await import('./owner-parity.f40.12-review.mjs');
const f4012 = createF4012Review(root, readF4012PhysicalRepository);
function readPhysicalRepository(path) {
  return f4012.readPrevious(path);
}
test('F40.12 verifies exact POS fix and regression sources before historical replay', () => {
  assert.equal(f4012.verifyAll(), 2);
  for (const path of f4012.paths) {
    assert.throws(() => f4012.verifyCurrent(path, () => Buffer.from('mutation')), /F4012_CURRENT_INVALID/);
    assert.throws(() => f4012.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f4012.verifyCurrent(path, readF4012PhysicalRepository, () => '100755'), /F4012_MODE_INVALID/);
  }
  assert.throws(() => f4012.verifyCurrent('prisma/seed.ts'), /F4012_UNKNOWN_PATH/);
  assert.throws(() => createF4012Review(root, readF4012PhysicalRepository, Buffer.from('{}')), /F4012_DOSSIER_INVALID/);
  assert.throws(() => createF4012Review(root, path => path === 'infra/testing/owner-parity.test.mjs'
    ? Buffer.from(readF4012PhysicalRepository(path).toString().replace('F40.12 verifies exact POS', 'F40.12 altered POS'))
    : readF4012PhysicalRepository(path)), /F4012_ADAPTER_INVALID/);
});
// END F40.12 EXACT POS SUCCESSOR
// BEGIN F40.8 EXACT OS SECURITY SUCCESSOR
const f408VerifierPath = 'infra/testing/owner-parity.f40.8-review.mjs';
const f408VerifierSha = '38fc0061524889a696a97feaff2e061a1ae424a17e89c0be5bbfea06852fb47d';
assert.equal(sha256(readPhysicalRepository(f408VerifierPath)), f408VerifierSha, 'F408_VERIFIER_INVALID');
const { createF408Review } = await import('./owner-parity.f40.8-review.mjs');
const f408 = createF408Review(root, readPhysicalRepository);
function readCheckoutRepository(path) {
  return f408.readPrevious(path);
}
test('F40.8 verifies exact signed OS patch sources before historical replay', () => {
  assert.equal(f408.verifyAll(), 3);
  for (const path of f408.paths) {
    assert.throws(() => f408.verifyCurrent(path, () => Buffer.from('mutation')), /F408_CURRENT_INVALID/);
    assert.throws(() => f408.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f408.verifyCurrent(path, readPhysicalRepository, () => '100755'), /F408_MODE_INVALID/);
  }
  assert.throws(() => f408.verifyCurrent('prisma/seed.ts'), /F408_UNKNOWN_PATH/);
  assert.throws(() => createF408Review(root, readPhysicalRepository, Buffer.from('{}')), /F408_DOSSIER_INVALID/);
  assert.throws(() => createF408Review(root, path => path === 'infra/testing/owner-parity.test.mjs'
    ? Buffer.from(readPhysicalRepository(path).toString().replace('F40.8 verifies exact signed', 'F40.8 altered signed'))
    : readPhysicalRepository(path)), /F408_ADAPTER_INVALID/);
});
// END F40.8 EXACT OS SECURITY SUCCESSOR
// BEGIN F40.3 EXACT OWNER SUCCESSOR
const f403VerifierPath = 'infra/testing/owner-parity.f40.3-review.mjs';
const f403VerifierSha = 'bbb901d18864fc7334a40752cb75b2cc5a0b864378ec83609d05350cd86df8f8';
function verifyF403Verifier(reader = readCheckoutRepository) {
  assert.equal(sha256(reader(f403VerifierPath)), f403VerifierSha, 'F403_VERIFIER_INVALID');
}
verifyF403Verifier();
const { createF403Review } = await import('./owner-parity.f40.3-review.mjs');
const f403 = createF403Review(root, readCheckoutRepository);
function readRawRepository(path) {
  return f403.readPrevious(path);
}
test('F40.3 verifies the exact authorized dossier, modes and source before historical replay', () => {
  verifyF403Verifier();
  assert.throws(() => verifyF403Verifier(() => Buffer.from('mutation')), /F403_VERIFIER_INVALID/);
  assert.throws(() => verifyF403Verifier(() => { throw new Error('MISSING'); }), /MISSING/);
  assert.equal(f403.verifyAll(), 20);
  for (const path of f403.paths) {
    assert.throws(() => f403.verifyCurrent(path, () => Buffer.from('mutation')), /F403_CURRENT_INVALID/);
    assert.throws(() => f403.verifyCurrent(path, () => { throw new Error('MISSING'); }), /MISSING/);
    assert.throws(() => f403.verifyCurrent(path, readCheckoutRepository, () => '100755'), /F403_MODE_INVALID/);
  }
  const newPath = 'apps/web/src/features/waiter/WaiterTakeawayComposer.tsx';
  assert.throws(() => f403.readPrevious(newPath), /F403_NO_PREDECESSOR_FILE/);
  assert.throws(() => f403.verifyCurrent('prisma/seed.ts'), /F403_UNKNOWN_PATH/);
  assert.deepEqual(f403.readPrevious('prisma/seed.ts'), readCheckoutRepository('prisma/seed.ts'));
  const dossier = JSON.parse(readCheckoutRepository('infra/testing/owner-parity.f40.3-review.json'));
  for (const changed of [
    { ...dossier, historicalReplay: 'APPROVED' },
    { ...dossier, predecessor: dossier.candidate },
    { ...dossier, changes: dossier.changes.slice(1) },
    { ...dossier, changes: [...dossier.changes, dossier.changes[0]] },
  ]) {
    assert.throws(() => createF403Review(root, readCheckoutRepository, Buffer.from(JSON.stringify(changed))),
      /F403_DOSSIER_INVALID/);
  }
  const entry = 'infra/testing/owner-parity.test.mjs';
  for (const rewrite of [
    bytes => bytes.replace("Buffer.from('mutation')", "Buffer.from('altered')"),
    bytes => bytes.replace('function readRepository(path)', 'function omittedHistoricalReader(path)'),
  ]) {
    assert.throws(() => createF403Review(root, path => path === entry
      ? Buffer.from(rewrite(readCheckoutRepository(path).toString())) : readCheckoutRepository(path)),
    /F403_GUARD_(ADAPTER|PREIMAGE)_INVALID/);
  }
});
// END F40.3 EXACT OWNER SUCCESSOR
const phase16Approval = JSON.parse(readRawRepository('infra/testing/owner-parity.phase16-rollback-frontier-aria-20261201.json'));
const phase16Paths = new Set([".github/workflows/ci.yml", "infra/release/canary-deploy-config.test.mjs", "apps/web/src/components/sale-counters.tsx", "apps/web/tests/pos-adaptive.browser.test.mjs", "apps/web/src/app/(app)/cash/page.tsx", "tests/e2e/ephemeral/mobile.spec.ts"]);
function readHistoricalPhase16(commit, path) {
  if (commit !== 'f13143d1b42b11308fdb0832be72e3e0f76ca45b' || !phase16Paths.has(path)) throw new Error('OWNER_PHASE16_HISTORICAL_SCOPE');
  return execFileSync('git', ['show', `${commit}:${path}`], { cwd:root, maxBuffer:8*1024*1024 });
}
function verifyCurrentPhase16() {
  return verifyPhase16(phase16Approval, readRawRepository, readHistoricalPhase16, readRawRepository('infra/testing/owner-parity.phase15-ws-security-fix-20261201.json'));
}
function readPhase16Predecessor(path) {
  return phase16Paths.has(path) ? verifyCurrentPhase16().readPrevious(path) : readRawRepository(path);
}
const successor = createSuccessorReview(root, readPhase16Predecessor);
function readActualRepository(path) {
  return successor.readForHistoricalReplay(path);
}
test('F36 successor pins the authorized source scope and rejects unreviewed changes', () => {
  assert.equal(successor.verifyAll(), 55);
  for (const path of successor.paths) {
    assert.throws(() => successor.verifyPath(path, () => Buffer.alloc(1)), /SUCCESSOR_REVIEW_SOURCE_INVALID/);
    assert.throws(() => successor.verifyPath(path, () => { throw new Error('MISSING_SOURCE'); }), /MISSING_SOURCE/);
  }
  assert.throws(() => successor.verifyPath('.env.example'), /SUCCESSOR_REVIEW_UNKNOWN_PATH/);
  const original = JSON.parse(readFileSync(new URL('./owner-parity.successor-review-20261130.json', import.meta.url)));
  for (const altered of [
    { ...original, reviewStatus: 'APPROVED' },
    { ...original, candidate: '1'.repeat(40) },
    { ...original, changes: original.changes.slice(1) },
    { ...original, changes: [...original.changes, original.changes[0]] },
    { ...original, parentChain: original.parentChain.slice(1) },
    { ...original, integratedGuardSha256: '0'.repeat(64) },
  ]) {
    assert.throws(() => createSuccessorReview(root, readRawRepository, Buffer.from(JSON.stringify(altered))), /SUCCESSOR_REVIEW_MANIFEST_INVALID/);
  }
});

const f36SourceGuard = createF36SourceGuard(root, readActualRepository);

test('F36 pins exact backend corrections and rejects mutation, deletion and unrelated approval', () => {
  assert.equal(f36SourceGuard.verifyAll(), 15);
  for (const path of f36SourceGuard.paths) {
    assert.throws(() => f36SourceGuard.verifyPath(path, () => Buffer.from('UNREVIEWED_MUTATION')), /F36_SOURCE_INVALID/);
    assert.throws(() => f36SourceGuard.verifyPath(path, () => { throw new Error('MISSING_SOURCE'); }), /MISSING_SOURCE/);
  }
  assert.throws(() => f36SourceGuard.verifyPath('apps/web/src/app/(app)/pos/page.tsx'), /F36_UNKNOWN_PATH/);
});

const stableCandidateGuard = createStableCandidateGuard(
  root, f36SourceGuard.readLegacy
);

function readCurrentRepository(path) {
  return stableCandidateGuard.readLegacy(path);
}

function readHistoricalPhase14(commit, path) {
  if (commit !== phase14Approval.sourceCommit || !phase14Paths.has(path)) {
    throw new Error('OWNER_PHASE14_HISTORICAL_SCOPE');
  }
  return execFileSync('git', ['show', `${commit}:${path}`], {
    cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

test('phase13 pins every changed candidate file and rejects mutation or deletion', () => {
  const phase13Paths = stableCandidateGuard.paths.filter(path => !phase14Paths.has(path));
  assert.equal(phase13Paths.length, 66);

  for (const path of phase13Paths) {
    stableCandidateGuard.verifyPath(path);

    assert.throws(() => stableCandidateGuard.verifyPath(
      path, () => Buffer.from('UNREVIEWED_MUTATION')
    ), /PHASE13_SOURCE_INVALID/);

    assert.throws(() => stableCandidateGuard.verifyPath(
      path, () => { throw new Error('MISSING_SOURCE'); }
    ), /MISSING_SOURCE/);
  }

  const phase14 = verifyPhase14RecipesDirtyInputApproval(
    phase14Approval, readRawRepository, readHistoricalPhase14
  );
  assert.equal(phase14.status, 'PASS');
  assert.equal(phase14.reviewedPaths, 1);
});

// Phase 11 is an append-only, exactly pinned approval of six business files.
// Historical owner guards still inspect their original bytes, but never before
// verifying that current source matches the reviewed replacement SHA-256.
const phase11Paths = new Set(phase11Approval.changes.map(change => change.path));
function readHistoricalPhase11(commit, path) {
  if (commit !== phase11Approval.sourceCommit || !phase11Paths.has(path)) {
    throw new Error('OWNER_PHASE11_POS_WAITER_HISTORICAL_SCOPE');
  }
  return execFileSync('git', ['show', `${commit}:${path}`], {
    cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
}
function readApprovedPhase11(path) {
  if (!phase11Paths.has(path)) return readCurrentRepository(path);
  verifyPhase11PosWaiterApproval(phase11Approval, readCurrentRepository, readHistoricalPhase11);
  return readHistoricalPhase11(phase11Approval.sourceCommit, path);
}

// Phase 10 reviews only the shared disabled-button design-system fix and its
// independent Chromium regression; never weakens historical source approvals.
const phase10Paths = new Set(phase10Approval.changes.map(change => change.path));
function readHistoricalPhase10(commit, path) {
  if (commit !== phase10Approval.sourceCommit || !phase10Paths.has(path)) {
    throw new Error('OWNER_PHASE10_BUTTON_CONTRAST_HISTORICAL_SCOPE');
  }
  try {
    return execFileSync('git', ['show', `${commit}:${path}`], {
      cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch { return null; }
}

// Phase 9 touches only a previously unprotected E2E spec. All older 176-path
// approvals remain intact, and new operator assertions are byte-exact reviewed.
function readHistoricalPhase9(commit, path) {
  if (commit !== phase9Approval.sourceCommit ||
      path !== 'tests/e2e/ephemeral/operator-console.spec.ts') {
    throw new Error('OWNER_PHASE9_OPERATOR_E2E_HISTORICAL_SCOPE');
  }
  return execFileSync('git', ['show', `${commit}:${path}`], {
    cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

// Phase 8 is append-only. All historical layers inspect their exact reviewed
// predecessor bytes; a changed path is never globally exempted.
const phase8Paths = new Set(phase8Approval.changes.map(change => change.path));
function readHistoricalPhase8(commit, path) {
  if (commit !== phase8Approval.sourceCommit || !phase8Paths.has(path)) {
    throw new Error('OWNER_PHASE8_RELEASE_HISTORICAL_SCOPE');
  }
  try {
    return execFileSync('git', ['show', `${commit}:${path}`], {
      cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch { return null; }
}
function readPreviousPhase8(path) {
  if (!phase8Paths.has(path)) return readCurrentRepository(path);
  verifyPhase8ReleaseApproval(phase8Approval, readCurrentRepository, readHistoricalPhase8);
  const old = readHistoricalPhase8(phase8Approval.sourceCommit, path);
  if (old === null) throw new Error('OWNER_PHASE8_RELEASE_NO_PREVIOUS_BYTES');
  return old;
}

// Phase 7 is an exact successor to the verified Phase 6 contract. Earlier
// immutable overlays always see their original approved bytes, not an exemption.
const phase7Paths = new Set(phase7Approval.changes.map(change => change.path));
function readHistoricalPhase7(commit, path) {
  if (commit !== phase7Approval.sourceCommit || !phase7Paths.has(path)) {
    throw new Error('OWNER_PHASE7_CI_E2E_HISTORICAL_SCOPE');
  }
  try {
    return execFileSync('git', ['show', `${commit}:${path}`], {
      cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null; // Only genuinely new, explicitly pinned source paths may be absent.
  }
}

function readPreviousPhase7(path) {
  if (!phase7Paths.has(path)) return readPreviousPhase8(path);
  verifyPhase7CiE2eApproval(phase7Approval, readPreviousPhase8, readHistoricalPhase7);
  const old = readHistoricalPhase7(phase7Approval.sourceCommit, path);
  if (old === null) throw new Error('OWNER_PHASE7_CI_E2E_NO_PREVIOUS_BYTES');
  return old;
}

const phase6Paths = new Set(e2eAmendment.changes.map(change => change.path));
function readHistoricalSource(commit, path) {
  if (commit !== e2eAmendment.sourceCommit || !phase6Paths.has(path)) {
    throw new Error('OWNER_PHASE6_E2E_HISTORICAL_SCOPE');
  }
  return execFileSync('git', ['show', `${commit}:${path}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
}

// Earlier immutable overlays are verified against their previously approved
// bytes, after the exact latest CI remediation and all of its source-file pins
// are independently checked. This is never a blanket exception for new edits.
function readHistoricalPhase12(commit, path) {
  if (commit !== phase12SourceCommit || path !== schemaPath) throw new Error('OWNER_PHASE12_HISTORICAL_SCOPE');
  return execFileSync('git', ['show', `${commit}:${path}`], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
}

function readRepository(path) {
  // Validate both exact current files and the immutable preimages before replaying earlier approvals.
  if (phase15Paths.has(path)) return verifyPhase15().readPrevious(path);

  if (path === schemaPath) return verifySharedTableSchema(readCurrentRepository, readHistoricalPhase12, phase11ApprovalBytes);
  if (phase11Paths.has(path)) return readApprovedPhase11(path);
  if (phase6Paths.has(path)) {
    // Review the new exact bytes before presenting the immutable 957e9aab
    // source to prior approvals. A changed or missing file always fails closed.
    verifyPhase6E2eAmendment(e2eAmendment, readPreviousPhase7, readHistoricalSource);
    return readHistoricalSource(e2eAmendment.sourceCommit, path);
  }
  if (path === '.github/workflows/ci.yml') {
    validateCiRemediation(remediationApproval, readPreviousPhase7);
    return restoreBeforeCiRemediation(readPreviousPhase7(path));
  }
  return readPreviousPhase8(path);
}

// Synthetic bytes keep fault injection independent of Git, source worktrees and application dependencies.
function isolatedTree() {
  const snapshot = structuredClone(fixture);
  const bytes = new Map();
  for (const entry of snapshot.files) {
    bytes.set(entry.path, Buffer.from(`synthetic owner source: ${entry.path}`));
    entry.sha256 = sha256(bytes.get(entry.path));
  }
  for (const entry of snapshot.exceptions) {
    bytes.set(entry.path, Buffer.from(`synthetic reviewed source: ${entry.path}`));
    entry.reviewedSha256 = sha256(bytes.get(entry.path));
  }
  for (const entry of snapshot.supplements) {
    bytes.set(entry.path, Buffer.from(`synthetic reviewed supplement: ${entry.path}`));
    entry.sha256 = sha256(bytes.get(entry.path));
  }
  const read = path => {
    if (!bytes.has(path)) throw new Error('ENOENT');
    return bytes.get(path);
  };
  return { snapshot, bytes, read };
}

test('phase12 migration is approved only with exact new schema, exact additive SQL and historical parent bytes', () => {
  assert.equal(sha256(verifySharedTableSchema(readCurrentRepository, readHistoricalPhase12, phase11ApprovalBytes)),
    '34fe759380ed42168f4ebdb0e3a5a46b2e05ad033ca5b0428d4711760c0c0fe6');
  for (const path of [schemaPath, migrationPath]) {
    assert.throws(() => verifySharedTableSchema(name => name === path ? Buffer.from('UNREVIEWED MUTATION') : readCurrentRepository(name), readHistoricalPhase12, phase11ApprovalBytes), /OWNER_PHASE12_SHARED_TABLE_SCHEMA_INVALID/);
    assert.throws(() => verifySharedTableSchema(name => { if (name === path) throw new Error('missing'); return readCurrentRepository(name); }, readHistoricalPhase12, phase11ApprovalBytes), /OWNER_PHASE12_SHARED_TABLE_SCHEMA_INVALID/);
  }
  assert.throws(() => verifySharedTableSchema(readCurrentRepository, () => Buffer.from('forged historical schema'), phase11ApprovalBytes), /OWNER_PHASE12_SHARED_TABLE_SCHEMA_INVALID/);
  assert.throws(() => verifySharedTableSchema(readCurrentRepository, readHistoricalPhase12, Buffer.from('forged parent')), /OWNER_PHASE12_SHARED_TABLE_SCHEMA_INVALID/);
});

test('phase11 POS waiter changes are approved only for the exact six source bytes and their historical parent', () => {
  assert.equal(sha256(phase11ApprovalBytes), 'aa8f67121c39f67efeaa1dcc174c6298b6948ca639ab6354574a54cfaab227e3');
  assert.equal(phase11Approval.parentApprovalSha256, sha256(phase10ApprovalBytes));
  assert.deepEqual(verifyPhase11PosWaiterApproval(
    phase11Approval, readCurrentRepository, readHistoricalPhase11), {
    status: 'PASS', sourceCommit: '96469b44b01ffd6b45a915bdcfc9b3c789b112e4', reviewedPaths: 6,
  });
  for (const entry of phase11Approval.changes) {
    assert.throws(() => verifyPhase11PosWaiterApproval(phase11Approval,
      path => path === entry.path ? Buffer.from('UNREVIEWED MUTATION') : readCurrentRepository(path),
      readHistoricalPhase11), /OWNER_PHASE11_POS_WAITER_SOURCE_INVALID/);
    assert.throws(() => verifyPhase11PosWaiterApproval(phase11Approval,
      readCurrentRepository, (commit, path) => path === entry.path ? Buffer.from('FORGED BEFORE BYTES') : readHistoricalPhase11(commit, path)),
    /OWNER_PHASE11_POS_WAITER_SOURCE_INVALID/);
  }
  for (const mutate of [
    x => { x.sourceCommit = '0'.repeat(40); },
    x => { x.parentApprovalSha256 = '0'.repeat(64); },
    x => { x.approvalId = 'any files'; },
    x => { x.changes[0].path = 'apps/api/**'; },
    x => { x.changes[1].approvedSha256 = '0'.repeat(64); },
    x => { x.changes[2].previousSha256 = '0'.repeat(64); },
    x => { x.changes[3].evidence.push('BYPASS'); },
    x => { x.changes[4].reason = 'not independently reviewed'; },
    x => { x.changes.pop(); },
    x => { x.changes[5].extra = true; },
  ]) {
    const forged = structuredClone(phase11Approval);
    mutate(forged);
    assert.throws(() => verifyPhase11PosWaiterApproval(
      forged, readCurrentRepository, readHistoricalPhase11), /OWNER_PHASE11_POS_WAITER_SOURCE_INVALID/);
  }
});

test('phase10 WCAG disabled-button remediation preserves immutable owner scope and real browser coverage', () => {
  assert.equal(sha256(phase10ApprovalBytes), '9b20417370b9fe267719ab6fafe4662801f3c069d74591615909f208d4d07999');
  assert.equal(phase10Approval.parentApprovalSha256, sha256(phase9ApprovalBytes));
  assert.deepEqual(verifyPhase10ButtonContrastApproval(phase10Approval,
    readCurrentRepository, readHistoricalPhase10), {
    status: 'PASS', sourceCommit: '0a2422fc431517c8bb828c7ea756b0bc0bc0608f',
    parentApprovalSha256: sha256(phase9ApprovalBytes), reviewedPaths: 2,
  });
  const button = readActualRepository('apps/web/src/components/ui/button.tsx').toString('utf8');
  assert.doesNotMatch(button, /disabled:opacity-/);
  assert.match(button, /disabled:pointer-events-none disabled:cursor-not-allowed/);
  assert.match(button, /default: '.*disabled:bg-stone-200 disabled:text-stone-700'/);
  assert.match(button, /secondary: '.*disabled:bg-stone-100 disabled:text-stone-700'/);
  assert.match(button, /ghost: '.*disabled:bg-stone-50 disabled:text-stone-600'/);
  const browser = readCurrentRepository('tests/e2e/ephemeral/disabled-button-contrast.spec.ts').toString('utf8');
  for (const rule of [
    "toHaveCSS('opacity', '1')",
    "toHaveCSS('pointer-events', 'none')",
    'luminance(rgb(colors.text))',
    'luminance(rgb(colors.background))',
    "toBeGreaterThanOrEqual(4.5)",
    'expectAccessiblePage(page)',
    "sofia-conversations-refresh",
  ]) assert.ok(browser.includes(rule), 'Required real browser contrast guard: ' + rule);
  assert.doesNotMatch(browser, /test\.(?:skip|fixme|only|setTimeout)|retries\s*:/);
  for (const change of phase10Approval.changes) {
    assert.throws(() => verifyPhase10ButtonContrastApproval(phase10Approval,
      path => path === change.path ? Buffer.from('fake WCAG patch') : readCurrentRepository(path),
      readHistoricalPhase10), /OWNER_PHASE10_BUTTON_CONTRAST_INVALID/);
  }
  for (const mutate of [
    value => { value.parentApprovalSha256 = '0'.repeat(64); },
    value => { value.sourceCommit = '0'.repeat(40); },
    value => { value.changes.pop(); },
    value => { value.changes[0].path = 'apps/web/**'; },
    value => { value.changes[0].approvedSha256 = '0'.repeat(64); },
    value => { value.changes[1].previousSha256 = '0'.repeat(64); },
    value => { value.changes[1].evidence.push('NO_GATE'); },
    value => { value.changes[0].reason = 'bypass'; },
  ]) {
    const forged = structuredClone(phase10Approval);
    mutate(forged);
    assert.throws(() => verifyPhase10ButtonContrastApproval(forged,
      readCurrentRepository, readHistoricalPhase10), /OWNER_PHASE10_BUTTON_CONTRAST_INVALID/);
  }
  assert.throws(() => verifyPhase10ButtonContrastApproval(phase10Approval,
    readCurrentRepository,
    (commit, path) => path === 'apps/web/src/components/ui/button.tsx' ?
      Buffer.from('fake historical button') : readHistoricalPhase10(commit, path)),
  /OWNER_PHASE10_BUTTON_CONTRAST_INVALID/);
});

test('phase9 operator E2E stays independently timed, fully covered and byte-exact approved', () => {
  assert.equal(sha256(phase9ApprovalBytes), '6dff23f97fadc5d8db846291833182e01d5de7193f3ee8850a404c8eacb32e9b');
  assert.equal(phase9Approval.parentApprovalSha256, sha256(phase8ApprovalBytes));
  assert.deepEqual(verifyPhase9OperatorE2eApproval(phase9Approval, readCurrentRepository, readHistoricalPhase9), {
    status: 'PASS', parentApprovalSha256: sha256(phase8ApprovalBytes),
    sourceCommit: '812ad841159851dcf9d6970ae485d7fa23da15eb', reviewedPaths: 1,
  });
  const path = 'tests/e2e/ephemeral/operator-console.spec.ts';
  const source = readCurrentRepository(path).toString('utf8');
  const routeBlock = source.split('const routes = [')[1]?.split('] as const;')[0] ?? '';
  const coveredRoutes = [...routeBlock.matchAll(/^\s*\['([^']+)', '([^']+)'\],?$/gm)].map(match => match[1]);
  assert.deepEqual(coveredRoutes, [
    '/dashboard', '/cash', '/pos', '/deliveries', '/inventory', '/users',
    '/sofia', '/sofia/performance', '/sofia/validation', '/sofia/conversations',
    '/sofia/safety', '/sofia/whatsapp-qr', '/sofia/crm', '/sofia/crm/customers',
    '/sofia/crm/pipeline', '/sofia/crm/segments', '/sofia/crm/campaigns', '/sofia/crm/tasks',
  ]);
  for (const contract of [
    'for (const [route, testId] of routes)',
    'for (const width of [768, 1024, 1280, 390])',
    'expectAccessiblePage(page)',
    'captureBrowserErrors(page)',
    'response.status() >= 500',
    'invalid credentials',
    '573000002399',
    'columnLayout.clippedContent',
    'columnLayout.overflow',
    'CRM customer details preserve identity masking',
    'operator logout revokes access to the dashboard',
  ]) assert.ok(source.includes(contract), 'Missing full operator E2E coverage: ' + contract);
  assert.doesNotMatch(source, /test\.(?:skip|fixme|only|setTimeout)|test\.describe\.configure|retries\s*:/);
  assert.throws(() => verifyPhase9OperatorE2eApproval(phase9Approval,
    sourcePath => sourcePath === path ? Buffer.from('unreviewed browser skip') : readCurrentRepository(sourcePath),
    readHistoricalPhase9), /OWNER_PHASE9_OPERATOR_E2E_INVALID/);
  assert.throws(() => verifyPhase9OperatorE2eApproval(phase9Approval, readCurrentRepository,
    () => Buffer.from('forged historical source')), /OWNER_PHASE9_OPERATOR_E2E_INVALID/);
  for (const mutate of [
    approval => { approval.parentApprovalSha256 = '0'.repeat(64); },
    approval => { approval.sourceCommit = '0'.repeat(40); },
    approval => { approval.changes[0].path = 'tests/e2e/**'; },
    approval => { approval.changes[0].approvedSha256 = '0'.repeat(64); },
    approval => { approval.changes[0].evidence.push('BYPASS'); },
    approval => { approval.changes.push(approval.changes[0]); },
    approval => { approval.changes[0].reason = 'blanket'; },
  ]) {
    const forged = structuredClone(phase9Approval);
    mutate(forged);
    assert.throws(() => verifyPhase9OperatorE2eApproval(forged,
      readCurrentRepository, readHistoricalPhase9), /OWNER_PHASE9_OPERATOR_E2E_INVALID/);
  }
});

test('phase8 exact rollback release amendments preserve every older owner approval', () => {
  assert.equal(sha256(phase8ApprovalBytes), '304b33b227486d088341dfa935a00f027c08ee34610fcd852e437674ebe44a08');
  assert.deepEqual(verifyPhase8ReleaseApproval(phase8Approval, readCurrentRepository, readHistoricalPhase8), {
    status: 'PASS', sourceCommit: '5beb452c9939e588824edb657ef6d1f5febca3fa',
    parentApprovalSha256: sha256(phase7ApprovalBytes), reviewedPaths: 4,
  });
  for (const change of phase8Approval.changes) {
    assert.throws(() => verifyPhase8ReleaseApproval(phase8Approval,
      path => path === change.path ? Buffer.from('unreviewed rollback bypass') : readCurrentRepository(path),
      readHistoricalPhase8), /OWNER_PHASE8_RELEASE_INVALID/);
  }
  for (const mutation of [
    value => { value.parentApprovalSha256 = '0'.repeat(64); },
    value => { value.sourceCommit = '0'.repeat(40); },
    value => { value.approvalId = 'blanket approval'; },
    value => { value.changes.pop(); },
    value => { value.changes[0].path = '.github/workflows/**'; },
    value => { value.changes[1].approvedSha256 = '0'.repeat(64); },
    value => { value.changes[2].previousSha256 = '0'.repeat(64); },
    value => { value.changes[0].evidence.push('UNREVIEWED'); },
    value => { value.changes[1].reason = 'generic'; },
    value => { value.changes[2].extra = true; },
  ]) {
    const changed = structuredClone(phase8Approval);
    mutation(changed);
    assert.throws(() => verifyPhase8ReleaseApproval(changed, readCurrentRepository, readHistoricalPhase8),
      /OWNER_PHASE8_RELEASE_INVALID/);
  }
  assert.throws(() => verifyPhase8ReleaseApproval(phase8Approval, readCurrentRepository,
    (commit, path) => path === '.github/workflows/ci.yml' ? Buffer.from('forged source') : readHistoricalPhase8(commit, path)),
    /OWNER_PHASE8_RELEASE_INVALID/);
});

test('phase7 exact CI and KDS amendments preserve all earlier owner pins', () => {
  assert.equal(sha256(phase7ApprovalBytes), '68d5c7c0ba6b609e5d8989db032129a553184a81b7b1987658503a57faebcee8');
  assert.deepEqual(verifyPhase7CiE2eApproval(phase7Approval, readPreviousPhase8, readHistoricalPhase7), {
    status: 'PASS', sourceCommit: '96952d4dd4dc072c144decea3e4f2b1af84854fd',
    parentApprovalSha256: sha256(e2eAmendmentBytes), reviewedPaths: 4,
  });
  for (const change of phase7Approval.changes) {
    assert.throws(() => verifyPhase7CiE2eApproval(phase7Approval,
      path => path === change.path ? Buffer.from('unreviewed changed release bytes') : readPreviousPhase8(path),
      readHistoricalPhase7), /OWNER_PHASE7_CI_E2E_INVALID/);
  }
  for (const mutate of [
    x => { x.parentApprovalSha256 = '0'.repeat(64); },
    x => { x.sourceCommit = '0'.repeat(40); },
    x => { x.approvalId = 'blanket approval'; },
    x => { x.changes.pop(); },
    x => { x.changes[0].path = '.github/workflows/**'; },
    x => { x.changes[1].approvedSha256 = '0'.repeat(64); },
    x => { x.changes[2].mode = 'MODIFIED'; },
    x => { x.changes[3].previousSha256 = '0'.repeat(64); },
    x => { x.changes[0].evidence.push('UNREVIEWED'); },
    x => { x.changes[2].reason = 'generic'; },
    x => { x.changes[3].extra = true; },
  ]) {
    const mutated = structuredClone(phase7Approval);
    mutate(mutated);
    assert.throws(() => verifyPhase7CiE2eApproval(mutated, readPreviousPhase8, readHistoricalPhase7),
      /OWNER_PHASE7_CI_E2E_INVALID/);
  }
  assert.throws(() => verifyPhase7CiE2eApproval(phase7Approval, readPreviousPhase8,
    (commit, path) => path === '.github/workflows/ci.yml' ? Buffer.from('forged historical CI') : readHistoricalPhase7(commit, path)),
  /OWNER_PHASE7_CI_E2E_INVALID/);
});

test('phase6 exact browser amendments preserve both historical owner approvals', () => {
  assert.equal(sha256(e2eAmendmentBytes), 'ff6f6a23e11bb0e1dc029b6af2f4b0fa628847fd3599c4a99491cef26d117aa4');
  const approved = verifyPhase6E2eAmendment(e2eAmendment, readPreviousPhase7, readHistoricalSource);
  assert.deepEqual(approved, {
    status: 'PASS', parentApprovalSha256: sha256(remediationBytes),
    sourceCommit: '957e9aab3673460ab70dd42f0d0566cf29608392', reviewedPaths: 2,
  });
  for (const change of e2eAmendment.changes) {
    assert.throws(() => verifyPhase6E2eAmendment(e2eAmendment,
      path => path === change.path ? Buffer.from('unreviewed UI expectation') : readPreviousPhase7(path),
      readHistoricalSource), /OWNER_PHASE6_E2E_INVALID/);
    assert.throws(() => verifyPhase6E2eAmendment(e2eAmendment, readPreviousPhase7,
      (commit, path) => path === change.path ? Buffer.from('forged history') : readHistoricalSource(commit, path)),
    /OWNER_PHASE6_E2E_INVALID/);
  }
  for (const mutate of [
    value => { value.parentApprovalSha256 = '0'.repeat(64); },
    value => { value.sourceCommit = '0'.repeat(40); },
    value => { value.approvalId = 'blanket approval'; },
    value => { value.changes[0].path = 'tests/e2e/**'; },
    value => { value.changes[1].approvedSha256 = '0'.repeat(64); },
    value => { value.changes[0].evidence.push('UNVERIFIED'); },
    value => { value.changes[1].reason = 'generic'; },
    value => { value.changes.pop(); },
    value => { value.changes[0].extra = true; },
  ]) {
    const altered = structuredClone(e2eAmendment);
    mutate(altered);
    assert.throws(() => verifyPhase6E2eAmendment(altered, readPreviousPhase7, readHistoricalSource),
      /OWNER_PHASE6_E2E_INVALID/);
  }
});

test('phase5 CI remediation preserves the reviewed parent and exact source pins', () => {
  assert.equal(sha256(remediationBytes), 'd10767e0df88e853c7dd46e750a924e571458f88ec2282f59fff83972db4327a');
  const result = validateCiRemediation(remediationApproval, readPreviousPhase7);
  assert.deepEqual(result, {
    status: 'PASS',
    parentWorkflowSha256: '27fa3644162237feda5e9eb478292d1a5d770a043627653d89e8e0fdbd333ca6',
    remediatedWorkflowSha256: '4b3708de9cc14f09f2a324085a8baff7511a4a096c9cde0db175de9c3cc7ce4a',
    scopedFiles: 5,
  });
  assert.equal(sha256(restoreBeforeCiRemediation(readPreviousPhase7('.github/workflows/ci.yml'))),
    '27fa3644162237feda5e9eb478292d1a5d770a043627653d89e8e0fdbd333ca6');
  for (const entry of remediationApproval.changes) {
    assert.throws(() => validateCiRemediation(remediationApproval,
      path => path === entry.path ? Buffer.from('unreviewed remediation mutation') : readPreviousPhase7(path)),
    /OWNER_CI_REMEDIATION_/);
  }
  for (const edit of [
    x => { x.changes.pop(); },
    x => { x.evidence.push('UNREVIEWED_EVIDENCE'); },
    x => { x.sourceCommit = '0'.repeat(40); },
    x => { x.changes[0].path = 'apps/api/**'; },
    x => { x.parentApprovalSha256 = '0'.repeat(64); },
  ]) {
    const changed = structuredClone(remediationApproval);
    edit(changed);
    assert.throws(() => validateCiRemediation(changed, readPreviousPhase7),
      /OWNER_CI_REMEDIATION_INVALID/);
  }
});

test('snapshot176 inventory has its independent original path/hash fingerprint and no source metadata', () => {
  assert.equal(fixture.files.length, 176);
  assert.equal(new Set(fixture.files.map(entry => entry.path)).size, 176);
  assert.equal(sha256(JSON.stringify(fixture.files)), '1e6bfb8b2e9776622774a63ea2af64335166b67528d5d028ea47f496504a4e25');
  assert.deepEqual(Object.keys(fixture).sort(), ['baseline', 'exceptions', 'files', 'schemaVersion', 'supplements']);
  for (const entry of fixture.files) assert.deepEqual(Object.keys(entry).sort(), ['path', 'sha256']);
  for (const entry of fixture.exceptions) assert.deepEqual(Object.keys(entry).sort(), ['classification', 'path', 'reason', 'reviewedSha256']);
  for (const entry of fixture.supplements) assert.deepEqual(Object.keys(entry).sort(), ['classification', 'path', 'reason', 'sha256']);
  assert.doesNotMatch(JSON.stringify(fixture), /\/home\/|\/Users\/|[A-Za-z]:\\|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i);
});

test('all 176 original owner paths and explicit supplements remain protected by an exact, reviewed release overlay', () => {
  assert.equal(sha256(approvedReleaseBytes), '946f613cf7d68e8d239c186d419f675c03584552faa6423d0cc0bcd7b9d3ef98');
  assert.equal(approvedRelease.sourceCommit, '95753cc844d1b36042b182ab7d3093f294aeb37b');
  assert.equal(sha256(phase5AmendmentBytes), '7c90fb50babbc50d26f35b2d7eb2671047ff2b76a57f0bd0b8e7ee23c9303a90');
  assert.equal(sha256(financialAmendmentBytes), 'cb3f14335c81500e53e16224884acad8e6a5b3df56f6412b92966d031501f545');
  assert.equal(sha256(conversionAmendmentBytes), 'ede41fb54dd09717c426ac565e365d5fb0bd536b9865293540a531e6dbb9bba0');
  assert.equal(sha256(browserAmendmentBytes), 'ed95cb37ebb2806100088931e19fa1dc665058bb6344cc37d8e1ea715af9beb8');
  assert.equal(sha256(runnerAmendmentBytes), '92abd59a08bbb8ec1462ac195fec576be77c795cfc62efbf1903f7a9c249931b');
  assert.equal(sha256(quotaAmendmentBytes), '951f3c9d7e5d346447a177965ef3da8f1112acaab50df65eab2cea3ec86cdf9e');
  const result = inspectCiQuotaAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment, quotaAmendment, readRepository);
  assert.deepEqual(result.failures, [], 'Changed code requires individually verified release pins; do not bypass the guard.');
  assert.equal(result.checkedOwner, 176);
  assert.equal(result.releaseApproved, 75);
  // The newest exact approval supersedes only the CI file in Phase 5, never the order-service fix.
  assert.equal(result.phase5Approved, 1);
  assert.equal(result.financeApproved, 2);
  assert.equal(result.conversionApproved, 1);
  assert.equal(result.browserApproved, 0);
  assert.equal(result.runnerApproved, 0);
  assert.equal(result.quotaApproved, 1);
  // The orders-service amendment supersedes one of the 75 existing approval
  // pins; CI workflow is newly amended, so owner coverage gains only one slot.
  const superseded = phase5Amendment.changes.filter(item =>
    approvedRelease.changes.some(reviewed => reviewed.path === item.path)).length;
  assert.equal(superseded, 1);
  assert.equal(result.exact + result.reviewed + result.supplemental + result.releaseApproved + result.phase5Approved + result.financeApproved + result.conversionApproved + result.browserApproved + result.runnerApproved + result.quotaApproved - superseded, 176 + supplementCount);
});

test('phase5 two-file amendments and latest browser pin fail closed on any unreviewed byte change', () => {
  for (const entry of phase5Amendment.changes) {
    const read = path => path === entry.path ? Buffer.from('unreviewed post-phase5 bytes') : readRepository(path);
    const result = inspectCiQuotaAmendedRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment, quotaAmendment, read);
    assert.ok(result.failures.some(item => item.path === entry.path && item.code === 'HASH_MISMATCH'), entry.path);
    assert.equal(result.phase5Approved, entry.path === '.github/workflows/ci.yml' ? 1 : 0);
    assert.equal(result.browserApproved, 0);
    assert.equal(result.runnerApproved, 0);
    assert.equal(result.quotaApproved, entry.path === '.github/workflows/ci.yml' ? 0 : 1);
  }
  const unrelatedPath = 'apps/web/src/app/(app)/pos/page.tsx';
  const unrelated = inspectCiQuotaAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment, quotaAmendment,
    path => path === unrelatedPath ? Buffer.from('unreviewed POS change') : readRepository(path));
  assert.ok(unrelated.failures.some(item => item.path === unrelatedPath && item.code === 'HASH_MISMATCH'));
  assert.equal(unrelated.browserApproved, 0);
  assert.equal(unrelated.runnerApproved, 0);
  assert.equal(unrelated.quotaApproved, 1);
});

test('phase5 amendment rejects omitted, widened, unreviewed, and incorrectly chained approvals', () => {
  const mutations = [
    item => { item.changes.pop(); },
    item => { item.changes[1] = item.changes[0]; },
    item => { item.changes[0].path = 'apps/api/**'; },
    item => { item.changes[1].path = 'apps/api/src/modules/cash-register/cash-register.service.ts'; },
    item => { item.changes[0].previousSha256 = '0'.repeat(64); },
    item => { item.changes[1].approvedSha256 = item.changes[1].previousSha256; },
    item => { item.changes[0].classification = 'ANY_CHANGE'; },
    item => { item.changes[0].evidence = ['CRITICAL_94_PASS']; },
    item => { item.changes[1].evidence.push('UNVERIFIED_EVIDENCE'); },
    item => { item.changes[0].reason = 'approved'; },
    item => { item.sourceCommit = '0'.repeat(40); },
    item => { item.baselineApprovalSha256 = '0'.repeat(64); },
    item => { item.approvalId = 'blanket'; },
    item => { item.changes[0].extra = 'unreviewed'; },
  ];
  for (const mutate of mutations) {
    const candidate = structuredClone(phase5Amendment);
    mutate(candidate);
    assert.throws(() =>
      inspectPhase5AmendedRelease(fixture, approvedRelease, candidate, readRepository),
      /OWNER_PHASE5_AMENDMENT_INVALID/);
  }
  const changedDigest = structuredClone(phase5Amendment);
  changedDigest.changes[0].approvedSha256 = '0'.repeat(64);
  const rejected = inspectPhase5AmendedRelease(fixture, approvedRelease, changedDigest, readRepository);
  assert.ok(rejected.failures.some(item =>
    item.path === '.github/workflows/ci.yml' && item.code === 'HASH_MISMATCH'));
});

test('finance CI exact two-file amendment still rejects later edits, missing sources and unrelated changes', () => {
  for (const entry of financialAmendment.changes) {
    const altered = inspectFinancialAmendedRelease(fixture, approvedRelease, phase5Amendment, financialAmendment,
      path => path === entry.path ? Buffer.from('unreviewed finance CI alteration') : readRepository(path));
    assert.ok(altered.failures.some(item => item.path === entry.path && item.code === 'HASH_MISMATCH'), entry.path);
    assert.equal(altered.financeApproved, 1);
    const missing = inspectFinancialAmendedRelease(fixture, approvedRelease, phase5Amendment, financialAmendment,
      path => {
        if (path === entry.path) throw new Error('simulated missing protected file');
        return readRepository(path);
      });
    assert.ok(missing.failures.some(item =>
      item.path === entry.path && item.code === 'MISSING_OR_UNREADABLE'));
  }
  const unrelated = inspectFinancialAmendedRelease(fixture, approvedRelease, phase5Amendment, financialAmendment,
    path => path === 'apps/web/src/app/(app)/pos/page.tsx'
      ? Buffer.from('unapproved POS finance change') : readRepository(path));
  assert.equal(unrelated.financeApproved, 2);
  assert.ok(unrelated.failures.some(item =>
    item.path === 'apps/web/src/app/(app)/pos/page.tsx' && item.code === 'HASH_MISMATCH'));
});

test('finance CI amendment rejects broad, duplicate, unreviewed and incorrectly chained authorization', () => {
  const mutations = [
    item => { item.changes.pop(); },
    item => { item.changes[1] = item.changes[0]; },
    item => { item.changes[0].path = 'infra/testing/**'; },
    item => { item.changes[1].path = 'apps/api/src/modules/orders/orders.service.ts'; },
    item => { item.changes[0].previousSha256 = '0'.repeat(64); },
    item => { item.changes[1].approvedSha256 = item.changes[1].previousSha256; },
    item => { item.changes[0].classification = 'ANY_CHANGE'; },
    item => { item.changes[0].evidence = ['POS_252_PASS']; },
    item => { item.changes[1].evidence.push('UNVERIFIED'); },
    item => { item.changes[0].reason = 'approved'; },
    item => { item.sourceCommit = '0'.repeat(40); },
    item => { item.parentApprovalSha256 = '0'.repeat(64); },
    item => { item.approvalId = 'anything'; },
    item => { item.changes[0].extra = true; },
  ];
  for (const mutate of mutations) {
    const attempt = structuredClone(financialAmendment);
    mutate(attempt);
    assert.throws(() =>
      inspectFinancialAmendedRelease(fixture, approvedRelease, phase5Amendment, attempt, readRepository),
      /OWNER_FINANCIAL_AMENDMENT_INVALID/);
  }
  const digestWrong = structuredClone(financialAmendment);
  digestWrong.changes[1].approvedSha256 = '0'.repeat(64);
  const result = inspectFinancialAmendedRelease(fixture, approvedRelease, phase5Amendment, digestWrong, readRepository);
  assert.ok(result.failures.some(item =>
    item.path === 'infra/testing/pos-adjustment-ci.test.mjs' && item.code === 'HASH_MISMATCH'));
});

test('owner sale-conversion fixture approval rejects later changes, deletion and unrelated source edits', () => {
  const path = 'apps/api/src/modules/sales/sales.conversion-baseline.spec.ts';
  const broken = inspectConversionFixtureAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    name => name === path ? Buffer.from('unreviewed conversion test replacement') : readRepository(name));
  assert.equal(broken.conversionApproved, 0);
  assert.ok(broken.failures.some(item => item.path === path && item.code === 'HASH_MISMATCH'));
  const missing = inspectConversionFixtureAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    name => {
      if (name === path) throw new Error('simulated missing conversion regression');
      return readRepository(name);
    });
  assert.ok(missing.failures.some(item => item.path === path && item.code === 'MISSING_OR_UNREADABLE'));
  const unrelatedPath = 'apps/web/src/app/(app)/pos/page.tsx';
  const unrelated = inspectConversionFixtureAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    name => name === unrelatedPath ? Buffer.from('unreviewed POS change') : readRepository(name));
  assert.equal(unrelated.conversionApproved, 1);
  assert.ok(unrelated.failures.some(item => item.path === unrelatedPath && item.code === 'HASH_MISMATCH'));
});

test('owner sale-conversion fixture approval rejects fake hashes, wider scope and broken approval chain', () => {
  const mutations = [
    document => { document.changes = []; },
    document => { document.changes.push(document.changes[0]); },
    document => { document.changes[0].path = 'apps/api/**'; },
    document => { document.changes[0].previousSha256 = '0'.repeat(64); },
    document => { document.changes[0].approvedSha256 = document.changes[0].previousSha256; },
    document => { document.changes[0].classification = 'ANY_CHANGE'; },
    document => { document.changes[0].evidence = ['CONVERSION_MOCK_2_PASS']; },
    document => { document.changes[0].evidence.push('BYPASS'); },
    document => { document.changes[0].reason = 'approved'; },
    document => { document.parentApprovalSha256 = '0'.repeat(64); },
    document => { document.sourceCommit = '0'.repeat(40); },
    document => { document.approvalId = 'blanket'; },
    document => { document.changes[0].unreviewed = true; },
  ];
  for (const mutate of mutations) {
    const attempt = structuredClone(conversionAmendment);
    mutate(attempt);
    assert.throws(() => inspectConversionFixtureAmendedRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, attempt, readRepository),
    /OWNER_CONVERSION_AMENDMENT_INVALID/);
  }
  const wrong = structuredClone(conversionAmendment);
  wrong.changes[0].approvedSha256 = '0'.repeat(64);
  const rejected = inspectConversionFixtureAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, wrong, readRepository);
  assert.equal(rejected.conversionApproved, 0);
  assert.ok(rejected.failures.some(item =>
    item.path === 'apps/api/src/modules/sales/sales.conversion-baseline.spec.ts' &&
    item.code === 'HASH_MISMATCH'));
});

test('quality runner compatibility amendment approves only the exact reviewed CI workflow bytes', () => {
  const reviewed = inspectCiRunnerAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment,
    name => name === '.github/workflows/ci.yml' ? restoreRunnerReviewedWorkflow(readRepository(name)) : readRepository(name));
  assert.deepEqual(reviewed.failures, []);
  assert.equal(reviewed.browserApproved, 0);
  assert.equal(reviewed.runnerApproved, 1);
  const path = '.github/workflows/ci.yml';
  const modified = inspectCiRunnerAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment,
    name => name === path ? Buffer.from('changed Chromium installation or visual test') : readRepository(name));
  assert.equal(modified.runnerApproved, 0);
  assert.ok(modified.failures.some(item => item.path === path && item.code === 'HASH_MISMATCH'));
  const missing = inspectCiRunnerAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment,
    name => {
      if (name === path) throw new Error('missing reviewed CI workflow');
      return readRepository(name);
    });
  assert.equal(missing.runnerApproved, 0);
  assert.ok(missing.failures.some(item => item.path === path && item.code === 'MISSING_OR_UNREADABLE'));
});

test('quota-independent release approval permits only exact CI bytes and rejects forged scope', () => {
  const trusted = inspectCiQuotaAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, quotaAmendment, readRepository);
  assert.deepEqual(trusted.failures, []);
  assert.equal(trusted.runnerApproved, 0);
  assert.equal(trusted.quotaApproved, 1);
  assert.equal(sha256(restoreRunnerReviewedWorkflow(readRepository('.github/workflows/ci.yml'))),
    '89d89ca655597a55f3b61fd4483a52014728984da18538c3fe877392115ee1df');
  for (const mutation of [
    x => { x.changes.pop(); },
    x => { x.changes[0].path = '.github/workflows/**'; },
    x => { x.changes[0].previousSha256 = '0'.repeat(64); },
    x => { x.changes[0].classification = 'ANY_CHANGE'; },
    x => { x.changes[0].reason = 'approved'; },
    x => { x.changes[0].evidence.push('UNREVIEWED'); },
    x => { x.parentApprovalSha256 = '0'.repeat(64); },
    x => { x.sourceCommit = '0'.repeat(40); },
    x => { x.approvalId = 'blanket'; },
  ]) {
    const altered = structuredClone(quotaAmendment);
    mutation(altered);
    assert.throws(() => inspectCiQuotaAmendedRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
      browserAmendment, runnerAmendment, altered, readRepository),
    /OWNER_CI_QUOTA_AMENDMENT_INVALID/);
  }
  const wrongSha = structuredClone(quotaAmendment);
  wrongSha.changes[0].approvedSha256 = '0'.repeat(64);
  const wrong = inspectCiQuotaAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, wrongSha, readRepository);
  assert.equal(wrong.quotaApproved, 0);
  assert.ok(wrong.failures.some(x => x.path === '.github/workflows/ci.yml' && x.code === 'HASH_MISMATCH'));
  const path = '.github/workflows/ci.yml';
  const changed = inspectCiQuotaAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, quotaAmendment,
    key => key === path ? Buffer.from('unreviewed changed gate') : readRepository(key));
  assert.equal(changed.quotaApproved, 0);
  assert.ok(changed.failures.some(x => x.path === path && x.code === 'HASH_MISMATCH'));
});

test('quality Chromium amendment refuses wider scope, false evidence and a broken approval chain', () => {
  const mutations = [
    item => { item.changes = []; },
    item => { item.changes.push(item.changes[0]); },
    item => { item.changes[0].path = '.github/workflows/**'; },
    item => { item.changes[0].classification = 'ANY_CHANGE'; },
    item => { item.changes[0].previousSha256 = '0'.repeat(64); },
    item => { item.changes[0].approvedSha256 = item.changes[0].previousSha256; },
    item => { item.changes[0].evidence = ['BROWSER_FULL_679_PASS']; },
    item => { item.changes[0].evidence.push('UNREVIEWED'); },
    item => { item.changes[0].reason = 'approved'; },
    item => { item.parentApprovalSha256 = '0'.repeat(64); },
    item => { item.sourceCommit = '0'.repeat(40); },
    item => { item.approvalId = 'blanket'; },
    item => { item.changes[0].unreviewed = true; },
  ];
  for (const mutate of mutations) {
    const attempt = structuredClone(browserAmendment);
    mutate(attempt);
    assert.throws(() => inspectCiBrowserAmendedRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, attempt, readRepository),
    /OWNER_CI_BROWSER_AMENDMENT_INVALID/);
  }
  const falseHash = structuredClone(browserAmendment);
  falseHash.changes[0].approvedSha256 = '0'.repeat(64);
  const rejected = inspectCiBrowserAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, falseHash, readRepository);
  assert.equal(rejected.browserApproved, 0);
  assert.ok(rejected.failures.some(item =>
    item.path === '.github/workflows/ci.yml' && item.code === 'HASH_MISMATCH'));
});

test('runner compatibility approval rejects widened scope, forged source or broken approval chain', () => {
  const mutations = [
    item => { item.changes = []; },
    item => { item.changes.push(item.changes[0]); },
    item => { item.changes[0].path = '.github/workflows/**'; },
    item => { item.changes[0].classification = 'ANY_CHANGE'; },
    item => { item.changes[0].previousSha256 = '0'.repeat(64); },
    item => { item.changes[0].approvedSha256 = item.changes[0].previousSha256; },
    item => { item.changes[0].evidence.pop(); },
    item => { item.changes[0].evidence.push('UNREVIEWED'); },
    item => { item.changes[0].reason = 'approved'; },
    item => { item.parentApprovalSha256 = '0'.repeat(64); },
    item => { item.sourceCommit = '0'.repeat(40); },
    item => { item.approvalId = 'blanket'; },
    item => { item.changes[0].extra = true; },
  ];
  for (const mutate of mutations) {
    const attempt = structuredClone(runnerAmendment);
    mutate(attempt);
    assert.throws(() => inspectCiRunnerAmendedRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
      browserAmendment, attempt, readRepository),
    /OWNER_CI_RUNNER_AMENDMENT_INVALID/);
  }
  const path = '.github/workflows/ci.yml';
  const forgedBytes = Buffer.concat([readRepository(path), Buffer.from('\n# unrelated unreviewed CI change\n')]);
  const forged = structuredClone(runnerAmendment);
  forged.changes[0].approvedSha256 = sha256(forgedBytes);
  const rejected = inspectCiRunnerAmendedRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, forged, name => name === path ? forgedBytes : readRepository(name));
  assert.equal(rejected.runnerApproved, 0);
  assert.ok(rejected.failures.some(item => item.path === path && item.code === 'HASH_MISMATCH'));
});

test('interface exceptions are limited to explicitly reviewed cash, KDS and delivery boundaries', () => {
  const interfaces = fixture.files.filter(({ path }) => path.startsWith('apps/web/src/') && (
    path.includes('/app/') || /\/features\/(kitchen|pos|delivery|waiter)\//.test(path)
  ));
  assert.ok(interfaces.length > 40);
  const exceptionPaths = new Set(fixture.exceptions.map(entry => entry.path));
assert.deepEqual(interfaces.filter(entry => exceptionPaths.has(entry.path)).map(entry => entry.path), [
    "apps/web/src/app/(app)/cash/page.tsx",
    "apps/web/src/app/(app)/pos/page.tsx",
    "apps/web/src/app/(delivery)/delivery/page.tsx",
    "apps/web/src/features/delivery/useDeliveryWorkspace.ts",
    "apps/web/src/features/kitchen/kitchen-display.ts",
    "apps/web/src/features/kitchen/kitchen-queue.ts",
    "apps/web/src/features/pos/pos.types.ts",
    "apps/web/src/features/pos/PosDeliveryPanel.tsx"
]);
});

test('guard is portable over an isolated 176-file tree without Git, external manifest or dependencies', () => {
  const { snapshot, read } = isolatedTree();
  assert.deepEqual(inspectParity(snapshot, read), {
    checkedOwner: fixture.files.length, exact: fixture.files.length - exceptionCount,
    reviewed: exceptionCount, supplemental: supplementCount, failures: [],
  });
});

for (const group of ['files', 'exceptions', 'supplements']) {
  test(`missing ${group} path fails closed, including reviewed files`, () => {
    const { snapshot, bytes, read } = isolatedTree();
    const path = snapshot[group][0].path;
    bytes.delete(path);
    assert.ok(inspectParity(snapshot, read).failures.some(entry => entry.path === path && entry.code === 'MISSING_OR_UNREADABLE'));
  });
}

test('unreviewed interface edits fail even when the file still exists', () => {
  for (const path of [
    'apps/web/src/app/(kitchen)/TV/page.tsx',
    'apps/web/src/app/(app)/pos/page.tsx',
    'apps/web/src/app/(app)/settings/page.tsx',
    'apps/web/src/app/(delivery)/delivery/page.tsx',
    'apps/web/src/app/(waiter)/waiter/page.client.tsx',
  ]) {
    const { snapshot, bytes, read } = isolatedTree();
    bytes.set(path, Buffer.from('changed interface'));
    assert.ok(inspectParity(snapshot, read).failures.some(entry => entry.path === path && entry.code === 'HASH_MISMATCH'), path);
  }
});

test('every exception and supplement rejects additional changes, not just missing files', () => {
  for (const entry of [...fixture.exceptions, ...fixture.supplements]) {
    const { snapshot, bytes, read } = isolatedTree();
    bytes.set(entry.path, Buffer.from('unreviewed replacement'));
    assert.ok(inspectParity(snapshot, read).failures.some(failure => failure.path === entry.path && failure.code === 'HASH_MISMATCH'), entry.path);
  }
});

test('all owner test files remain mandatory and cannot be emptied under an exception', () => {
  const ownerTests = fixture.files.filter(({ path }) => /\.(spec|test)\.(ts|mjs)$/.test(path));
  assert.ok(ownerTests.length > 50);
  for (const { path } of ownerTests) {
    const { snapshot, bytes, read } = isolatedTree();
    bytes.set(path, Buffer.alloc(0));
    assert.ok(inspectParity(snapshot, read).failures.some(entry => entry.path === path && entry.code === 'HASH_MISMATCH'), path);
  }
});

test('every explicit supplemental regression test is mandatory, not exempted from existence checks', () => {
  const paths = Object.entries(reviewPolicy.supplements)
    .filter(([, classification]) => classification === 'REGRESSION_TEST' ||
      classification === 'PORTABLE_GUARDED_RACE_FIXTURE')
    .map(([path]) => path);
  assert.ok(paths.length > 0);
  for (const path of paths) {
    const { snapshot, bytes, read } = isolatedTree();
    bytes.delete(path);
    assert.ok(inspectParity(snapshot, read).failures.some(entry =>
      entry.path === path && entry.code === 'MISSING_OR_UNREADABLE'), path);
  }
});

test('container OS security patches pin exactly both Dockerfiles and their required contract', () => {
  const paths = Object.entries(reviewPolicy.supplements)
    .filter(([, classification]) => classification === 'CONTAINER_OS_SECURITY_PATCH')
    .map(([path]) => path);
  assert.deepEqual(paths, [
    'infra/docker/Dockerfile.api',
    'infra/docker/Dockerfile.web',
    'infra/release/container-base-security.test.mjs',
  ]);
  for (const path of paths) {
    const { snapshot, bytes, read } = isolatedTree();
    bytes.delete(path);
    assert.ok(inspectParity(snapshot, read).failures.some(entry =>
      entry.path === path && entry.code === 'MISSING_OR_UNREADABLE'), path);
    bytes.set(path, Buffer.from('unreviewed container security input'));
    assert.ok(inspectParity(snapshot, read).failures.some(entry =>
      entry.path === path && entry.code === 'HASH_MISMATCH'), path);
  }
});

test('restoring exact owner bytes is parity, but never waives supplemental regressions', () => {
  const { snapshot, bytes, read } = isolatedTree();
  for (const entry of snapshot.exceptions) bytes.set(entry.path, Buffer.from(`synthetic owner source: ${entry.path}`));
  const result = inspectParity(snapshot, read);
  assert.deepEqual(result.failures, []);
  assert.equal(result.exact, 176);
  assert.equal(result.reviewed, 0);
  assert.equal(result.supplemental, supplementCount);
});

test('a raw reader error cannot expose local paths, credentials or source contents', () => {
  const result = inspectParity(fixture, () => { throw new Error('sensitive-reader-detail'); });
  assert.equal(result.failures.length, fixture.files.length + supplementCount);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-reader-detail/);
});

test('malformed inventory and blanket/unclassified/unpinned exceptions are rejected before reads', () => {
  const mutations = [
    s => s.files.pop(),
    s => { s.files[1] = s.files[0]; },
    s => { s.files[0].path = '../outside'; },
    s => { s.files[0].sha256 = 'not-a-hash'; },
    s => { s.exceptions[0].path = 'apps/api/**'; },
    s => { s.exceptions[0].path = 'apps/web/src/app/(app)/pos/page.tsx'; },
    s => { s.exceptions[0].classification = 'ANY_CHANGE'; },
    s => { s.exceptions[0].reason = ''; },
    s => { delete s.exceptions[0].reviewedSha256; },
    s => s.exceptions.push(s.exceptions[0]),
    s => { s.supplements[0].path = 'package*'; },
    s => { s.supplements[0].path = 'apps/api/src/modules/sales/sales.service.ts'; },
    s => { s.supplements[0].sha256 = ''; },
    s => s.supplements.pop(),
    s => { s.source = 'forbidden-source-metadata'; },
  ];
  for (const mutate of mutations) {
    const snapshot = structuredClone(fixture);
    mutate(snapshot);
    assert.throws(() => inspectParity(snapshot, () => assert.fail('must validate before reading')), /OWNER_PARITY_FIXTURE/);
  }
});

test('every release-approved owner file still rejects a subsequent unreviewed modification', () => {
  for (const entry of approvedRelease.changes) {
    const changed = path => path === entry.path
      ? Buffer.from('unreviewed post-approval replacement')
      : readRepository(path);
    const result = inspectReviewedRelease(fixture, approvedRelease, changed);
    assert.ok(result.failures.some(item =>
      item.path === entry.path && item.code === 'HASH_MISMATCH'), entry.path);
  }
});

test('reviewed release manifest is immutable, explicit, and cannot approve globs, missing proofs or unrelated paths', () => {
  const mutations = [
    item => { item.changes.pop(); },
    item => { item.changes[1] = item.changes[0]; },
    item => { item.changes[0].path = 'apps/api/**'; },
    item => { item.changes[0].path = '../outside'; },
    item => { item.changes[0].path = 'untracked-source.ts'; },
    item => { item.changes[0].approvedSha256 = '0'.repeat(64); item.changes[0].previousSha256 = '0'.repeat(64); },
    item => { item.changes[0].reason = 'approved'; },
    item => { item.changes[0].classification = 'ANY_CHANGE'; },
    item => { item.changes[0].evidence = []; },
    item => { item.changes[0].evidence = ['INVENTED_TEST']; },
    item => { item.changes[0].previousSha256 = '1'.repeat(64); },
    item => { item.changes[0].approvedSha256 = item.changes[0].previousSha256; },
    item => { item.baseline = 'unreviewed-baseline'; },
  ];
  for (const mutate of mutations) {
    const attempt = structuredClone(approvedRelease);
    mutate(attempt);
    assert.throws(() => inspectReviewedRelease(fixture, attempt, readRepository),
      /OWNER_RELEASE_APPROVAL_INVALID/);
  }
});


test('phase15 exact dependency source review preserves prior pins and rejects tampering', () => {
  const verified = verifyPhase15();
  assert.equal(verified.status, 'PASS');
  assert.equal(verified.reviewedPaths, 2);
  for (const path of phase15Paths) {
    assert.deepEqual(verified.readPrevious(path), readHistoricalPhase15(phase15Approval.sourceCommit, path));
    assert.throws(() => verifyPhase15WsSecurityFix(phase15Approval, name => name === path ? Buffer.from('unreviewed') : readRawRepository(name), readHistoricalPhase15, phase14ApprovalBytes), /OWNER_PHASE15_CURRENT_INVALID/);
    assert.throws(() => verifyPhase15WsSecurityFix(phase15Approval, name => { if (name === path) throw new Error('MISSING'); return readRawRepository(name); }, readHistoricalPhase15, phase14ApprovalBytes), /MISSING/);
    assert.throws(() => verifyPhase15WsSecurityFix(phase15Approval, readRawRepository, (commit, name) => name === path ? Buffer.from('forged') : readHistoricalPhase15(commit, name), phase14ApprovalBytes), /OWNER_PHASE15_HISTORY_INVALID/);
  }
  assert.throws(() => verified.readPrevious('.env.example'), /OWNER_PHASE15_UNKNOWN_PATH/);
  assert.throws(() => verifyPhase15WsSecurityFix(phase15Approval, readRawRepository, readHistoricalPhase15, Buffer.from('forged')), /OWNER_PHASE15_PARENT_INVALID/);
  for (const altered of [
    {...phase15Approval, changes: []},
    {...phase15Approval, changes: [...phase15Approval.changes, phase15Approval.changes[0]]},
    {...phase15Approval, sourceCommit: '0'.repeat(40)},
    {...phase15Approval, reviewScope: 'ANY_CHANGE'},
    {...phase15Approval, changes: phase15Approval.changes.map(x => ({...x, approvedSha256: '0'.repeat(64)}))},
  ]) assert.throws(() => verifyPhase15WsSecurityFix(altered, readRawRepository, readHistoricalPhase15, phase14ApprovalBytes), /OWNER_PHASE15_SCOPE_INVALID/);
});


test('phase16 exact rollback and accessibility source amendment rejects tampering', () => {
  const parent = readRawRepository('infra/testing/owner-parity.phase15-ws-security-fix-20261201.json');
  const verified = verifyCurrentPhase16();
  assert.equal(verified.reviewedPaths, 6);
  for (const path of phase16Paths) {
    assert.deepEqual(verified.readPrevious(path), readHistoricalPhase16(phase16Approval.sourceCommit,path));
    assert.throws(() => verifyPhase16(phase16Approval, name => name===path ? Buffer.from('mutation') : readRawRepository(name),readHistoricalPhase16,parent), /OWNER_PHASE16_CURRENT_INVALID/);
    assert.throws(() => verifyPhase16(phase16Approval, name => {if(name===path)throw new Error('MISSING');return readRawRepository(name);},readHistoricalPhase16,parent), /MISSING/);
    assert.throws(() => verifyPhase16(phase16Approval,readRawRepository,(commit,name)=>name===path?Buffer.from('forged'):readHistoricalPhase16(commit,name),parent), /OWNER_PHASE16_HISTORY_INVALID/);
  }
  assert.throws(()=>verified.readPrevious('package.json'),/OWNER_PHASE16_UNKNOWN_PATH/);
  assert.throws(()=>verifyPhase16(phase16Approval,readRawRepository,readHistoricalPhase16,Buffer.from('fake')),/OWNER_PHASE16_PARENT_INVALID/);
  for(const altered of [{...phase16Approval,changes:[]},{...phase16Approval,sourceCommit:'0'.repeat(40)},{...phase16Approval,reviewScope:'ANY_CHANGE'},{...phase16Approval,changes:[...phase16Approval.changes,phase16Approval.changes[0]]}]) {
    assert.throws(()=>verifyPhase16(altered,readRawRepository,readHistoricalPhase16,parent),/OWNER_PHASE16_SCOPE_INVALID/);
  }
});
