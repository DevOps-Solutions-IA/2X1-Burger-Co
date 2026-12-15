import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';

test('canary deployment renders a complete fail-closed environment before Docker startup', () => {
  const root = process.cwd();
  const stateDir = mkdtempSync(path.join(tmpdir(), 'inventory-canary-config-'));
  const recordPath = path.join(stateDir, 'artifact-record.json');
  const digest = `sha256:${'a'.repeat(64)}`;
  writeFileSync(recordPath, JSON.stringify({
    manifest: {
      buildId: 'phase7-config-test',
      dirtyBuild: false,
      schemaMigrationCount: 38,
      migrationInventory: Array.from({ length: 38 }, (_, index) => `migration-${index + 1}`),
    },
    api: { digest },
    web: { digest },
  }));

  const result = spawnSync('bash', [
    path.join(root, 'infra/release/canary-deploy.sh'),
    recordPath,
    stateDir,
  ], {
    cwd: root,
    env: { ...process.env, CANARY_CONFIG_ONLY: 'true' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);

  const rendered = readFileSync(path.join(stateDir, 'canary.env'), 'utf8');
  for (const expected of [
    'CANARY_PUBLIC_WEB_ORIGIN=https://canary-web.local.invalid',
    'CANARY_PUBLIC_PAYMENTS_BASE_URL=https://canary-pay.local.invalid',
    'CANARY_PUBLIC_API_URL=https://canary-api.local.invalid',
    `CANARY_API_DIGEST=${digest}`,
    `CANARY_WEB_DIGEST=${digest}`,
  ]) {
    assert.match(rendered, new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  }
  assert.match(rendered, /^CANARY_CRM_IDENTITY_HASH_SECRET=[a-f0-9]{96}$/m);
});

test('canary deployment waits for bounded service health before smoke', () => {
  const deploy = readFileSync('infra/release/canary-deploy.sh', 'utf8');
  assert.match(
    deploy,
    /docker compose[^\n]*up -d --force-recreate \\\n\s+--wait --wait-timeout 120 canary-api canary-web/,
  );
  for (const binding of [
    'export CANARY_API_IMAGE="$API_DIGEST"',
    'export CANARY_WEB_IMAGE="$WEB_DIGEST"',
    'export CANARY_API_DIGEST="$API_DIGEST"',
    'export CANARY_WEB_DIGEST="$WEB_DIGEST"',
    'export RELEASE_BUILD_ID="$BUILD_ID"',
  ]) {
    assert.ok(deploy.includes(binding), `missing explicit release binding: ${binding}`);
  }
  assert.match(deploy, /INITIALIZED_FILE="\$STATE_DIR\/database-initialized"/);
  assert.match(deploy, /if \[\[ ! -f "\$INITIALIZED_FILE" \]\]; then/);
  assert.match(deploy, /seed-versioned-canary\.sh/);
  assert.doesNotMatch(deploy, /pnpm --dir "\$ROOT_DIR\/apps\/api" exec tsx "\$ROOT_DIR\/prisma\/seed\.ts"/);
  assert.doesNotMatch(deploy, /canary-migrate[^\n]*tsx/);
});

test('rollback canary uses the exact compatible predecessor and rejects obsolete frontiers', () => {
  const status = JSON.parse(readFileSync('.engineering/sofia-production/master-status.json', 'utf8'));
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const compatibleBaseline = 'c4e79c7863fb97672ea321a81cad49a085a50f52';
  const previous43 = '569fa28d3f029d72814e00632ae3e59b4e666a16';
  const previousBaseline = '34babf150c860883a476af9e6015648ee892ff77';
  const retiredBaseline = '4156efdf27097463aacd6b5a73c3e103404c849c';
  const history = sha => execFileSync('git', ['ls-tree', '-d', '--name-only', `${sha}:prisma/migrations`],
    { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert.match(status.productionSha, /^[a-f0-9]{40}$/);
  const f45Runtime = 'd1e3559681885e79ee427f123f3e891550ef2fe5';
  const kitchenPos = '2e9f5270b4d26a075f050d8315dd3cbaf0ed2e64';
  const exactCanonical = process.env.F45_CANONICAL_RELEASE === 'true';
  const f46Source = '758394e4ef1658c22e605229872e1fe15cfe124e';
  const f46Baseline = 'a43f9275718ea9df07f45c4b8438a1d3944687a2';
  const current = execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim();
  const isF46 = process.env.F45_SOURCE_SHA === f46Source ||
    ((!process.env.F45_SOURCE_SHA || process.env.F45_SOURCE_SHA === current) &&
      spawnSync('git', ['merge-base','--is-ancestor',f46Source,current]).status === 0);

  const f45Source = isF46 ? f45Runtime : exactCanonical ? process.env.GITHUB_SHA : process.env.F45_SOURCE_SHA === kitchenPos ? kitchenPos : f45Runtime;
  if (exactCanonical) assert.match(f45Source, /^[a-f0-9]{40}$/);
  if (f45Source === kitchenPos) execFileSync('git', ['diff', '--exit-code', f45Runtime, kitchenPos, '--', 'prisma']);
  const f45Baseline = '3fcbee42d309cd27329b8ae651754e795d42260b';
  const isF45 = process.env.F45_SOURCE_SHA === f45Source;
  if (isF45 || isF46) {
    assert.match(workflow, /BASELINE_REF=c4e79c7863fb97672ea321a81cad49a085a50f52\s+if \[\[ "\$F45_SOURCE_SHA" != "\$GITHUB_SHA" \|\| "\$F45_CANONICAL_RELEASE" == true \]\]; then[\s\S]*?BASELINE_REF=3fcbee42d309cd27329b8ae651754e795d42260b\s+fi/);
    assert.ok(workflow.includes('build-artifacts.sh "$BASELINE_REF"'));
    assert.equal(history(f45Source).length, 45);
    assert.equal(history(f45Source).at(-1), '20261207010000_whatsapp_automatic_notices');
    assert.deepEqual(history(f45Baseline), history(f45Source));
    assert.deepEqual(history(f45Source).slice(0,-1), history(compatibleBaseline));
    execFileSync('git', ['merge-base', '--is-ancestor', f45Baseline, f45Source]);
    execFileSync('git', ['diff', '--exit-code', f45Baseline, f45Source, '--', 'prisma']);
  } else {
    assert.ok(workflow.includes('build-artifacts.sh ' + compatibleBaseline));
  }
  if (isF46) {
    assert.equal(execFileSync('git', ['rev-parse', f46Source + '^{tree}'], { encoding: 'utf8' }).trim(),
      'd279014b99c4ecdbc519fc3b8d5c9944297ce81b');
    assert.equal(history(f46Source).length, 46);
    assert.equal(history(f46Source).at(-1), '20261212010000_dynamic_catalog_brands');
    assert.deepEqual(history(f46Source).slice(0, -1), history(f45Runtime));
    assert.deepEqual(history(f46Baseline), history(f46Source));
    execFileSync('git', ['merge-base', '--is-ancestor', f46Baseline, f46Source]);
    execFileSync('git', ['diff', '--exit-code', f46Baseline, f46Source, '--', 'prisma']);
    const selection = workflow.slice(workflow.indexOf('BASELINE_REF=c4e79c7863fb97672ea321a81cad49a085a50f52'),
      workflow.indexOf('BASELINE_OUTPUT='));
    assert.ok(selection.includes('git merge-base --is-ancestor ' + f46Source + ' HEAD'));
    assert.ok(selection.includes('BASELINE_REF="$(node infra/testing/schema46-binding.mjs)" || exit 1'));
    const patchedBaseline = '634258dabab82cc71495255b63fbe3b77521673a';
    assert.equal(history(patchedBaseline).length, 46);
    execFileSync('git', ['merge-base','--is-ancestor',f46Baseline,patchedBaseline]);
    execFileSync('git', ['merge-base','--is-ancestor',patchedBaseline,current]);
    execFileSync('git', ['diff','--exit-code',patchedBaseline,current,'--','prisma','package.json','pnpm-lock.yaml']);
    const successor = '7aa39c0d46f2b32c334ce4239440469cae8ece06';
    const recoveryRef = spawnSync('git',['merge-base','--is-ancestor',successor,current]).status === 0 ? successor : patchedBaseline;
    assert.equal(history(recoveryRef).length,46);
    execFileSync('git',['merge-base','--is-ancestor',patchedBaseline,recoveryRef]);
    execFileSync('git',['diff','--exit-code',recoveryRef,current,'--','prisma','package.json','pnpm-lock.yaml']);
    assert.ok(selection.includes('test "$BASELINE_REF" = ' + recoveryRef));
    assert.ok(selection.includes('git merge-base --is-ancestor "$BASELINE_REF" HEAD'));
    assert.ok(selection.indexOf(recoveryRef) > selection.indexOf('BASELINE_REF=' + f45Baseline));
  }
  for (const incompatible of [previous43, previousBaseline, retiredBaseline]) {
    assert.ok(!workflow.includes(`build-artifacts.sh ${incompatible}`));
  }
  assert.ok(workflow.includes('verify-rollback-frontier.mjs'));
  assert.ok(workflow.indexOf('verify-rollback-frontier.mjs') < workflow.lastIndexOf('rollback-drill.sh'));
  assert.equal(history(compatibleBaseline).length, 44);
  assert.equal(history(previous43).length, 43);
  assert.deepEqual(history(compatibleBaseline).slice(0, -1), history(previous43));
  assert.equal(history(previous43).at(-1), '20261126040000_dining_table_group_memberships');
  assert.equal(execFileSync('git', [
    'diff', '--name-status', '--no-renames', previous43, compatibleBaseline, '--', 'prisma/migrations',
  ], { encoding: 'utf8' }).trim(), 'A\tprisma/migrations/20261205010000_delivery_destination_authority/migration.sql');
  assert.equal(history(previousBaseline).length, 42);
  execFileSync('git', ['merge-base', '--is-ancestor', compatibleBaseline, 'HEAD']);
  if (!isF45 && !isF46) execFileSync('git', ['diff', '--exit-code', compatibleBaseline, 'HEAD', '--', 'prisma/migrations']);
  assert.equal(history(retiredBaseline).length, 38);
  assert.equal(history(compatibleBaseline).at(-1), '20261205010000_delivery_destination_authority');
  assert.notEqual(compatibleBaseline, status.productionSha);
});
