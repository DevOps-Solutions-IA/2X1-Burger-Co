import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  ENVIRONMENT, REPOSITORY, VARIABLES, SECRETS, missingNames, parseArgs, confirmedInSpanish,
  validateVariable, validatePrivateKeyContent, validateKnownHostsContent,
  isOutsideRepo,
} from './configure-staging-github.mjs';

const sourceFile = fileURLToPath(new URL('./configure-staging-github.mjs', import.meta.url));
const root = resolve(dirname(sourceFile), '../..');

test('the destination is exactly the known staging environment and all 14 workflow variables', () => {
  assert.equal(REPOSITORY, 'DevOps-Solutions-IA/2X1-Burger-Co');
  assert.equal(ENVIRONMENT, 'staging');
  assert.deepEqual(SECRETS, ['STAGING_SSH_KEY', 'STAGING_SSH_KNOWN_HOSTS']);
  assert.equal(VARIABLES.length, 14);
  assert.equal(new Set(VARIABLES).size, VARIABLES.length);
  const workflow = execFileSync('git', ['show', 'HEAD:.github/workflows/cd.yml'], { cwd: root, encoding: 'utf8' });
  for (const name of VARIABLES) assert.ok(workflow.includes(name), 'Unexpected variable name: ' + name);
  for (const name of SECRETS) assert.ok(workflow.includes(name), 'Unexpected secret name: ' + name);
});

test('plans only missing entries and never overwrites anything already present', () => {
  assert.deepEqual(missingNames(VARIABLES, SECRETS), { variables: [], secrets: [] });
  const plan = missingNames(VARIABLES.filter(x => x !== 'STAGING_HOST'), ['STAGING_SSH_KEY']);
  assert.deepEqual(plan, { variables: ['STAGING_HOST'], secrets: ['STAGING_SSH_KNOWN_HOSTS'] });
  assert.equal(missingNames([], []).variables.length, 14);
  assert.equal(missingNames([], []).secrets.length, 2);
});

test('strict validators reject injection and malformed release identity', () => {
  const accepted = new Map([
    ['STAGING_HOST', 'example.invalid'],
    ['STAGING_USER', 'deploy_user'],
    ['STAGING_PATH', '/srv/releases/2x1'],
    ['STAGING_PROTECTED_CONFIG_PATH', '/etc/2x1/runtime.env'],
    ['STAGING_BACKUP_GNUPGHOME', '/srv/backups/.gnupg'],
    ['STAGING_BACKUP_GPG_RECIPIENT', 'A'.repeat(40)],
    ['STAGING_BACKUP_GPG_SIGNING_FINGERPRINT', 'F'.repeat(40)],
    ['STAGING_BACKUP_DATABASE_IDENTITY_HASH', 'sha256:' + 'a'.repeat(64)],
    ['STAGING_API_IMAGE_REPOSITORY', 'ghcr.io/devops-solutions-ia/2x1-api'],
    ['STAGING_WEB_IMAGE_REPOSITORY', 'ghcr.io/devops-solutions-ia/2x1-web'],
    ['STAGING_COSIGN_CERTIFICATE_IDENTITY', 'https://github.com/DevOps-Solutions-IA/2X1-Burger-Co/.github/workflows/publish-ghcr.yml@refs/heads/main'],
    ['STAGING_COSIGN_OIDC_ISSUER', 'https://token.actions.githubusercontent.com'],
    ['STAGING_EXPECTED_BUILDER_ID', 'https://github.com/attestations/github-actions/build'],
    ['STAGING_EXPECTED_SOURCE_REPOSITORY', 'https://github.com/DevOps-Solutions-IA/2X1-Burger-Co'],
  ]);
  for (const [name, value] of accepted) assert.equal(validateVariable(name, value), true, name);
  for (const name of VARIABLES) {
    for (const bad of ['', 'bad\nvalue', ' abc', 'abc ', 'abc\0']) {
      assert.equal(validateVariable(name, bad), false, name + ' ' + JSON.stringify(bad));
    }
  }
  assert.equal(validateVariable('STAGING_PATH', '../../tmp/secrets'), false);
  assert.equal(validateVariable('STAGING_PATH', '/tmp/../etc/shadow'), false);
  assert.equal(validateVariable('STAGING_HOST', 'host;rm -rf /'), false);
  assert.equal(validateVariable('STAGING_USER', '-root'), false);
  assert.equal(validateVariable('STAGING_BACKUP_GPG_RECIPIENT', 'f'.repeat(40)), false);
  assert.equal(validateVariable('STAGING_BACKUP_DATABASE_IDENTITY_HASH', 'sha256:' + 'Z'.repeat(64)), false);
  assert.equal(validateVariable('STAGING_EXPECTED_SOURCE_REPOSITORY', 'https://github.com/another/repo'), false);
  assert.equal(validateVariable('UNREVIEWED_SECRET', 'anything'), false);
});

test('Kali confirmation accepts lowercase si, uppercase SI, accented sí and normal spaces', () => {
  for (const accepted of ['si', 'SI', 'Sí', 'SÍ', ' sI ', 'sI\u0301', '   sí  ']) {
    assert.equal(confirmedInSpanish(accepted, 'si'), true, accepted);
  }
  for (const rejected of ['', 'no', 'yes', 'siempre', 'sí, claro', 'si\nno', null, undefined]) {
    assert.equal(confirmedInSpanish(rejected, 'si'), false, String(rejected));
  }
  assert.equal(confirmedInSpanish('verificada', 'VERIFICADA'), true);
  assert.equal(confirmedInSpanish('VERIFICADA', 'VERIFICADA'), true);
  assert.equal(confirmedInSpanish('no verificada', 'VERIFICADA'), false);
});

test('parses only read-only check/verify or explicitly interactive apply', () => {
  assert.equal(parseArgs(['--help']), 'help');
  assert.equal(parseArgs(['--check']), 'check');
  assert.equal(parseArgs(['--apply']), 'apply');
  assert.equal(parseArgs(['--verify']), 'verify');
  for (const bad of [[], ['--repo', 'other/repo'], ['--environment', 'production'], ['--apply', '--force']]) {
    assert.throws(() => parseArgs(bad));
  }
});

test('SSH inputs reject invalid key material and missing verified known-hosts data', () => {
  assert.equal(validatePrivateKeyContent(Buffer.from('ssh-ed25519 AAAA')), false);
  assert.equal(validatePrivateKeyContent(Buffer.alloc(0)), false);
  assert.equal(validateKnownHostsContent(Buffer.from('example.invalid ssh-ed25519 AAAAB3NzaC1yc2EAAAADAQABAAABAQDQ==\n')), true);
  assert.equal(validateKnownHostsContent(Buffer.from('#unverified\n')), false);
  assert.equal(validateKnownHostsContent(Buffer.alloc(0)), false);
  const fakeKey = Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\n' + 'A'.repeat(100) + '\n-----END OPENSSH PRIVATE KEY-----\n');
  assert.equal(validatePrivateKeyContent(fakeKey), true);
  fakeKey.fill(0);
});

test('refuses SSH key files inside the repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-staging-gate-'));
  try {
    const path = join(dir, 'key.txt');
    writeFileSync(path, 'not-a-key');
    assert.equal(isOutsideRepo(path), true);
    assert.equal(isOutsideRepo(sourceFile), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Kali Linux Bash launcher validates syntax and delegates without exposing secrets', () => {
  const wrapper = join(dirname(sourceFile), 'configurar-github-kali.sh');
  const syntax = spawnSync('bash', ['-n', wrapper], { encoding: 'utf8', timeout: 5000 });
  assert.equal(syntax.status, 0, syntax.stderr);
  const help = spawnSync('bash', [wrapper, '--help'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Kali Linux \(Bash\)/);
  assert.match(help.stdout, /configurar-github-kali\.sh --apply/);
  const invalid = spawnSync('bash', [wrapper, '--force'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(invalid.status, 2);
  const source = readFileSync(wrapper, 'utf8');
  assert.match(source, /set -Eeuo pipefail/);
  assert.match(source, /umask 077/);
  assert.match(source, /exec node/);
  assert.doesNotMatch(source, /gh secret set|gh variable set|--body|--env-file|eval /);
});

test('help is safe to run without GitHub and no secret is passed in process arguments', () => {
  const run = spawnSync(process.execPath, [sourceFile, '--help'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /--check/);
  const source = readFileSync(sourceFile, 'utf8');
  assert.match(source, /stdin, NEVER by argv/);
  assert.match(source, /contents.fill\(0\)|bytes.fill\(0\)/);
  assert.doesNotMatch(source, /--body|--env-file|--no-store/);
});
