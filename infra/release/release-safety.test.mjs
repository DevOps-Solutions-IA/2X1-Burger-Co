import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const common = path.join(root, 'infra/scripts/common.sh');
const verifier = path.join(root, 'infra/release/verify-runtime-identity.mjs');
const artifactBuilder = path.join(root, 'infra/release/build-artifacts.sh');
const artifactLoader = path.join(root, 'infra/release/load-artifacts.sh');
const runtimeDigest = path.join(root, 'infra/release/runtime-artifact-digest.mjs');
const ciWorkflow = path.join(root, '.github/workflows/ci.yml');
const cdWorkflow = path.join(root, '.github/workflows/cd.yml');
const apiDockerfile = path.join(root, 'infra/docker/Dockerfile.api');
const webDockerfile = path.join(root, 'infra/docker/Dockerfile.web');
const webNextConfig = path.join(root, 'apps/web/next.config.ts');
const webLayout = path.join(root, 'apps/web/src/app/layout.tsx');
const webPackage = path.join(root, 'apps/web/package.json');
const commit = 'a'.repeat(40);
const apiDigest = `sha256:${'b'.repeat(64)}`;
const webDigest = `sha256:${'c'.repeat(64)}`;

test('image reference validation rejects shell syntax and accepts a pinned registry path', () => {
  execFileSync('bash', ['-c', `source "$1"; validate_image_reference "$2"`, '_', common, `registry.example.com/team/api@${apiDigest}`]);
  const malicious = spawnSync('bash', ['-c', `source "$1"; validate_image_reference "$2"`, '_', common, `registry.example.com/team/api'$(touch /tmp/injected)'@${apiDigest}`]);
  assert.notEqual(malicious.status, 0);
});

test('database URL targeting preserves credentials while replacing only the database', () => {
  const output = execFileSync('bash', [
    '-c',
    `source "$1"; database_url_for_database "$2" "$3"`,
    '_',
    common,
    'postgresql://backup_user:synthetic_password@db.internal:5432/source_db?schema=public',
    'restore_target',
  ], { encoding: 'utf8' });
  const parsed = new URL(output);
  assert.equal(parsed.pathname, '/restore_target');
  assert.equal(parsed.username, 'backup_user');
  assert.equal(parsed.hostname, 'db.internal');
  assert.equal(parsed.searchParams.get('schema'), 'public');
});

test('portable checksum verifies the artifact after relocation and rejects corruption', () => {
  const first = mkdtempSync(path.join(tmpdir(), 'inventory-checksum-source-'));
  const second = mkdtempSync(path.join(tmpdir(), 'inventory-checksum-target-'));
  const artifact = path.join(first, 'backup.dump.gpg');
  writeFileSync(artifact, 'encrypted-test-artifact');
  execFileSync('bash', ['-c', `source "$1"; write_portable_sha256 "$2"`, '_', common, artifact]);
  renameSync(artifact, path.join(second, 'backup.dump.gpg'));
  renameSync(`${artifact}.sha256`, path.join(second, 'backup.dump.gpg.sha256'));
  execFileSync('bash', ['-c', `source "$1"; verify_sha256_file "$2"`, '_', common, path.join(second, 'backup.dump.gpg')]);
  writeFileSync(path.join(second, 'backup.dump.gpg'), 'corrupt');
  const corrupted = spawnSync('bash', ['-c', `source "$1"; verify_sha256_file "$2"`, '_', common, path.join(second, 'backup.dump.gpg')]);
  assert.notEqual(corrupted.status, 0);
});

test('runtime identity requires clean matching commits, build IDs and non-null digests', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'inventory-runtime-identity-'));
  const apiPath = path.join(directory, 'api.json');
  const webPath = path.join(directory, 'web.json');
  const base = { commitSha: commit, buildId: 'build-1', migrationCount: 32, releaseManifestVersion: 1 };
  writeFileSync(apiPath, JSON.stringify({ ...base, artifactDigest: apiDigest }));
  writeFileSync(webPath, JSON.stringify({ ...base, artifactDigest: webDigest }));
  const output = execFileSync('node', [verifier, apiPath, webPath, commit, apiDigest, webDigest], { encoding: 'utf8' });
  assert.equal(JSON.parse(output).digestsVerified, true);

  writeFileSync(apiPath, JSON.stringify({ ...base, artifactDigest: null }));
  const missingDigest = spawnSync('node', [verifier, apiPath, webPath, commit, apiDigest, webDigest]);
  assert.notEqual(missingDigest.status, 0);
  assert.match(readFileSync(webPath, 'utf8'), /build-1/);
});

test('release builds bind BuildKit layer timestamps to the source commit epoch', () => {
  const source = readFileSync(artifactBuilder, 'utf8');
  assert.match(source, /--build-arg "SOURCE_DATE_EPOCH=\$EPOCH"/);
  assert.match(source, /COMMON_ARGS=\(\s*--no-cache/);
  assert.match(source, /RELEASE_REPRODUCIBILITY_SECRET="\$\{RELEASE_REPRODUCIBILITY_SECRET:-\}"/);
  assert.match(source, /EPOCH="\$\(git -C "\$ROOT_DIR" show -s --format=%ct "\$COMMIT"\)"/);
  assert.match(source, /find "\$TEMP_DIR\/\.release" -exec touch -h -d "@\$EPOCH"/);
  for (const dockerfile of [apiDockerfile, webDockerfile]) {
    const dockerSource = readFileSync(dockerfile, 'utf8');
    assert.match(dockerSource, /ARG SOURCE_DATE_EPOCH/);
    assert.match(dockerSource, /find \/app .*touch -h -d "@\$\{SOURCE_DATE_EPOCH\}"/);
  }
  const webSource = readFileSync(webDockerfile, 'utf8');
  assert.match(webSource, /--mount=type=secret,id=release_reproducibility_secret/);
  assert.match(webSource, /node infra\/release\/normalize-next-build\.mjs apps\/web\/\.next/);
  assert.match(webSource, /node infra\/release\/normalize-next-build\.mjs apps\/web\/\.next\/standalone\/apps\/web\/\.next/);
  assert.doesNotMatch(webSource, /ARG (?:NEXT_SERVER_ACTIONS_ENCRYPTION_KEY|RELEASE_REPRODUCIBILITY_SECRET)/);
  assert.match(readFileSync(artifactBuilder, 'utf8'), /--secret id=release_reproducibility_secret,env=RELEASE_REPRODUCIBILITY_SECRET/);
  const loaderSource = readFileSync(artifactLoader, 'utf8');
  assert.match(loaderSource, /archive checksum mismatch/);
  assert.match(loaderSource, /loaded image identity mismatch/);
});

test('release packaging normalizes installed dependencies in their creation layer and scopes generated output', () => {
  for (const dockerfile of [apiDockerfile, webDockerfile]) {
    const source = readFileSync(dockerfile, 'utf8');
    const deps = source.slice(source.indexOf('FROM base AS deps'), source.indexOf('FROM deps AS'));
    assert.match(deps, /if pnpm install --frozen-lockfile; then break; fi/);
    assert.match(deps, /done;[\s\S]*?find \/app -exec touch -h -d/);
    assert.doesNotMatch(deps, /^RUN find \/app /m);
  }
  const api = readFileSync(apiDockerfile, 'utf8');
  const web = readFileSync(webDockerfile, 'utf8');
  assert.match(api, /find \/app\/apps\/api\/dist -exec touch -h -d/);
  assert.match(api, /find \/runtime -exec touch -h -d/);
  assert.match(web, /find \/app\/apps\/web\/\.next -exec touch -h -d/);
  assert.match(web, /chown -R node:node \/app &&[\s\S]*?find \/app -exec touch -h -d/);
});

test('release source extraction preserves tracked permissions under restrictive caller umask', () => {
  const source = readFileSync(artifactBuilder, 'utf8');
  const extraction = source.split('\n').find(line => line.startsWith('(umask 022; git -C '));
  assert.ok(extraction, 'missing isolated source extraction');
  const check = spawnSync('bash', ['-c', `set -euo pipefail; umask 077; ROOT_DIR="$1"; COMMIT=$(git -C "$ROOT_DIR" rev-parse HEAD); TEMP_DIR=$(mktemp -d); trap 'rm -rf "$TEMP_DIR"' EXIT; ${extraction}; test "$(stat -c %a "$TEMP_DIR")" = 700; test "$(stat -c %a "$TEMP_DIR/apps/api/src/assets/brand-logo.png")" = 644; test "$(stat -c %a "$TEMP_DIR/infra/release/build-artifacts.sh")" = 755; test "$(umask)" = 0077`, '_', root], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.match(source, /test "\$\(id -u\)" -ne 0 && test -r \/app\/apps\/api\/dist\/assets\/brand-logo\.png/);
});

test('generated release metadata remains readable under private caller umask', () => {
  const source = readFileSync(artifactBuilder, 'utf8');
  const start = source.indexOf('mkdir -m 0755 "$TEMP_DIR/.release"');
  const end = source.indexOf('\nBUILD_ID=', start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  const check = spawnSync('bash', ['-c', `set -euo pipefail; umask 077; ROOT_DIR="$1"; COMMIT=$(git -C "$ROOT_DIR" rev-parse HEAD); EPOCH=$(git -C "$ROOT_DIR" show -s --format=%ct "$COMMIT"); TEMP_DIR=$(mktemp -d); trap 'rm -rf "$TEMP_DIR"' EXIT; (umask 022; git -C "$ROOT_DIR" archive "$COMMIT" | tar -x -C "$TEMP_DIR"); ${block.trimEnd()}; test "$(stat -c %a "$TEMP_DIR")" = 700; test "$(stat -c %a "$TEMP_DIR/.release")" = 755; test "$(stat -c %a "$TEMP_DIR/.release/release-manifest.json")" = 644; test "$(stat -c %a "$TEMP_DIR/.release/sbom.cdx.json")" = 644; test "$(umask)" = 0077`, '_', root], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.match(source, /install -m 0644 .*release-manifest\.json/);
  assert.equal((source.match(/test -r \/app\/release-manifest\.json/g) || []).length, 2);
});

test('artifact builds fail closed and dependency fetch retries are bounded', () => {
  const workflow = readFileSync(ciWorkflow, 'utf8');
  assert.doesNotMatch(workflow, /build-artifacts\.sh[^\n]*\|\s*tail/);
  assert.match(workflow, /FIRST_OUTPUT="\$\(\.\/infra\/release\/build-artifacts\.sh/);
  assert.match(workflow, /SECOND_OUTPUT="\$\(RELEASE_OUTPUT_DIR=/);
  assert.match(workflow, /BASELINE_OUTPUT="\$\(RELEASE_TAG_SUFFIX=-baseline/);
  assert.match(workflow, /test -f "\$FIRST_RECORD"/);
  assert.match(workflow, /test -f "\$SECOND_RECORD"/);
  assert.match(workflow, /test -f "\$BASELINE_RECORD"/);

  for (const dockerfile of [apiDockerfile, webDockerfile]) {
    const source = readFileSync(dockerfile, 'utf8');
    assert.match(source, /for attempt in 1 2 3/);
    assert.match(source, /test "\$attempt" -lt 3 \|\| exit 1/);
    assert.match(source, /sleep "\$\(\(attempt \* 2\)\)"/);
  }
});

test('runtime images contain only application dependencies and no package managers', () => {
  const apiSource = readFileSync(apiDockerfile, 'utf8');
  const webSource = readFileSync(webDockerfile, 'utf8');

  assert.match(apiSource, /pnpm --filter @inventory-fastfood\/api deploy --prod --legacy \/runtime/);
  assert.match(apiSource, /node \/runtime\/node_modules\/prisma\/build\/index\.js/);
  assert.match(apiSource, /cp \/app\/prisma\/schema\.prisma \/runtime\/prisma\/schema\.prisma/);
  assert.match(apiSource, /generate --schema \/runtime\/prisma\/schema\.prisma/);
  assert.match(apiSource, /COPY --from=runtime-deps \/runtime\/node_modules \.\/node_modules/);
  assert.doesNotMatch(apiSource, /COPY --from=runtime-deps \/app\/node_modules/);

  for (const source of [apiSource, webSource]) {
    assert.match(source, /rm -rf \/usr\/local\/lib\/node_modules\/npm \/usr\/local\/lib\/node_modules\/corepack \/opt\/yarn-v1\.22\.22/);
    assert.match(source, /rm -f \/usr\/local\/bin\/npm \/usr\/local\/bin\/npx \/usr\/local\/bin\/corepack/);
  }
});

test('Web release inputs use collision-safe module IDs and vendored fonts', () => {
  const config = readFileSync(webNextConfig, 'utf8');
  assert.match(config, /DeterministicModuleIdsPlugin/);
  assert.match(config, /maxLength:\s*8/);
  assert.match(config, /failOnConflict:\s*true/);

  const layout = readFileSync(webLayout, 'utf8');
  assert.doesNotMatch(layout, /next\/font\/google/);
  assert.match(layout, /@fontsource-variable\/montserrat/);
  assert.match(layout, /@fontsource\/poppins\/latin-700\.css/);

  const dependencies = JSON.parse(readFileSync(webPackage, 'utf8')).dependencies;
  assert.equal(dependencies['@fontsource-variable/montserrat'], '5.3.0');
  assert.equal(dependencies['@fontsource/poppins'], '5.3.0');
});

test('complete runtime digest includes packaged tmp and run content', () => {
  const runtimeRoot = mkdtempSync(path.join(tmpdir(), 'inventory-runtime-rootfs-'));
  for (const directory of ['tmp', 'run', 'proc', 'etc']) {
    mkdirSync(path.join(runtimeRoot, directory), { recursive: true });
  }
  writeFileSync(path.join(runtimeRoot, 'tmp', 'packaged.txt'), 'tmp-v1');
  writeFileSync(path.join(runtimeRoot, 'run', 'packaged.txt'), 'run-v1');
  writeFileSync(path.join(runtimeRoot, 'tmp', 'runtime-artifact-digest.mjs'), 'mounted-helper-v1');
  writeFileSync(path.join(runtimeRoot, 'proc', 'runtime-value'), 'injected-v1');

  const digest = () => execFileSync('node', [runtimeDigest, 'runtime-rootfs', runtimeRoot], { encoding: 'utf8' }).trim();
  const initial = digest();
  writeFileSync(path.join(runtimeRoot, 'tmp', 'packaged.txt'), 'tmp-v2');
  const changedTmp = digest();
  assert.notEqual(changedTmp, initial);
  writeFileSync(path.join(runtimeRoot, 'run', 'packaged.txt'), 'run-v2');
  const changedRun = digest();
  assert.notEqual(changedRun, changedTmp);
  writeFileSync(path.join(runtimeRoot, 'tmp', 'runtime-artifact-digest.mjs'), 'mounted-helper-v2');
  writeFileSync(path.join(runtimeRoot, 'proc', 'runtime-value'), 'injected-v2');
  assert.equal(digest(), changedRun);
});

const localPhase3 = './.github/workflows/phase3-operational-ci.yml';
const phase3Digest = '30187c86fa8df6fdc6e65c39533f030279b42207eacc503ead1703c85d1e0d10';
function verifyActions(ci, cd, phase3) {
  const refs = text => text.split('\n').map(line => line.match(/uses:\s+([^\s#]+)/)?.[1]).filter(Boolean);
  assert.equal(createHash('sha256').update(phase3).digest('hex'),phase3Digest,'Phase 3 workflow changed');
  assert.equal(refs(ci).filter(ref=>ref===localPhase3).length,1,'expected exactly one local Phase 3 call');
  const uses = [...refs(ci).filter(ref=>ref!==localPhase3), ...refs(cd), ...refs(phase3)];
  assert.ok(uses.length > 0);
  for (const action of uses) {
    assert.match(action, /^[\w.-]+\/[\w.\/-]+@[a-f0-9]{40}$/, `${action} is not pinned to a commit`);
    assert.ok(!action.startsWith('.'), 'unexpected local action');
  }
}

test('CI third-party actions are pinned to immutable commits', () => {
  verifyActions(readFileSync(ciWorkflow,'utf8'),readFileSync(cdWorkflow,'utf8'),readFileSync(path.join(root,localPhase3),'utf8'));
});

test('reject substituted local workflows and floating action references', () => {
  const ci = readFileSync(ciWorkflow,'utf8');
  const cd = readFileSync(cdWorkflow,'utf8');
  const phase3 = readFileSync(path.join(root,localPhase3),'utf8');
  assert.throws(()=>verifyActions(ci,cd,phase3+'\n'),/workflow changed/);
  assert.throws(()=>verifyActions(ci.replace(localPhase3,'./other.yml'),cd,phase3),/exactly one/);
  assert.throws(()=>verifyActions(ci+'\n  uses: '+localPhase3,cd,phase3),/exactly one/);
  for (const ref of ['actions/checkout@main','./other.yml','actions/setup-node@v4']) {
    assert.throws(()=>verifyActions(ci+'\n  uses: '+ref,cd,phase3),/not pinned/);
    assert.throws(()=>verifyActions(ci,cd+'\n  uses: '+ref,phase3),/not pinned/);
  }
});
