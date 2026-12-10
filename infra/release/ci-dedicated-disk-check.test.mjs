import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('./ci-dedicated-disk-check.sh', import.meta.url));
const text = readFileSync(script, 'utf8');
const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');

test('dedicated disk admission is read-only, exact-SHA and rootless', () => {
  execFileSync('bash', ['-n', script]);
  for (const literal of ['2X1-Cocina-Build-WSL', 'cocina-ci', 'name=rootless',
    'workflow_dispatch', 'refs/heads/main', 'CI_DEDICATED_SCOPE_REFUSED',
    'CI_DEDICATED_DISK_INSUFFICIENT', 'rev-parse HEAD', 'F45_SOURCE_SHA']) {
    assert.ok(text.includes(literal), literal);
  }
  assert.doesNotMatch(text, /^\s*(?:sudo|rm|docker (?:builder|system|image|volume) prune)\b/m);
  const rejected = spawnSync('bash', [script, 'prepare'], { encoding: 'utf8',
    timeout: 4000, env: { ...process.env, GITHUB_ACTIONS: 'false' } });
  assert.equal(rejected.status, 81);
  assert.match(rejected.stderr, /CI_DEDICATED_SCOPE_REFUSED/);
});
test('pool admission allows only explicitly named isolated runners', () => {
  assert.match(text, /case "\$\{RUNNER_NAME:-\}" in/);
  assert.ok(text.includes('2X1-Cocina-Build-WSL|2X1-Cocina-Build-WSL-E2E|2X1-Cocina-Build-WSL-Recovery) ;;'));
  assert.ok(text.includes('*) echo CI_DEDICATED_SCOPE_REFUSED >&2; exit 81 ;;'));
  assert.match(text, /docker_root.*DockerRootDir/);
  assert.ok(text.includes('/home/cocina-ci/.local/share/docker'));
});

test('quality temporary storage is conditional and all release jobs retain their checks', () => {
  assert.equal((workflow.match(/--tmpfs \/var\/lib\/postgresql\/data/g) ?? []).length, 1);
  assert.match(workflow, /inputs\.release_candidate == github\.sha && '--tmpfs/);
  assert.match(workflow, /SHOW fsync; SHOW synchronous_commit; SHOW full_page_writes;/);
  assert.equal((workflow.match(/name: Delivery Phase A/g) ?? []).length, 1);
  assert.ok(workflow.indexOf('name: Delivery Phase A') < workflow.indexOf('name: API lint'));
  for (const mode of ['prepare', 'reclaim-cache']) {
    assert.equal(workflow.split('ci-dedicated-disk-check.sh ' + mode).length,
      workflow.split('ci-runner-disk-preflight.sh ' + mode).length);
  }
  assert.match(workflow, /artifact:[\s\S]*?actions\/setup-node@[a-f0-9]{40}[\s\S]*?Build immutable local artifacts/);
  assert.match(workflow, /verify-artifact-reproducibility\.mjs/);
});
