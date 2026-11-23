// Run from any directory: node --test <checkout>/infra/testing/owner-parity.test.mjs
// Node built-ins only. This checks source integrity, not runtime/DB/provider health.
import assert from 'node:assert/strict';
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
import { inspectPhase6E2eRelease, validatePhase6E2eAmendment } from './owner-parity.phase6-e2e.mjs';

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
const phase6E2eBytes = readFileSync(new URL('./owner-parity.phase6-e2e-20261123.json', import.meta.url));
const phase6E2e = JSON.parse(phase6E2eBytes.toString('utf8'));
const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const exceptionCount = Object.keys(reviewPolicy.exceptions).length;
const supplementCount = Object.keys(reviewPolicy.supplements).length;

function readRepository(path) {
  const target = resolve(root, path);
  if (!lstatSync(target).isFile()) throw new Error('NOT_REGULAR_FILE');
  const inside = relative(root, realpathSync(target));
  if (inside === '..' || inside.startsWith(`..${sep}`) || resolve(root, inside) !== target) {
    throw new Error('OUTSIDE_CHECKOUT');
  }
  return readFileSync(target);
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
  assert.equal(sha256(phase6E2eBytes), '5953630df433030bb7898d4ac1dd690064f0a6a9a1a600c73c496259f5d77647');
  const result = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment,
    runnerAmendment, phase6E2e, readRepository);
  assert.deepEqual(result.failures, [], 'Changed code requires individually verified release pins; do not bypass the guard.');
  assert.equal(result.checkedOwner, 176);
  assert.equal(result.releaseApproved, 75);
  // The newest exact approval supersedes only the CI file in Phase 5, never the order-service fix.
  assert.equal(result.phase5Approved, 1);
  assert.equal(result.financeApproved, 2);
  assert.equal(result.conversionApproved, 1);
  assert.equal(result.browserApproved, 0);
  assert.equal(result.runnerApproved, 1);
  assert.equal(result.phase6E2eApproved, 1);
  assert.equal(result.phase6WorkflowApproved, 1);
  // The orders-service amendment supersedes one of the 75 existing approval
  // pins; CI workflow is newly amended, so owner coverage gains only one slot.
  const superseded = phase5Amendment.changes.filter(item =>
    approvedRelease.changes.some(reviewed => reviewed.path === item.path)).length;
  assert.equal(superseded, 1);
  // Phase 6 supersedes one release-approved E2E test and one runner workflow
  // pin, with no change to the number of owner-protected sources.
  assert.equal(result.exact + result.reviewed + result.supplemental + result.releaseApproved + result.phase5Approved + result.financeApproved + result.conversionApproved + result.browserApproved + result.runnerApproved + result.phase6E2eApproved + result.phase6WorkflowApproved - superseded - 2, 176 + supplementCount);
});

test('Phase 6 E2E amendment accepts only the audited SHA and rejects a later test edit', () => {
  const path = 'tests/e2e/ephemeral/kitchen-tv-served.spec.ts';
  const clean = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, phase6E2e, readRepository);
  assert.deepEqual(clean.failures, []);
  assert.equal(clean.phase6E2eApproved, 1);
  for (const content of [Buffer.from('unreviewed KDS test'), Buffer.alloc(0)]) {
    const altered = inspectPhase6E2eRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
      browserAmendment, runnerAmendment, phase6E2e,
      filename => filename === path ? content : readRepository(filename));
    assert.ok(altered.failures.some(entry => entry.path === path && entry.code === 'HASH_MISMATCH'));
    assert.equal(altered.phase6E2eApproved, 0);
  }
  const missing = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, phase6E2e,
    filename => { if (filename === path) throw new Error('missing KDS test'); return readRepository(filename); });
  assert.ok(missing.failures.some(entry => entry.path === path && entry.code === 'MISSING_OR_UNREADABLE'));
  const workflowPath = '.github/workflows/ci.yml';
  const badWorkflow = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, phase6E2e,
    filename => filename === workflowPath ? Buffer.from('unreviewed rollback baseline') : readRepository(filename));
  assert.equal(badWorkflow.phase6WorkflowApproved, 0);
  assert.ok(badWorkflow.failures.some(item => item.path === workflowPath && item.code === 'HASH_MISMATCH'));

  const unrelated = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment,
    browserAmendment, runnerAmendment, phase6E2e,
    filename => filename === 'apps/web/src/app/(app)/pos/page.tsx'
      ? Buffer.from('unapproved commercial POS') : readRepository(filename));
  assert.ok(unrelated.failures.some(entry => entry.code === 'HASH_MISMATCH'));
});

test('Phase 6 E2E exact approval rejects malformed, broadened and forged evidence', () => {
  const alterations = [
    item => { item.changes = []; },
    item => { item.changes.push(item.changes[0]); },
    item => { item.changes[0].path = 'tests/e2e/**'; },
    item => { item.changes[0].classification = 'UNRESTRICTED'; },
    item => { item.changes[0].previousSha256 = '0'.repeat(64); },
    item => { item.changes[0].approvedSha256 = item.changes[0].previousSha256; },
    item => { item.changes[0].reason = 'auto-approved'; },
    item => { item.changes[0].evidence = []; },
    item => { item.changes[0].evidence.push('DISABLE_PRIVACY_CHECKS'); },
    item => { item.sourceCommit = '0'.repeat(40); },
    item => { item.parentApprovalSha256 = '0'.repeat(64); },
    item => { item.approvalId = 'blanket'; },
    item => { item.changes[0].unreviewed = true; },
  ];
  const forgedDigest = structuredClone(phase6E2e);
  forgedDigest.changes[1].approvedSha256 = '0'.repeat(64);
  const forging = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment,
    runnerAmendment, forgedDigest, readRepository);
  assert.equal(forging.phase6E2eApproved, 0);
  assert.ok(forging.failures.some(item => item.path === 'tests/e2e/ephemeral/kitchen-tv-served.spec.ts' &&
    item.code === 'HASH_MISMATCH'));
  for (const change of alterations) {
    const attempt = structuredClone(phase6E2e);
    change(attempt);
    assert.throws(() => validatePhase6E2eAmendment(attempt), /OWNER_PHASE6_E2E_AMENDMENT_INVALID/);
  }
});

test('phase5 two-file amendments and latest browser pin fail closed on any unreviewed byte change', () => {
  for (const entry of phase5Amendment.changes) {
    const read = path => path === entry.path ? Buffer.from('unreviewed post-phase5 bytes') : readRepository(path);
    const result = inspectPhase6E2eRelease(
      fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment, phase6E2e, read);
    assert.ok(result.failures.some(item => item.path === entry.path && item.code === 'HASH_MISMATCH'), entry.path);
    assert.equal(result.phase5Approved, entry.path === '.github/workflows/ci.yml' ? 1 : 0);
    assert.equal(result.browserApproved, 0);
    assert.equal(result.runnerApproved, entry.path === '.github/workflows/ci.yml' ? 0 : 1);
    assert.equal(result.phase6WorkflowApproved, entry.path === '.github/workflows/ci.yml' ? 0 : 1);
  }
  const unrelatedPath = 'apps/web/src/app/(app)/pos/page.tsx';
  const unrelated = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment, runnerAmendment, phase6E2e,
    path => path === unrelatedPath ? Buffer.from('unreviewed POS change') : readRepository(path));
  assert.ok(unrelated.failures.some(item => item.path === unrelatedPath && item.code === 'HASH_MISMATCH'));
  assert.equal(unrelated.browserApproved, 0);
  assert.equal(unrelated.runnerApproved, 1);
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
  const reviewed = inspectPhase6E2eRelease(
    fixture, approvedRelease, phase5Amendment, financialAmendment, conversionAmendment, browserAmendment,
    runnerAmendment, phase6E2e, readRepository);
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
