import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const runner = path.join(root, 'infra/release/seed-versioned-canary.sh');
const baseline = '4156efdf27097463aacd6b5a73c3e103404c849c';
const canaryUrl = 'postgresql://canary:private@127.0.0.1:55433/inventory_fastfood_system_canary_test?schema=public';
const tempPrefix = '.canary-historical-seed.';

function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'versioned-canary-seed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'calls.log');
  const record = path.join(dir, 'record.json');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(record, JSON.stringify({ manifest: { gitCommit: baseline } }));
  const mock = path.join(bin, 'pnpm');
  writeFileSync(mock, `#!/usr/bin/env bash
set -Eeuo pipefail
if [[ " $* " == *" exec prisma generate --schema "* ]]; then
  schema="\${!#}"
  test -s "$schema"
  if [[ "$schema" == "$CANARY_CURRENT_SCHEMA" ]]; then
    grep -q 'requiresBundle' "$schema"
    printf 'restore\\n' >> "$CANARY_SEED_TEST_LOG"
  else
    ! grep -q 'requiresBundle' "$schema"
    grep -q 'model Product' "$schema"
    printf 'baseline-generate\\n' >> "$CANARY_SEED_TEST_LOG"
  fi
elif [[ " $* " == *" exec tsx "* ]]; then
  file="\${!#}"
  test -s "$file"
  grep -q 'Hamburguesa 2x1' "$file"
  printf 'baseline-seed\\n' >> "$CANARY_SEED_TEST_LOG"
  if [[ "\${CANARY_FORCE_SEED_FAILURE:-false}" == true ]]; then exit 71; fi
else
  exit 37
fi
`);
  chmodSync(mock, 0o700);
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + path.dirname(process.execPath) + path.delimiter + process.env.PATH,
    DATABASE_URL: canaryUrl,
    CANARY_SEED_TEST_LOG: log,
    CANARY_CURRENT_SCHEMA: path.join(root, 'prisma/schema.prisma'),
  };
  return { dir, log, record, env };
}

function historicalTempFolders() {
  return readdirSync(path.join(root, 'prisma')).filter(item => item.startsWith(tempPrefix));
}
function execute(f) {
  return spawnSync('bash', [runner, f.record], { cwd: root, env: f.env, encoding: 'utf8' });
}

test('historical seed uses its own Prisma schema and seed and restores candidate client', t => {
  const f = setup(t);
  const before = historicalTempFolders();
  const res = execute(f);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(readFileSync(f.log, 'utf8').trim().split('\n'), [
    'baseline-generate', 'baseline-seed', 'restore',
  ]);
  assert.deepEqual(historicalTempFolders(), before);
});

test('seed failure still restores the candidate client and deletes transient source', t => {
  const f = setup(t);
  const before = historicalTempFolders();
  f.env.CANARY_FORCE_SEED_FAILURE = 'true';
  const res = execute(f);
  assert.equal(res.status, 71, res.stderr);
  assert.deepEqual(readFileSync(f.log, 'utf8').trim().split('\n'), [
    'baseline-generate', 'baseline-seed', 'restore',
  ]);
  assert.deepEqual(historicalTempFolders(), before);
});

test('non-test database and untrusted source are rejected before any Prisma operation', t => {
  const f = setup(t);
  for (const url of [
    'postgresql://postgres:admin@localhost:5432/production',
    'postgresql://postgres:admin@localhost:5432/inventory_fastfood_system_canary',
  ]) {
    f.env.DATABASE_URL = url;
    const res = execute(f);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Refusing to seed/);
    assert.equal(existsSync(f.log), false);
  }
  f.env.DATABASE_URL = canaryUrl;
  writeFileSync(f.record, JSON.stringify({ manifest: { gitCommit: 'malicious:HEAD' } }));
  const res = execute(f);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /Invalid canary source revision/);
  assert.equal(existsSync(f.log), false);
});
