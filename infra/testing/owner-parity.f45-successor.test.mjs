import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const anchor = '18fe3506aefd61d8241361dee6eaec5a4f1afeab';
const approved = 'd1e3559681885e79ee427f123f3e891550ef2fe5';
const approvedTree = '2056103e04f5bf6901d799456699715098540f5a';
const rollback = '3fcbee42d309cd27329b8ae651754e795d42260b';
const scope = 'infra/testing/owner-parity.f45-successor.json';
const verifier = 'infra/testing/owner-parity.f45-successor.test.mjs';
const workflow = '.github/workflows/ci.yml';
const historicalVerifier = 'infra/testing/owner-parity.f41-release-chain.test.mjs';
const historicalReceipt = 'infra/testing/owner-parity.f41-release-chain.json';
const receiptSha = '7554ba17141b778c0368119ee22980ba4db3e3a5351530f4f9c77f9f3ccf2d85';
const workflowSha = 'c49cdc0bdf5149dd10b1c2e6d8dff2cf170d82b01da61baf97b520e3417bbdbc';
const fixtureDigests = new Map([
  ['infra/release/canary-deploy-config.test.mjs', '0f09d87ab66d925d406d902cc3e5217f6198ea651026dbc5b19803f0a93e65c6'],
  ['infra/release/sofia-crm-clean-slate.test.mjs', '070adfa6826a4b5470382810c020fbab4e84453f66c86ab5bff195e206d54341'],
]);
const fixBranch = 'ci/f45-main-owner-admission';
const mainRef = 'refs/heads/main';
const repository = 'DevOps-Solutions-IA/2X1-Burger-Co';
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 48 * 1024 * 1024 });
const text = (...args) => git(...args).toString().trim();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function rows(base, head) {
  const raw = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, head).toString().split('\0').slice(0, -1);
  assert.equal(raw.length % 2, 0);
  const output = [];
  for (let i = 0; i < raw.length; i += 2) {
    const [oldMode, newMode, oldBlob, newBlob, status] = raw[i].slice(1).split(' ');
    output.push({
      path: raw[i + 1], status, oldMode, newMode, oldBlob, newBlob,
      newSha256: newMode === '000000' ? null : sha256(git('cat-file', 'blob', newBlob)),
    });
  }
  assert.equal(new Set(output.map(row => row.path)).size, output.length);
  return output;
}

function authority(decision) {
  assert.deepEqual(decision, {
    kind: 'DIRECT_OWNER_SCOPE_APPROVAL', candidate: approved, tree: approvedTree,
    purpose: 'CERTIFICATION_ONLY', productionGo: false,
    decision: 'Apruebo el alcance de d1e3559681885e79ee427f123f3e891550ef2fe5 para certificación, sin autorizar el despliegue a producción.',
  });
}

function invocation({ source, eventName, ref, envelope, parents, changes, pr, childParents, childTreeMatches }) {
  assert.equal(source, approved, 'exact candidate SHA');
  assert.notEqual(envelope, source, 'governance envelope differs from product SHA');
  assert.deepEqual(changes, [
    ['M', workflow],
    ['M', 'infra/release/canary-deploy-config.test.mjs'],
    ['M', 'infra/release/sofia-crm-clean-slate.test.mjs'],
    ['A', scope],
    ['A', verifier],
  ]);
  assert.equal(parents[0], approved, 'first parent is the exact signed product');
  assert.ok(parents.length === 1 || parents.length === 2, 'bounded parent list');
  if (parents.length === 2) {
    assert.deepEqual(childParents, [approved], 'reviewed PR head is one commit after signed source');
    assert.equal(childTreeMatches, true, 'merge tree must equal the reviewed PR head');
  }
  if (eventName === 'pull_request') {
    assert.match(ref, /^refs\/pull\/[1-9][0-9]*\/merge$/);
    assert.equal(parents.length, 2);
    assert.equal(pr?.base?.ref, 'main');
    assert.equal(pr?.base?.repo?.full_name, repository);
    assert.equal(pr?.base?.sha, approved);
    assert.equal(pr?.head?.repo?.full_name, repository);
    assert.equal(pr?.head?.ref, fixBranch);
    assert.equal(pr?.head?.sha, parents[1]);
    return;
  }
  assert.ok(eventName === 'push' || eventName === 'workflow_dispatch', 'unsupported event');
  assert.ok(ref === mainRef || (eventName === 'workflow_dispatch' && ref === `refs/heads/${fixBranch}`), 'unsupported ref');
}

test('preserves and re-executes the admitted historical gate', () => {
  assert.equal(text('rev-parse', anchor), anchor);
  for (const path of [historicalVerifier, historicalReceipt]) {
    assert.equal(text('rev-parse', anchor + ':' + path), text('rev-parse', approved + ':' + path));
    assert.equal(text('rev-parse', approved + ':' + path), text('rev-parse', 'HEAD:' + path));
  }
  const temporary = mkdtempSync(join(tmpdir(), 'f45-owner-anchor-'));
  chmodSync(temporary, 0o700);
  const worktree = join(temporary, 'source');
  const currentUmask = process.umask(0o022);
  try {
    git('worktree', 'add', '--detach', worktree, anchor);
    // This comparison runs in the old checkout with its own historical HEAD.
    // Hosted candidate checks below still bind to the real GITHUB_SHA.
    const env = { ...process.env };
    delete env.GITHUB_SHA;
    execFileSync(process.execPath, ['--test', historicalVerifier], { cwd: worktree, env, stdio: 'inherit' });
  } finally {
    try { git('worktree', 'remove', '--force', worktree); } finally {
      process.umask(currentUmask);
      rmSync(temporary, { recursive: true, force: true });
    }
  }
});

test('validates both exact owner-approved deltas and identical rollback schema', () => {
  const bytes = readFileSync(join(root, scope));
  assert.equal(sha256(bytes), receiptSha);
  const record = JSON.parse(bytes);
  assert.equal(record.version, 1);
  assert.equal(record.historicalAnchor, anchor);
  assert.equal(record.rollbackProposal, rollback);
  authority(record.approval);
  assert.equal(text('rev-parse', approved + '^{tree}'), approvedTree);
  for (const [value, base, expectedCount] of [
    [record.approvedSource, anchor, 189],
    [record.approvedDelta, rollback, 18],
  ]) {
    assert.equal(value.base, base);
    assert.equal(value.head, approved);
    assert.equal(value.tree, approvedTree);
    assert.equal(value.parent, text('rev-parse', approved + '^'));
    assert.equal(value.pathCount, expectedCount);
    assert.equal(value.changes.length, expectedCount);
    assert.equal(value.productionGo, false);
    git('merge-base', '--is-ancestor', base, approved);
    assert.deepEqual(rows(base, approved), value.changes);
  }
  assert.equal(text('rev-parse', approved + ':prisma'), text('rev-parse', rollback + ':prisma'));
  const migrationCount = text('ls-tree', '-d', approved + ':prisma/migrations').split('\n').length;
  assert.equal(migrationCount, 45);
});

test('binds the CI envelope to the signed source, authorized GitHub event and reviewed files', () => {
  const envelope = text('rev-parse', 'HEAD');
  assert.equal(envelope, process.env.GITHUB_SHA, 'real workflow SHA');
  assert.equal(text('status', '--porcelain=v1', '--untracked-files=all'), '', 'dirty worktree');
  const headChanges = rows(approved, envelope);
  const parents = text('show', '-s', '--format=%P', envelope).split(' ').filter(Boolean);
  const pr = process.env.GITHUB_EVENT_NAME === 'pull_request'
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request : null;
  const changes = headChanges.map(row => [row.status, row.path]);
  invocation({
    source: process.env.F45_SOURCE_SHA, eventName: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF, envelope, parents, changes, pr,
    childParents: parents.length === 2 ? text('show', '-s', '--format=%P', parents[1]).split(' ') : [],
    childTreeMatches: parents.length === 2 && text('rev-parse', `${parents[1]}^{tree}`) === text('rev-parse', `${envelope}^{tree}`),
  });
  for (const row of headChanges) assert.equal(row.newMode, '100644');
  assert.equal(sha256(git('show', envelope + ':' + workflow)), workflowSha);
  for (const [path, expected] of fixtureDigests) {
    assert.equal(sha256(git('show', envelope + ':' + path)), expected, path);
  }
});

test('refuses unapproved SHAs, source changes, forks, unrelated refs and production authority', () => {
  const changes = [
    ['M', workflow], ['M', 'infra/release/canary-deploy-config.test.mjs'],
    ['M', 'infra/release/sofia-crm-clean-slate.test.mjs'], ['A', scope], ['A', verifier],
  ];
  const data = {source: approved, eventName: 'push', ref: mainRef, envelope: 'a'.repeat(40), parents: [approved], changes};
  assert.doesNotThrow(() => invocation(data));
  assert.throws(() => invocation({...data, source: anchor}));
  assert.throws(() => invocation({...data, ref: 'refs/heads/unreviewed'}));
  assert.throws(() => invocation({...data, eventName: 'pull_request_target'}));
  assert.throws(() => invocation({...data, parents: [anchor]}));
  assert.throws(() => invocation({...data, changes: [...changes, ['M', 'package.json']]}));
  const child = 'b'.repeat(40);
  const validPr = {base: {ref: 'main', sha: approved, repo: {full_name: repository}},
    head: {ref: fixBranch, sha: child, repo: {full_name: repository}}};
  const merge = {...data, eventName: 'pull_request', ref: 'refs/pull/1/merge', parents: [approved, child],
    childParents: [approved], childTreeMatches: true, pr: validPr};
  assert.doesNotThrow(() => invocation(merge));
  assert.throws(() => invocation({...merge, childTreeMatches: false}));
  assert.throws(() => invocation({...merge, childParents: [anchor]}));
  assert.throws(() => invocation({...merge, pr: {...validPr, head: {...validPr.head, repo: {full_name: 'other/repo'}}}}));
  assert.throws(() => authority({candidate: approved, productionGo: true}));
});
