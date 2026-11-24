import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./ci-runner-disk-preflight.sh', import.meta.url));
const content = readFileSync(script, 'utf8');

test('hosted disk preflight is syntactically valid and has a closed scope', () => {
  execFileSync('bash', ['-n', script]);
  assert.match(content, /RUNNER_ENVIRONMENT:-.*github-hosted/);
  assert.match(content, /GITHUB_WORKSPACE:-.*\/home\/runner\/work/);
  assert.match(content, /id -un/);
  assert.match(content, /CI_DISK_HOST_GUARD/);
  assert.match(content, /CI_DISK_INSUFFICIENT/);
  assert.match(content, /prepare\) minimum_kib=\$\(\( 6 \* 1024 \* 1024 \)\)/);
  assert.match(content, /reclaim-cache\) minimum_kib=\$\(\( 3 \* 1024 \* 1024 \)\)/);
  assert.doesNotMatch(content, /20 \* 1024 \* 1024/);
  assert.match(content, /docker builder prune --all --force/);
  assert.doesNotMatch(content, /docker system prune|docker volume prune/);
  assert.doesNotMatch(content, /rm -rf\s+["']?\$\{?(GITHUB_WORKSPACE|RUNNER_TEMP)/);
  assert.match(content, /\/usr\/local\/lib\/android/);
  assert.match(content, /\/usr\/share\/dotnet/);
  assert.match(content, /\/usr\/share\/swift/);
});

test('preflight refuses a workstation even when GitHub-related flags are present', () => {
  const cmd = spawnSync('bash', [script, 'prepare'], {
    encoding: 'utf8', timeout: 4000,
    env: {
      ...process.env,
      GITHUB_ACTIONS: 'false', RUNNER_ENVIRONMENT: 'self-hosted',
      RUNNER_OS: 'Linux', GITHUB_WORKSPACE: process.cwd(),
      RUNNER_TEMP: '/tmp',
    },
  });
  assert.equal(cmd.status, 81);
  assert.match(cmd.stderr, /CI_DISK_HOST_GUARD/);
});

test('unrecognized cleanup modes are rejected before any Docker command', () => {
  const cmd = spawnSync('bash', [script, 'unsafe-all'], {
    encoding: 'utf8', timeout: 4000,
    env: { ...process.env, GITHUB_ACTIONS: 'false' },
  });
  assert.equal(cmd.status, 80);
  assert.match(cmd.stderr, /CI_DISK_INVALID_MODE/);
});
