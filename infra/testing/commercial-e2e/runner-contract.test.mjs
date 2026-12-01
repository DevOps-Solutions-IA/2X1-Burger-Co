import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
const source = '298f3be2ff0de1f3ba5ff993f68a82a302cbbba3';
const script = fileURLToPath(new URL('./run.sh', import.meta.url));
const runner = readFileSync(script, 'utf8');
const plan = JSON.parse(readFileSync(new URL('./execution-plan.json', import.meta.url), 'utf8'));
test('shell syntax is valid', () => execFileSync('bash', ['-n', script]));
test('all 45 distinct test paths match the certified Git objects', () => {
  assert.equal(plan.length,45);
  assert.equal(new Set(plan.map(x=>x.id)).size,45);
  assert.equal(new Set(plan.map(x=>x.file)).size,45);
  assert.equal(plan.filter(x=>x.profile==='legacy').length,30);
  assert.equal(plan.filter(x=>x.profile==='worker').length,15);
  for (const row of plan) {
    assert.match(row.id,/^\d{3}$/);
    assert.match(row.file,/^tests\/e2e\/[a-zA-Z0-9_.-]+\.spec\.ts$/);
    assert.equal(createHash('sha256').update(execFileSync('git',['show',`${source}:${row.file}`])).digest('hex'),row.sha256);
  }
});
test('run marker agrees with fixture normalization for short and long run IDs', () => {
  const segment=runner.match(/^MARKER=\$\{RUN\/\/-\/_\}\nif .*\n(?:test -n "\$MARKER")$/m);
  assert.ok(segment);
  for(const run of ['x','short-run','fullretry-scoped-160458','comm-20261201170000-abcdef12']) {
    const result=execFileSync('bash',['-ec',`RUN="$1"\n${segment[0]}\nprintf '%s' "$MARKER"`,'_',run],{encoding:'utf8'});
    assert.equal(result,run.replaceAll('-','_').slice(-24));
    assert.ok(result.length>0);
  }
});
test('both independent fixture profiles are prepared and per-case snapshots do not overwrite one another', () => {
  assert.match(runner,/^for PROFILE in legacy worker$/m);
  assert.match(runner,/if \[ "\$PROFILE" = worker \]; then/);
  assert.match(runner,/\$CASE\/db-snapshot\.txt/);
  assert.doesNotMatch(runner,/\$OUT\/db-snapshot-001\.txt/);
});
