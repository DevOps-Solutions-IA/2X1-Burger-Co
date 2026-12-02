import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyF40SuccessorCandidate } from './owner-parity.f40-successor-candidate-20261202.mjs';

const root = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const manifest = readFileSync(new URL('./owner-parity.f40-successor-candidate-20261202.json', import.meta.url));
const dossier = JSON.parse(manifest);
const { predecessor, candidate, candidateParent, draftCommit } = dossier.roles;
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 8 * 1024 * 1024 });

function gitBlob(commit, path) {
  const metadata = git('ls-tree', commit, '--', path).toString().trim();
  if (!metadata) return null;
  const [mode, type] = metadata.split(' ');
  assert.equal(type, 'blob');
  return { mode, bytes: git('show', `${commit}:${path}`) };
}

function currentFile(path) {
  const target = resolve(root, path);
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (!stat?.isFile() || realpathSync(target) !== target) return null;
  return { mode: stat.mode & 0o100 ? '100755' : '100644', bytes: readFileSync(target) };
}

function gitDelta(before, after) {
  const fields = git('diff', '--no-renames', '--raw', '-z', before, after).toString().split('\0');
  assert.equal(fields.pop(), '');
  const entries = [];
  for (let index = 0; index < fields.length; index += 2) {
    const [priorMode, candidateMode, , , status] = fields[index].slice(1).split(' ');
    entries.push({ path: fields[index + 1], status, priorMode, candidateMode });
  }
  return entries;
}

const paths = dossier.changes.map(entry => entry.path);
const parents = new Map([candidate, draftCommit].map(commit => [
  commit, git('show', '-s', '--format=%P', commit).toString().trim().split(' '),
]));
const deltas = new Map([predecessor, candidateParent].map(before => [before, gitDelta(before, candidate)]));
const blobs = new Map([
  [predecessor, [...paths, dossier.parent.path]], [candidate, paths], [draftCommit, [dossier.draft.path]],
].map(([commit, names]) => [commit, new Map(names.map(path => [path, gitBlob(commit, path)]))]));
const files = new Map([...paths, dossier.parent.path].map(path => [path, currentFile(path)]));
const inputs = {
  readBlob: (commit, path) => blobs.get(commit)?.get(path),
  readCurrent: path => files.get(path),
  readDelta: (before, after) => after === candidate ? deltas.get(before) : undefined,
  readParents: commit => parents.get(commit),
};
const verify = (overrides = {}, bytes = manifest) => verifyF40SuccessorCandidate(bytes, { ...inputs, ...overrides });
const changed = Buffer.from('unreviewed bytes');

test('F40 exact immutable source identity matches without approving or providing historical replay', () => {
  const result = verify();
  assert.deepEqual(result, {
    identity: 'MATCH',
    sourceApproval: 'PENDING_INDEPENDENT_REVIEW',
    historicalReplay: 'BLOCKED',
    runtimeCertification: 'NOT_EVALUATED',
    paths: 17,
    classifications: {
      NOT_IN_DRAFT: 11,
      DRAFT_HASH_CONFLICT: 4,
      FUNCTIONAL_SHA_DELTA_ONLY: 1,
      EXACT_DRAFT_MATCH: 1,
    },
  });
  assert.equal(Object.hasOwn(result, 'readPrevious'), false);
});

test('F40 rejects approval laundering, arbitrary source refs and changed manifest scope', () => {
  for (const edit of [
    { sourceApproval: 'APPROVED' },
    { scope: 'RUNTIME_CERTIFIED' },
    { roles: { ...dossier.roles, candidate: 'HEAD' } },
    { changes: dossier.changes.slice(1) },
    { changes: [...dossier.changes, dossier.changes[0]] },
    { changes: [{ ...dossier.changes[0], candidateSha256: '0'.repeat(64) }, ...dossier.changes.slice(1)] },
  ]) {
    assert.throws(() => verify({}, Buffer.from(JSON.stringify({ ...dossier, ...edit }))), /F40_MANIFEST_INVALID/);
  }
});

test('F40 rejects current mutation, missing sources and wrong file mode for every changed path', () => {
  for (const path of paths) {
    for (const replacement of [null, { mode: '100644', bytes: changed }, { ...files.get(path), mode: '100755' }]) {
      assert.throws(() => verify({ readCurrent: name => name === path ? replacement : inputs.readCurrent(name) }),
        { message: `F40_CURRENT_INVALID: ${path}` });
    }
  }
});

test('F40 rejects forged or missing immutable candidate images and predecessor preimages', () => {
  for (const { path, status } of dossier.changes) {
    const replacements = [null, { mode: '100644', bytes: changed }];
    for (const replacement of replacements) {
      const replace = ref => ({ readBlob: (commit, name) => commit === ref && name === path
        ? replacement : inputs.readBlob(commit, name) });
      assert.throws(() => verify(replace(candidate)), { message: `F40_CANDIDATE_INVALID: ${path}` });
      if (status === 'A' && replacement === null) continue;
      assert.throws(() => verify(replace(predecessor)),
        { message: `${status === 'A' ? 'F40_UNEXPECTED_PREIMAGE' : 'F40_PREIMAGE_INVALID'}: ${path}` });
    }
  }
});

test('F40 rejects wrong parent, draft or checkout lineage', () => {
  for (const [ref, path, reason] of [
    [predecessor, dossier.parent.path, /F40_PARENT_INVALID/],
    [draftCommit, dossier.draft.path, /F40_DRAFT_INVALID/],
  ]) {
    assert.throws(() => verify({ readBlob: (commit, name) => commit === ref && name === path
      ? { mode: '100644', bytes: changed } : inputs.readBlob(commit, name) }), reason);
  }
  assert.throws(() => verify({ readCurrent: name => name === dossier.parent.path ? null : inputs.readCurrent(name) }),
    /F40_CURRENT_PARENT_INVALID/);
  assert.throws(() => verify({ readParents: () => [] }), /F40_CANDIDATE_PARENT_INVALID/);
  assert.throws(() => verify({ readParents: ref => ref === draftCommit ? [predecessor] : inputs.readParents(ref) }),
    /F40_DRAFT_PARENT_INVALID/);
});

test('F40 rejects omitted, duplicate, extra and type-changed delta entries', () => {
  const scope = deltas.get(predecessor);
  for (const altered of [
    scope.slice(1),
    [...scope, scope[0]],
    [...scope, { ...scope[0], path: 'package.json' }],
    [{ ...scope[0], candidateMode: '120000' }, ...scope.slice(1)],
  ]) {
    assert.throws(() => verify({ readDelta: (before, after) => before === predecessor
      ? altered : inputs.readDelta(before, after) }), /F40_CANDIDATE_SCOPE_INVALID/);
  }
  assert.throws(() => verify({ readDelta: (before, after) => before === candidateParent
    ? scope : inputs.readDelta(before, after) }), /F40_FUNCTIONAL_COMMIT_SCOPE_INVALID/);
});
