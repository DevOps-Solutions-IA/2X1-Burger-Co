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
const workflowSha = 'fdf837a29ec96b5bf9364150acfe681ac79619f566ad6912c016b21eb3b6cbd2';
const certBranch = 'refs/heads/release/f45-owner-admission-d1e3559-r2';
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

function invocation(source, eventName, ref, envelope, parent, changes) {
  assert.equal(source, approved, 'exact candidate SHA');
  assert.equal(eventName, 'workflow_dispatch', 'certification is manual');
  assert.equal(ref, certBranch, 'isolated certification branch');
  assert.equal(parent, approved, 'envelope extends only the authorized source');
  assert.notEqual(envelope, source);
  assert.deepEqual(changes, [
    ['M', workflow],
    ['M', 'infra/release/canary-deploy-config.test.mjs'],
    ['M', 'infra/release/sofia-crm-clean-slate.test.mjs'],
    ['A', scope],
    ['A', verifier],
  ]);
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

test('rejects unreviewed source, envelope changes or deployment approval', () => {
  const envelope = text('rev-parse', 'HEAD');
  assert.equal(envelope, process.env.GITHUB_SHA, 'real workflow SHA');
  assert.equal(text('status', '--porcelain=v1', '--untracked-files=all'), '', 'dirty worktree');
  const headChanges = rows(approved, envelope);
  invocation(process.env.F45_SOURCE_SHA, process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF,
    envelope, text('show', '-s', '--format=%P', envelope),
    headChanges.map(row => [row.status, row.path]));
  for (const row of headChanges) assert.equal(row.newMode, '100644');
  assert.equal(sha256(git('show', envelope + ':' + workflow)), workflowSha);
  const changes = headChanges.map(row => [row.status, row.path]);
  assert.throws(() => invocation(anchor, 'workflow_dispatch', certBranch, envelope, approved, changes));
  assert.throws(() => invocation(approved, 'push', certBranch, envelope, approved, changes));
  assert.throws(() => invocation(approved, 'workflow_dispatch', 'refs/heads/main', envelope, approved, changes));
  assert.throws(() => invocation(approved, 'workflow_dispatch', certBranch, envelope, anchor, changes));
  assert.throws(() => invocation(approved, 'workflow_dispatch', certBranch, envelope, approved, [...changes, ['M', 'package.json']]));
  assert.throws(() => authority({ candidate: approved, productionGo: true }));
});
