import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

const prior = '9ab1001673ba9e33896b6e356604c5edfbfa502c';
const reference = '7bc19ef9e1cb5cc1a52328e02e1d2ed840e75630';
const tree = '9da21f0dc5f0b26165953e3b1bb925c5cc7decfd';
const scopeHash = '7e43a8b316d1f7c057defb6b69229fbda6d17100270d30928d550ecfd546ccf6';
const guardHash = 'c5a2846dfa677156233541f6f398a086e1c617e2e1e54598faed61cf82b156e4';
const adapterHash = '497e3c2723c6a0d422590f25d5ffc28b43b21fed2731ac8258156c4c1532cc1d';
const guard = 'infra/testing/owner-parity.test.mjs';
const verifier = 'infra/testing/owner-parity.f41-owner3354-review.mjs';
const scope = 'infra/testing/owner-parity.f41-owner3354-review.json';
const reports = 'apps/web/src/app/(app)/reports/page.tsx';
const start = '// BEGIN F41 OWNER 3354 SUCCESSOR\n';
const end = '// END F41 OWNER 3354 SUCCESSOR\n';
const beforeReader = 'function readF4012CriticalPhysicalRepository(path) {';
const renamedReader = 'function readF41Owner3354PhysicalRepository(path) {';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Explicit OWNER governance amendment; never an independent signature or implicit fallback.
// Switching the policy or scope requires a new recorded authorization and reviewed pins.
const authorityPolicy = 'DIRECT_OWNER_APPROVAL';
const directOwnerDecisionPath = 'infra/testing/owner-parity.f41-owner3354-direct-owner.json';
const directOwnerDecisionSha = '317d9b912a4b411efea31d9c721d0a8469f632dabbfc315bdee7efa978210065';
const directOwnerBase = 'b9ba02f91a8561013c9f01f4c5afd2b9fa50b465';
const directOwnerBaseTree = 'ed2cfe2a4489cf93d90b24c220a363be21d3ced1';
// Independent mode remains implemented; no test key or signature is enrolled.
const technicalReviewerSpkiPem = null;
const receipts = Object.freeze({
  OWNER_3354_EXACT_EIGHT: 'infra/testing/owner-parity.f41-owner3354-exact-eight.approval.json',
  REPORTS_MOBILE_ONLY: 'infra/testing/owner-parity.f41-owner3354-reports.approval.json',
});

export function readF41RegularFile(root, path) {
  const file = resolve(root, path);
  const location = relative(root, file);
  assert.ok(location && location !== '..' && !location.startsWith('..' + sep) && location === path,
    'F41_PATH_INVALID: ' + path);
  assert.equal(realpathSync(dirname(file)), dirname(file), 'F41_PATH_LINK: ' + path);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    assert.ok(st.isFile(), 'F41_NOT_REGULAR: ' + path);
    assert.equal(st.mode & 0o7777, 0o644, 'F41_MODE_INVALID: ' + path);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function verifyF41Approval(bytes, publicKey, payload) {
  assert.ok(publicKey, 'F41_INDEPENDENT_AUTHORITY_UNENROLLED');
  const doc = JSON.parse(bytes);
  assert.deepEqual(Object.keys(doc), ['signature'], 'F41_APPROVAL_FORMAT_INVALID');
  assert.match(doc.signature, /^[A-Za-z0-9+/]{86}==$/, 'F41_APPROVAL_FORMAT_INVALID');
  const signature = Buffer.from(doc.signature, 'base64');
  assert.equal(signature.toString('base64'), doc.signature, 'F41_APPROVAL_FORMAT_INVALID');
  const key = createPublicKey(publicKey);
  assert.equal(key.asymmetricKeyType, 'ed25519', 'F41_APPROVAL_KEY_INVALID');
  assert.ok(verify(null, payload, key, signature), 'F41_APPROVAL_SIGNATURE_INVALID');
}

export function verifyF41DirectOwnerApproval(bytes, group) {
  assert.equal(sha(bytes), directOwnerDecisionSha, 'F41_OWNER_DECISION_INVALID');
  const doc = JSON.parse(bytes);
  assert.equal(doc.version, '2x1-owner-governance-f41-direct-v1');
  assert.equal(doc.policy, 'DIRECT_OWNER_APPROVAL');
  assert.equal(doc.independentReview, false);
  assert.equal(doc.productionGo, false);
  assert.equal(doc.scopeSha256, scopeHash);
  assert.equal(doc.adapterSha256, adapterHash);
  assert.equal(doc.historicalGuardSha256, guardHash);
  assert.equal(doc.reviewedCandidate, directOwnerBase);
  assert.equal(doc.reviewedTree, directOwnerBaseTree);
  assert.equal(doc.reference, reference);
  assert.deepEqual(doc.groups, ['OWNER_3354_EXACT_EIGHT', 'REPORTS_MOBILE_ONLY']);
  assert.ok(doc.groups.includes(group), 'F41_OWNER_GROUP_INVALID');
  return true;
}

export function createF41Owner3354Review(root, reader, scopeBytes = readF41RegularFile(root, scope)) {
  root = realpathSync(root);
  assert.equal(sha(scopeBytes), scopeHash, 'F41_DOSSIER_INVALID');
  const dossier = JSON.parse(scopeBytes);
  assert.equal(dossier.status, 'PROPOSAL_NOT_AUTHORIZATION');
  assert.equal(dossier.predecessor, prior);
  assert.equal(dossier.patchCommit, reference);
  assert.equal(dossier.patchTree, tree);
  assert.equal(dossier.guardPreimageSha256, guardHash);
  assert.equal(dossier.changes.length, 8);
  assert.equal(dossier.reports.path, reports);
  const paths = dossier.changes.map(row => row.path);
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  assert.equal(git('rev-parse', reference + '^{tree}').toString().trim(), tree);
  git('merge-base', '--is-ancestor', prior, reference);
  git('merge-base', '--is-ancestor', reference, 'HEAD');
  assert.deepEqual(git('diff', '--no-renames', '--name-only', '-z', prior, reference).toString().split('\0').slice(0, -1), paths,
    'F41_GIT_SCOPE_INVALID');
  assert.ok(!paths.includes(reports), 'F41_REPORTS_MUST_BE_SEPARATE');

  function historical(commit, path, hash) {
    const entry = git('ls-tree', '-z', commit, '--', path).toString();
    assert.match(entry, /^100644 blob [0-9a-f]{40}\t/, 'F41_GIT_MODE_INVALID: ' + path);
    assert.equal(entry.slice(entry.indexOf('\t') + 1), path + '\0', 'F41_GIT_PATH_INVALID: ' + path);
    const bytes = git('show', commit + ':' + path);
    assert.equal(sha(bytes), hash, 'F41_GIT_BLOB_INVALID: ' + path);
    return bytes;
  }

  const oldGuard = historical(reference, guard, guardHash);
  historical(prior, guard, guardHash);
  const previous = new Map();
  for (const row of dossier.changes) {
    assert.equal(row.mode, '100644', 'F41_DOSSIER_MODE_INVALID');
    previous.set(row.path, historical(prior, row.path, row.previous));
    historical(reference, row.path, row.current);
  }
  previous.set(reports, historical(reference, reports, dossier.reports.previous));
  historical(prior, reports, dossier.reports.previous);
  assert.equal(dossier.reports.mode, '100644', 'F41_DOSSIER_MODE_INVALID');
  const rows = new Map([...dossier.changes, dossier.reports].map(row => [row.path, row]));

  function verifyGuard(bytes = readF41RegularFile(root, guard)) {
    const source = bytes.toString('utf8');
    assert.ok(Buffer.from(source).equals(bytes), 'F41_GUARD_ENCODING');
    const begin = source.indexOf(start), finish = source.indexOf(end);
    assert.ok(begin >= 0 && finish > begin && begin === source.lastIndexOf(start) && finish === source.lastIndexOf(end),
      'F41_ADAPTER_SCOPE');
    const after = finish + end.length;
    const adapter = source.slice(begin, after);
    const pin = /^const f41Owner3354VerifierSha = '[a-f0-9]{64}';$/gm;
    const pins = [...adapter.matchAll(pin)];
    assert.equal(pins.length, 1, 'F41_ADAPTER_SCOPE');
    assert.equal(pins[0][0], "const f41Owner3354VerifierSha = '" + sha(readF41RegularFile(root, verifier)) + "';",
      'F41_VERIFIER_INVALID');
    assert.equal(sha(adapter.replace(pin, "const f41Owner3354VerifierSha = 'F41_VERIFIER_PLACEHOLDER';")),
      adapterHash, 'F41_ADAPTER_INVALID');
    const remainder = source.slice(0, begin) + source.slice(after);
    assert.equal(remainder.split(renamedReader).length, 2, 'F41_READER_SCOPE');
    assert.ok(Buffer.from(remainder.replace(renamedReader, beforeReader)).equals(oldGuard), 'F41_GUARD_INVALID');
  }

  function verifyCurrent(path, read = p => readF41RegularFile(root, p)) {
    const row = rows.get(path);
    assert.ok(row, 'F41_UNKNOWN_PATH');
    assert.equal(sha(read(path)), row.current, 'F41_CURRENT_INVALID: ' + path);
  }

  function verifyIntegrity() {
    assert.equal(sha(readF41RegularFile(root, scope)), scopeHash, 'F41_DOSSIER_INVALID');
    verifyGuard();
    for (const path of rows.keys()) verifyCurrent(path);
    return { owner: paths.length, reports: 1 };
  }

  function verifyAuthorization(group) {
    if (authorityPolicy === 'DIRECT_OWNER_APPROVAL') {
      assert.equal(technicalReviewerSpkiPem, null, 'F41_MIXED_AUTHORITY');
      for (const path of Object.values(receipts)) {
        try { lstatSync(resolve(root, path)); assert.fail('F41_MIXED_AUTHORITY'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      assert.equal(git('rev-parse', directOwnerBase + '^{tree}').toString().trim(), directOwnerBaseTree);
      git('merge-base', '--is-ancestor', directOwnerBase, 'HEAD');
      const case031Path = 'tests/e2e/pos-monolith-safe-split-1.spec.ts';
const case031Decision = 'infra/testing/owner-parity.f41-case031-approval.json';

assert.equal(
  sha(readF41RegularFile(root, case031Decision)),
  '93fd71d6ffd88b64cf93da65c09f87115873d8816c940ca04e3b4daa0d4b0fb7',
  'F41_CASE031_DECISION_INVALID'
);

git('merge-base', '--is-ancestor', 'cb102a07c43979ce0eab7a1e0688667d6dfbf93d', 'HEAD');

historical('b6b78513b3118ae9270e0973ee6996f5ed6c0dfc', case031Path, 'a88215c70f0d1c96d792a0f1c5b7e101735a392e203af15cb4f8bf7d78abf5ea');
historical('cb102a07c43979ce0eab7a1e0688667d6dfbf93d', case031Path, '77f38f2f8a961dbd737f1bbfaee6129ee3d75c45d65720f70556a6133a264c09');

assert.equal(
  sha(readF41RegularFile(root, case031Path)),
  '77f38f2f8a961dbd737f1bbfaee6129ee3d75c45d65720f70556a6133a264c09',
  'F41_CASE031_SOURCE_INVALID'
);

// Exact successor authorization from the owner; no independent signature or runtime GO.
const auditfixDecision = 'infra/testing/owner-parity.f41-auditfix-approval.json';
const auditfixBytes = readF41RegularFile(root, auditfixDecision);
assert.equal(sha(auditfixBytes), '0ce99c3919f0c454da6855e1cd12b1589b5218cca65bd62df27c571dc66e931d', 'F41_AUDITFIX_DECISION_INVALID');
const auditfix = JSON.parse(auditfixBytes);
assert.equal(auditfix.policy, 'DIRECT_OWNER_APPROVAL');
assert.equal(auditfix.independentReview, false);
assert.equal(auditfix.runtimeSecurityCertified, false);
assert.equal(auditfix.productionGo, false);
assert.equal(auditfix.predecessor, 'c7b0f48b3cad6d62952daa22e650ba42400d69b2');
assert.equal(auditfix.reviewedCandidate, '69578b72c6db91cd5cf6b3a959d51219f0f5c3b2');
assert.equal(auditfix.reviewedTree, '7c7bf5ca14125ba9ace5ab3b73f8db69268ef769');
assert.equal(git('rev-parse', auditfix.reviewedCandidate + '^{tree}').toString().trim(), auditfix.reviewedTree);
git('merge-base', '--is-ancestor', auditfix.predecessor, auditfix.reviewedCandidate);
git('merge-base', '--is-ancestor', auditfix.reviewedCandidate, 'HEAD');
const auditfixPaths = [
  'apps/api/src/modules/audit/audit.service.spec.ts',
  'apps/api/src/modules/audit/audit.service.ts',
  'apps/api/src/modules/users/users.service.ts',
];
assert.deepEqual(auditfix.changes.map(row => row.path), auditfixPaths, 'F41_AUDITFIX_PATHS_INVALID');
assert.deepEqual(git('diff', '--no-renames', '--name-only', '-z', auditfix.predecessor, auditfix.reviewedCandidate).toString().split('\0').slice(0,-1).sort(), auditfixPaths, 'F41_AUDITFIX_GIT_SCOPE_INVALID');
for (const row of auditfix.changes) {
  historical(auditfix.predecessor, row.path, row.previousSha256);
  historical(auditfix.reviewedCandidate, row.path, row.currentSha256);
  assert.equal(sha(readF41RegularFile(root, row.path)), row.currentSha256, 'F41_AUDITFIX_SOURCE_INVALID: ' + row.path);
}

const authDecision = 'infra/testing/owner-parity.f41-auth-bootstrap-approval.json';
const authBytes = readF41RegularFile(root, authDecision);
assert.equal(sha(authBytes), '9f8aef9b31b735bca1cd14ffb1749ba7c74a4d1a8a80dbf280b4cbf3ba29283c', 'F41_AUTH_DECISION_INVALID');
const auth = JSON.parse(authBytes);
assert.equal(auth.version, 'F41-AUTH-BOOTSTRAP-EXACT-APPROVAL-V1');
assert.equal(auth.policy, 'DIRECT_OWNER_APPROVAL');
assert.equal(auth.independentReview, false);
assert.equal(auth.runtimeSecurityCertified, false);
assert.equal(auth.productionGo, false);
assert.equal(auth.predecessor, 'd6d07e6e1b8d9f1da39b99691b212fd11ee06c11');
assert.equal(auth.reviewedCandidate, 'f6f50fad3251ca6147460708d66f800c0f5f3821');
assert.equal(auth.reviewedTree, '6dfe9d8f70a290a5c045c20afd2af42b2960c254');
assert.equal(git('rev-parse', auth.reviewedCandidate + '^{tree}').toString().trim(), auth.reviewedTree);
git('merge-base', '--is-ancestor', auth.predecessor, auth.reviewedCandidate);
git('merge-base', '--is-ancestor', auth.reviewedCandidate, 'HEAD');
const authPaths = ["apps/web/src/features/auth/auth-provider.tsx", "apps/web/tests/auth-bootstrap-single-attempt.test.mjs"];
assert.deepEqual(auth.changes.map(row => row.path), authPaths, 'F41_AUTH_PATHS_INVALID');
assert.deepEqual(git('diff', '--no-renames', '--name-only', '-z', auth.predecessor, auth.reviewedCandidate).toString().split('\0').slice(0,-1).sort(), authPaths, 'F41_AUTH_GIT_SCOPE_INVALID');
for (const row of auth.changes) {
  if (row.path === authPaths[0]) historical(auth.predecessor, row.path, row.previousSha256);
  else {
    assert.equal(row.previousSha256, null);
    assert.equal(git('ls-tree', '-z', auth.predecessor, '--', row.path).length, 0);
  }
  historical(auth.reviewedCandidate, row.path, row.currentSha256);
  assert.equal(sha(readF41RegularFile(root, row.path)), row.currentSha256, 'F41_AUTH_SOURCE_INVALID: ' + row.path);
}
// The previous exact authorization remains independently bounded to its own commit.
const consolidatedDecision = 'infra/testing/owner-parity.f41-consolidated-24-approval.json';
const consolidatedBase = '3024235a7f6fd9a5d6ef31306ca2e5d71f8bf3a3';
const consolidatedCandidate = 'd7a158d2b75660911fab37d2c0937f8762899ae4';
const consolidatedTree = '14f434afd6ea9b69319e80f181cab755b89e3b7c';
const consolidatedBytes = readF41RegularFile(root, consolidatedDecision);
assert.equal(sha(consolidatedBytes), 'ef2c5c0aef9ed26b0b331ade7b5b61a61be159e0c2312001bbba8431f31d16c1', 'F41_CONSOLIDATED_DECISION_INVALID');
const consolidated = JSON.parse(consolidatedBytes);
assert.equal(consolidated.version, 'F41-CONSOLIDATED-EXACT-24-APPROVAL-V1');
assert.equal(consolidated.policy, 'DIRECT_OWNER_APPROVAL');
assert.equal(consolidated.independentReview, false);
assert.equal(consolidated.runtimeSecurityCertified, false);
assert.equal(consolidated.productionGo, false);
assert.equal(consolidated.predecessor, consolidatedBase);
assert.equal(consolidated.reviewedCandidate, consolidatedCandidate);
assert.equal(consolidated.reviewedTree, consolidatedTree);
assert.equal(git('rev-parse', consolidatedCandidate + '^{tree}').toString().trim(), consolidatedTree);
git('merge-base', '--is-ancestor', consolidatedBase, consolidatedCandidate);
git('merge-base', '--is-ancestor', consolidatedCandidate, 'HEAD');
const consolidatedPaths = consolidated.changes.map(row => row.path);
assert.equal(consolidatedPaths.length, 24);
assert.equal(new Set(consolidatedPaths).size, 24);
assert.deepEqual(git('diff', '--no-renames', '--name-only', '-z', consolidatedBase, consolidatedCandidate).toString().split('\0').slice(0,-1).sort(), [...consolidatedPaths].sort(), 'F41_CONSOLIDATED_HISTORICAL_SCOPE_INVALID');
for (const row of consolidated.changes) {
  assert.equal(row.mode, '100644');
  if (row.previousSha256 === null) assert.equal(git('ls-tree', '-z', consolidatedBase, '--', row.path).length, 0);
  else historical(consolidatedBase, row.path, row.previousSha256);
  historical(consolidatedCandidate, row.path, row.currentSha256);
  assert.equal(sha(readF41RegularFile(root, row.path)), row.currentSha256, 'F41_CONSOLIDATED_SOURCE_INVALID: ' + row.path);
}
const consolidatedGovernanceDelta = [guard, verifier, consolidatedDecision].sort();
assert.deepEqual(git('diff', '--no-renames', '--name-only', '-z', consolidatedCandidate, 'HEAD').toString().split('\0').slice(0,-1).sort(), consolidatedGovernanceDelta, 'F41_CONSOLIDATED_GOVERNANCE_SCOPE_INVALID');
const exactAuthDelta = [guard, verifier, authDecision, ...authPaths].sort();
assert.deepEqual(git('diff', '--no-renames', '--name-only', '-z', auth.predecessor, consolidatedBase).toString().split('\0').slice(0,-1).sort(), exactAuthDelta, 'F41_AUTH_SUCCESSOR_SCOPE_INVALID');

const approvedDelta = [
  guard,
  verifier,
  directOwnerDecisionPath,
  case031Decision,
  case031Path,
  auditfixDecision,
  ...auditfixPaths,
  authDecision,
  ...authPaths,
  consolidatedDecision,
  ...consolidatedPaths,
].sort();
      const actualDelta = git('diff', '--no-renames', '--name-only', '-z', directOwnerBase, 'HEAD').toString().split('\0').slice(0,-1).sort();
      assert.deepEqual(actualDelta, approvedDelta, 'F41_OWNER_GOVERNANCE_SCOPE_INVALID');
      return verifyF41DirectOwnerApproval(readF41RegularFile(root, directOwnerDecisionPath), group);
    }
    assert.equal(authorityPolicy, 'INDEPENDENT_SIGNATURE', 'F41_AUTHORITY_POLICY_INVALID');
    assert.ok(technicalReviewerSpkiPem, 'F41_INDEPENDENT_AUTHORITY_UNENROLLED: ' + group);
    const payload = Buffer.from(JSON.stringify({
      version: '2x1-owner-parity-f41-v1', group, scopeSha256: scopeHash,
      adapterSha256: adapterHash, verifierSha256: sha(readF41RegularFile(root, verifier)),
    }));
    verifyF41Approval(readF41RegularFile(root, receipts[group]), technicalReviewerSpkiPem, payload);
  }

  function verifyAll() {
    const count = verifyIntegrity();
    verifyAuthorization('OWNER_3354_EXACT_EIGHT');
    verifyAuthorization('REPORTS_MOBILE_ONLY');
    return count;
  }

  function readPrevious(path) {
    if (path === guard) {
      verifyAll();
      return Buffer.from(oldGuard);
    }
    if (path === 'apps/web/src/features/auth/auth-provider.tsx') {
      verifyAll();
      return historical('d6d07e6e1b8d9f1da39b99691b212fd11ee06c11', path, '4d847e8ce76e8aacc5e6dfcfa82a8ffdfaca69cd7cacf545106bbc2f61f4fc8c');
    }
    // Preserve the historical assertions, never substitute bytes for unreviewed files.
    const approved = JSON.parse(readF41RegularFile(root, 'infra/testing/owner-parity.f41-consolidated-24-approval.json')).changes.find(row => row.path === path);
    if (approved) {
      verifyAll();
      assert.notEqual(approved.previousSha256, null, 'F41_CONSOLIDATED_NO_PREDECESSOR: ' + path);
      return historical('3024235a7f6fd9a5d6ef31306ca2e5d71f8bf3a3', path, approved.previousSha256);
    }
    if (!previous.has(path)) return reader(path);
    verifyAll();
    return Buffer.from(previous.get(path));
  }

  return Object.freeze({ paths: Object.freeze([...rows.keys()]), verifyGuard, verifyCurrent, verifyIntegrity, verifyAll, readPrevious });
}
