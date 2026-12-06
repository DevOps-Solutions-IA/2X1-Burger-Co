import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const workflow = '.github/workflows/ci.yml';
const legacy = 'infra/testing/owner-parity.test.mjs';
const verifier = 'infra/testing/owner-parity.f41-release-chain.test.mjs';
const receipt = 'infra/testing/owner-parity.f41-release-chain.json';
const receiptSha = '19e66bc26e5fec779476cc489c3f09c87476a9dead563e2427df688ca5d023c4';
const runtime = '1c6a620bf1e123b74274689382461c597eca3052';
const runtimeTree = '58e16ca2b1486da798b8dcd84937fac1fe9173f8';
const approvedGovernance = '2bfd5bf71f1a427e8c8f9d350d6a09a7c0eac11b';
const approvedGovernanceTree = 'aedf0ccd2968daca5cd82eefd613e59bcaa6e641';
const approvedRollback = '275dfebdd29892c2fbd56393b582853a7869e6b7';
const approvedRollbackTree = '9e709b48cfb839ffb6064718020ea94895f99a33';
const receiptSettingsHarness = 'apps/web/tests/receipt-business-settings.test.mjs';
const approvedHarness = 'd95d98c199791a304081f16ed8895ffe824556ac';
const approvedHarnessTree = 'e42e0927434c54f6d6ae7e3ba7cfae85cd4cf135';
const coreOperationalE2e = 'infra/testing/core-operational-e2e.mjs';
const coreOperationalE2eSha = '793a2aa87257ed66994dfd86c6a352056b79b141eab3741b5228c0b09fb715a9';
const approvedCoreE2e = 'd0de809de1415f76bc4d81f8f0640553526fcca9';
const approvedCoreE2eTree = '66bd3c3200bb1b7e608da8f995601360e021eabd';
const deliveryBrowser = 'tests/e2e/ephemeral/core-operational-ui.spec.ts';
const deliveryBrowserSha = 'fd5cd5a935d308ef8b74e16a1d54aa9762541641a19ebc945c81fb08a99dda46';
const kitchenBrowser = 'tests/e2e/ephemeral/kitchen-tv-served.spec.ts';
const kitchenBrowserSha = 'bf199c95ff27d692dc3311f501912ce08660cca7db8fa175d8e849070aab1fdb';
const oldRollbackBaseline = '569fa28d3f029d72814e00632ae3e59b4e666a16';
const rollbackBaseline = 'c4e79c7863fb97672ea321a81cad49a085a50f52';
const rollbackTest = 'infra/release/canary-deploy-config.test.mjs';
const rollbackTestSha = 'fdbe625bbb973912cfafb8eadf16c0bca5d491c6b7f4ac62c60a1485cec0e981';
const historical = '3f26607026d3bc3df8b887ca2e051c1df3b7e853';
const historicalTree = 'c398d33b63a59ed0a611e9d3f4ee6aed3aa9e236';

const modes = new Map([['100644', 0o644], ['100755', 0o755]]);
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 48 * 1024 * 1024 });
const rev = name => git('rev-parse', name).toString().trim();
const digest = (value, algorithm = 'sha256') => createHash(algorithm).update(value).digest('hex');
const names = bytes => bytes.toString().split('\0').slice(0, -1);
const listPaths = (base, head) => names(git('diff', '--name-only', '--no-renames', '-z', base, head)).sort();

function physical(path, expectedMode) {
  const target = join(root, path);
  assert.equal(realpathSync(dirname(target)), dirname(target), 'linked parent');
  const info = lstatSync(target);
  assert.ok(info.isFile() && !info.isSymbolicLink(), 'not a regular file');
  assert.equal(info.mode & 0o7777, modes.get(expectedMode), 'physical mode');
  return readFileSync(target);
}

function validateBlob(path, mode, blob, read = physical) {
  const value = read(path, mode);
  const actual = createHash('sha1').update(`blob ${value.length}\0`).update(value).digest('hex');
  assert.equal(actual, blob, `Git blob mismatch: ${path}`);
}

function decodeReceipt(bytes) {
  assert.equal(digest(bytes), receiptSha, 'review evidence bytes');
  return JSON.parse(bytes);
}

function readStage(committed) {
  return names(git('ls-tree', '-rz', committed)).map(row => {
    const [entry, path] = row.split('\t');
    const [mode, type, blob] = entry.split(' ');
    assert.equal(type, 'blob');
    return { path, mode, blob };
  });
}

function readDelta(base, head) {
  const records = names(git('diff', '--raw', '--no-renames', '-z', '--abbrev=40', base, head));
  const rows = [];
  for (let i = 0; i < records.length; i += 2) {
    const [oldmode, mode, previous, blob, status] = records[i].slice(1).split(' ');
    rows.push({ path: records[i + 1], oldmode, mode, previous, blob, status });
  }
  return rows;
}

function validateScope(actual, expected) {
  assert.equal(new Set(expected.map(row => row.path)).size, expected.length, 'duplicate reviewed path');
  assert.deepEqual(actual, expected, 'reviewed diff differs from Git');
}

function validateReviewedRows(stage, rows, modeField) {
  assert.deepEqual(stage.changes.map(row => row.path).sort(), rows.map(row => row.path).sort(), 'reviewed path inventory');
  const entries = new Map(stage.changes.map(row => [row.path, row]));
  for (const row of rows) {
    const gitEntry = entries.get(row.path);
    assert.equal(gitEntry.blob, row.gitBlob, 'approved Git blob');
    assert.equal(gitEntry.mode, modeField ? row[modeField] : '100644', 'approved Git mode');
    assert.equal(digest(git('cat-file', 'blob', gitEntry.blob)), row.sha256, 'approved SHA-256');
  }
}

function validateApproval(decision, stage, scopeSha, field) {
  assert.equal(decision.approval, true, 'approval required');
  assert.equal(decision.productionGo, false, 'authority is limited to certification');
  assert.equal(decision.candidate, stage.commit, 'approval candidate');
  assert.equal(decision.tree, stage.tree, 'approval tree');
  assert.equal(decision[field], scopeSha, 'approval scope digest');
}

function validateExtensionPaths(paths) {
  assert.deepEqual(paths, [workflow, verifier, receipt].sort(), 'governance-only extension scope');
}

const record = decodeReceipt(physical(receipt, '100644'));
const { stages, receipts, runtimeAuthorization } = record;

test('retains the exact historical authority and the 54 executed results', () => {
  assert.equal(record.version, 1);
  assert.equal(record.productionGo, false);
  assert.deepEqual(record.historical, {
    commit: historical, tree: historicalTree,
    tapSha256: 'c969dece2f72cd4e9a932a833c9808bb7c69d845beaed120e4e59aa7ba1c0642',
    tests: 54, passed: 54, failed: 0,
  });
  assert.equal(rev(historical), historical);
  assert.equal(rev(`${historical}^{tree}`), historicalTree);
  git('merge-base', '--is-ancestor', historical, runtime);
  const governance = listPaths(stages[0].base, historical);
  assert.ok(governance.includes(legacy));
  assert.deepEqual(listPaths(historical, runtime).filter(path => governance.includes(path)), []);
  assert.deepEqual(listPaths(historical, runtime).filter(path => path.startsWith('infra/testing/owner-parity.')), []);
  const historicalTap = receipts.historicalTap;
  assert.equal(digest(historicalTap), record.historical.tapSha256, 'historical TAP bytes');
  assert.equal((historicalTap.match(/^ok \d+ - /gm) ?? []).length, record.historical.passed);
  assert.doesNotMatch(historicalTap, /^not ok /m);
  assert.match(historicalTap, /^# fail 0$/m);
  assert.match(historicalTap, /^# skipped 0$/m);

  for (const line of [historical, historicalTree, '# tests 54', '# pass 54', '# fail 0', '# skipped 0']) {
    assert.ok(receipts.historicalReport.split('\n').includes(line), line);
  }
});

test('binds all reviewed stages to exact trees, Git modes and source content', () => {
  assert.deepEqual(stages.map(stage => stage.changes.length), [47, 22, 15, 1, 2]);
  for (const [index, stage] of stages.entries()) {
    if (index > 0) assert.equal(stage.base, stages[index - 1].commit, 'review chain discontinuity');
    git('merge-base', '--is-ancestor', stage.base, stage.commit);
    assert.equal(rev(`${stage.commit}^{tree}`), stage.tree, 'reviewed tree');
    validateScope(readDelta(stage.base, stage.commit), stage.changes);
  }
  assert.equal(stages[4].commit, runtime);
  assert.equal(stages[4].tree, runtimeTree);
  assert.equal(rev(`${runtime}^`), stages[3].commit);
});

test('validates the direct approvals for the 47 commercial and 22 provider routes', () => {
  const first = JSON.parse(receipts.commercialScope);
  const providers = JSON.parse(receipts.providerScope);
  const firstApproval = JSON.parse(receipts.commercialAuthority);
  const providerApproval = JSON.parse(receipts.providerAuthority);
  assert.equal(firstApproval.record, 'DIRECT_OWNER_DECISION_TRANSCRIPT_BINDING');
  assert.equal(firstApproval.purpose, 'OWNER_PARITY_EXACT_SCOPE');
  assert.equal(first.commonAncestor, stages[0].base);
  assert.equal(first.governanceHistoricalAuthority, historical);
  assert.equal(first.governanceHistoricalPassTransferable, false);
  assert.equal(first.productionGo, false);
  validateApproval(firstApproval, stages[0], digest(receipts.commercialScope), 'proposalSha256');
  validateReviewedRows(stages[0], first.scope, 'mode_git');
  assert.equal(providerApproval.authority, 'DIRECT_OWNER_DECISION_TRANSCRIPT_BINDING');
  assert.equal(providerApproval.consolidatedRoutes, 65);
  assert.equal(providerApproval.additionalRoutes, 22);
  assert.equal(providerApproval.base, stages[1].base);
  assert.equal(providers.base, stages[1].base);
  assert.equal(providers.productionGo, false);
  validateApproval(providerApproval, stages[1], digest(receipts.providerScope), 'scopeSha256');
  validateReviewedRows(stages[1], providers.paths);
  assert.equal(listPaths(stages[0].base, stages[1].commit).length, 65);
});

test('binds the consolidated candidate, the decimal patch and the WhatsApp successor', () => {
  const consolidated = JSON.parse(receipts.consolidatedAuthority);
  assert.equal(consolidated.status, 'PASS_EXACT_IDENTITY_AND_APPROVED_DELTA');
  assert.equal(consolidated.priorAuthority, 'PASS_COMPOSED_OWNER_PARITY');
  assert.equal(consolidated.productionGo, false);
  assert.equal(consolidated.candidate, stages[2].commit);
  assert.equal(consolidated.tree, stages[2].tree);
  assert.equal(consolidated.verifiedPaths, 15);
  assert.deepEqual(receipts.consolidatedScope.trim().split('\n').sort(),
    stages[2].changes.map(row => `${row.status}\t${row.path}`).sort());
  assert.deepEqual(receipts.decimalIdentity.trim().split('\n'),
    [stages[3].commit, stages[3].tree, stages[3].base]);
  assert.deepEqual(stages[3].changes.map(row => row.path),
    ['apps/web/src/features/settings/DeliveryTariffSettingsPanel.tsx']);
  assert.deepEqual(runtimeAuthorization, {
    kind: 'DIRECT_OWNER_TRANSCRIPT_BINDING', decision: 'Autorizar promoción y firma exactas',
    base: stages[4].base, commit: runtime, tree: runtimeTree, scopeFiles: 2, productionGo: false,
  });
  assert.deepEqual(stages[4].changes.map(row => row.path), [
    'apps/api/src/modules/sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service.ts',
    'apps/api/src/modules/sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-web-version.spec.ts',
  ]);
});

test('verifies the immutable runtime under the approved governance, rollback and test fixture extensions', () => {
  const head = rev('HEAD');
  assert.equal(rev(`${approvedGovernance}^{tree}`), approvedGovernanceTree, 'approved governance tree');
  assert.equal(git('show', '-s', '--format=%P', approvedGovernance).toString().trim(),
    runtime, 'approved governance parent');
  assert.equal(rev(`${approvedRollback}^{tree}`), approvedRollbackTree, 'approved rollback tree');
  assert.equal(git('show', '-s', '--format=%P', approvedRollback).toString().trim(),
    approvedGovernance, 'approved rollback parent');
  assert.equal(rev(`${approvedHarness}^{tree}`), approvedHarnessTree, 'approved harness tree');
  assert.equal(git('show', '-s', '--format=%P', approvedHarness).toString().trim(), approvedRollback, 'test fixture extension parent');
  assert.equal(rev(`${approvedCoreE2e}^{tree}`), approvedCoreE2eTree, 'approved core E2E tree');
  assert.equal(git('show', '-s', '--format=%P', approvedCoreE2e).toString().trim(), approvedHarness, 'E2E extension parent');
  assert.equal(git('show', '-s', '--format=%P', head).toString().trim(), approvedCoreE2e, 'browser extension parent');
  if (process.env.GITHUB_SHA) assert.equal(head, process.env.GITHUB_SHA, 'workflow source SHA');
  validateExtensionPaths(listPaths(runtime, approvedGovernance));
  assert.deepEqual(listPaths(approvedGovernance, approvedRollback), [workflow, verifier, rollbackTest].sort(), 'rollback extension scope');
  assert.deepEqual(listPaths(approvedRollback, approvedHarness), [verifier, receiptSettingsHarness].sort(), 'test fixture extension scope');
  assert.deepEqual(listPaths(approvedHarness, approvedCoreE2e), [verifier, coreOperationalE2e].sort(), 'E2E extension scope');
  assert.deepEqual(listPaths(approvedCoreE2e, head), [verifier, deliveryBrowser, kitchenBrowser].sort(), 'browser extension scope');
  assert.deepEqual(listPaths(approvedHarness, head), [verifier, coreOperationalE2e, deliveryBrowser, kitchenBrowser].sort(), 'combined E2E scope');
  assert.equal(digest(physical(coreOperationalE2e, '100644')), coreOperationalE2eSha, 'E2E test scope');
  assert.equal(digest(physical(deliveryBrowser, '100644')), deliveryBrowserSha, 'delivery browser scope');
  assert.equal(digest(physical(kitchenBrowser, '100644')), kitchenBrowserSha, 'kitchen browser scope');

  const workflowBefore = git('show', `${runtime}:${workflow}`).toString();
  const command = `run: node --test ${legacy}`;
  assert.equal(workflowBefore.split(command).length, 2, 'historical gate invocation');
  const workflowApproved = git('show', `${approvedGovernance}:${workflow}`).toString();
  assert.equal(workflowApproved, workflowBefore.replace(command, `run: node --test ${verifier}`));

  const previousCall = `./infra/release/build-artifacts.sh ${oldRollbackBaseline}`;
  const previousComment = '          # Use the reviewed, immutable 43-migration predecessor. Older 42/38\n'
    + "          # migration images cannot serve the candidate's applied DB frontier.";
  const reviewedComment = '          # Use the signed and independently installed 44-migration predecessor.\n'
    + '          # The older 43/42/38-migration images cannot serve this database frontier.';
  assert.equal(workflowApproved.split(previousCall).length, 2, 'legacy rollback baseline invocation');
  assert.equal(workflowApproved.split(previousComment).length, 2, 'legacy rollback annotation');
  const expectedWorkflow = workflowApproved
    .replace(previousCall, `./infra/release/build-artifacts.sh ${rollbackBaseline}`)
    .replace(previousComment, reviewedComment);
  assert.equal(git('show', `${approvedRollback}:${workflow}`).toString(), expectedWorkflow, 'approved rollback workflow scope');
  assert.equal(physical(workflow, '100644').toString(), expectedWorkflow, 'rollback workflow scope');
  const originalHarness = git('show', `${approvedRollback}:${receiptSettingsHarness}`).toString();
  const isolatedPanel = "    '@/features/settings/WhatsAppSettingsPanel': { WhatsAppSettingsPanel: () => null },";
  assert.equal(originalHarness.split(isolatedPanel).length, 2, 'test fixture insertion point');
  const expectedHarness = originalHarness.replace(isolatedPanel, [
    "    '@/features/settings/DeliveryTariffSettingsPanel': { DeliveryTariffSettingsPanel: () => null },",
    "    '@/features/settings/KitchenTimingSettingsPanel': { KitchenTimingSettingsPanel: () => null },",
    isolatedPanel,
  ].join('\n'));
  assert.equal(physical(receiptSettingsHarness, '100644').toString(), expectedHarness, 'test fixture scope');
  assert.equal(digest(physical(rollbackTest, '100644')), rollbackTestSha, 'rollback test scope');
  git('merge-base', '--is-ancestor', rollbackBaseline, runtime);
  assert.deepEqual(listPaths(rollbackBaseline, head).filter(path => path.startsWith('prisma/')), []);
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all').toString(), '', 'dirty worktree');
  for (const entry of readStage(head)) validateBlob(entry.path, entry.mode, entry.blob);
});

test('rejects changes in authorities, scope, types, modes and source bytes', () => {
  const first = stages[0];
  const approval = JSON.parse(receipts.commercialAuthority);
  for (const [field, value] of [
    ['approval', false], ['productionGo', true], ['candidate', runtime], ['tree', '0'.repeat(40)],
    ['proposalSha256', '0'.repeat(64)],
  ]) {
    assert.throws(() => validateApproval({ ...approval, [field]: value }, first,
      digest(receipts.commercialScope), 'proposalSha256'));
  }
  for (const changes of [
    first.changes.slice(1),
    [...first.changes.slice(1), first.changes[1]],
    [{ ...first.changes[0], path: 'unapproved' }, ...first.changes.slice(1)],
    [{ ...first.changes[0], mode: '100755' }, ...first.changes.slice(1)],
    [{ ...first.changes[0], blob: '0'.repeat(40) }, ...first.changes.slice(1)],
  ]) assert.throws(() => validateScope(first.changes, changes));
  assert.throws(() => decodeReceipt(Buffer.from(JSON.stringify(record))));
  assert.throws(() => validateExtensionPaths([workflow, verifier, receipt, 'unapproved'].sort()));
  assert.throws(() => physical(receipt, '100755'), /physical mode/);
  const sample = first.changes[0];
  assert.throws(() => validateBlob(sample.path, sample.mode, sample.blob, () => Buffer.from('tampered')));
});
