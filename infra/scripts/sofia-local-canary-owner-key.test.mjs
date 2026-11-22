import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./sofia-local-canary-owner-key.sh', import.meta.url));

test('owner key ceremony has valid shell syntax', () => {
  assert.equal(spawnSync('bash', ['-n', script], { encoding: 'utf8' }).status, 0);
});

test('agents and CI cannot generate the real key non-interactively or create files', () => {
  const destination = path.join(tmpdir(), `canary-key-must-not-exist-${randomUUID()}`);
  const result = spawnSync('bash', [script, destination], { encoding: 'utf8', stdio: 'pipe' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /OWNER_TTY_REQUIRED/);
  assert.equal(existsSync(destination), false);
  assert.doesNotMatch(result.stdout + result.stderr, /BEGIN .*PRIVATE KEY/);
});
