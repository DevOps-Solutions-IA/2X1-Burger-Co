import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { expect } from '@playwright/test';
import ts from 'typescript';

const suites = ['pos-receipt-recovery-printer', 'pos-global-adjustment', 'kitchen-tv-served'];
const head = 'a'.repeat(40);
const runId = 'identity-unit-test';
const project = `inventory-e2e-${runId}`;
const ports = { api: 61001, web: 61002, db: 61003 };

// Execute the actual pre-mutation guard, replacing only its external I/O.
// No browser, server, database, Docker or operational credentials are used.
async function runGuard(suite: string, dirty: boolean, overrides: {
  snapshot?: Record<string, unknown>; manifest?: Record<string, unknown>; branch?: string;
} = {}) {
  // Suite names are fixed in this file, not supplied by a caller or runtime input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const source = readFileSync(path.join(__dirname, '../ephemeral', `${suite}.spec.ts`), 'utf8');
  const parsed = ts.createSourceFile('guard.ts', source, ts.ScriptTarget.ES2022, true);
  const declaration = parsed.statements.find(statement => ts.isFunctionDeclaration(statement)
    && statement.name?.text === 'assertIsolatedRuntime');
  assert.ok(declaration);
  const code = ts.transpileModule(declaration.getText(parsed), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const sourceRoot = '/unit/integration';
  const snapshot = { runId, project, head, sourceRoot, branch: 'integration/owner-complete-20261108', dirtyBuild: dirty, ports,
    operationalResourcesMounted: false, realSessionsMounted: false, externalProvidersEnabled: false,
    ...overrides.snapshot };
  const manifest = { dirtyBuild: dirty, commitSha: head, buildId: 'unit-build', environment: 'test', ...overrides.manifest };
  const env: Record<string, string> = {
    EPHEMERAL_TEST_MODE: 'true', EPHEMERAL_TEST_RUN_ID: runId, COMPOSE_PROJECT_NAME: project,
    EPHEMERAL_EVIDENCE_DIR: '/unit-evidence', EPHEMERAL_API_BASE_URL: `http://127.0.0.1:${ports.api}`,
    EPHEMERAL_WEB_BASE_URL: `http://127.0.0.1:${ports.web}`,
  };
  const context = {
    expect, path, URL, Set, process: { env, execPath: process.execPath, cwd: () => sourceRoot },
    realpath: async () => sourceRoot,
    forbiddenPorts: new Set(['3301', '4300', '55451', '5432', '55432', '55433']),
    requiredEnv: (name: string) => { assert.ok(env[name]); return env[name]; },
    readJson: async (file: string) => file.endsWith('snapshot.json') ? snapshot : manifest,
    execFileSync: (command: string, args: string[]) => {
      if (command === process.execPath) return JSON.stringify({ status: 'PASS', host: '127.0.0.1', port: String(ports.db) });
      assert.equal(command, 'git');
      if (args[0] === 'branch') return overrides.branch ?? 'integration/owner-complete-20261108';
      if (args[0] === 'rev-parse') return args[1] === '--show-toplevel' ? sourceRoot : head;
      if (args[0] === 'status') return dirty ? ' M synthetic-file' : '';
      throw new Error('Unexpected guard command');
    },
  };
  const guard = runInNewContext(`${code}\nassertIsolatedRuntime`, context) as (
    request: unknown, baseURL: string
  ) => Promise<void>;
  await guard({ get: async () => ({ status: () => 200, json: async () => ({
    commitSha: head, buildId: 'unit-build', environment: 'test',
  }) }) }, env.EPHEMERAL_WEB_BASE_URL!);
}

for (const suite of suites) {
  for (const dirty of [false, true]) {
    test(`${suite}: accepts faithful ${dirty ? 'dirty' : 'clean'} integration identity`, () => runGuard(suite, dirty));
    test(`${suite}: rejects artifact dirty mismatch (${dirty})`, async () => {
      await assert.rejects(runGuard(suite, dirty, { manifest: { dirtyBuild: !dirty } }));
    });
    test(`${suite}: rejects stale source dirty snapshot (${dirty})`, async () => {
      await assert.rejects(runGuard(suite, dirty, { snapshot: { dirtyBuild: !dirty } }));
    });
  }
  test(`${suite}: rejects stale HEAD, changed branch and missing source dirty identity`, async () => {
    await assert.rejects(runGuard(suite, true, { snapshot: { head: 'b'.repeat(40) } }));
    await assert.rejects(runGuard(suite, true, { branch: 'another-branch' }));
    await assert.rejects(runGuard(suite, true, { snapshot: { dirtyBuild: undefined } }));
  });
  test(`${suite}: accepts truthful detached HEAD without inventing a branch`, () =>
    runGuard(suite, false, { branch: '', snapshot: { branch: '' } }));
  test(`${suite}: rejects another checkout and missing branch identity`, async () => {
    await assert.rejects(runGuard(suite, true, { snapshot: { sourceRoot: '/another-checkout' } }));
    await assert.rejects(runGuard(suite, true, { snapshot: { branch: undefined } }));
  });
}

test('runner source identity reader reports actual Git truth without Docker or overrides', () => {
  const root = path.resolve(__dirname, '../../..');
  const runner = readFileSync(path.join(root, 'infra/testing/run-ephemeral-e2e.sh'), 'utf8');
  const reader = runner.match(/read_source_identity\(\) \{\n([\s\S]*?)\nNODE\n\}/)?.[0];
  assert.ok(reader);
  const actual = JSON.parse(execFileSync('bash', ['-euc', `${reader}\nread_source_identity`], {
    cwd: root, encoding: 'utf8', env: { ...process.env, EPHEMERAL_EXPECT_DIRTY_BUILD: 'false' },
  }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  assert.deepEqual(actual, {
    head: git('rev-parse', 'HEAD'), sourceRoot: git('rev-parse', '--show-toplevel'),
    branch: git('branch', '--show-current'), dirtyBuild: Boolean(git('status', '--porcelain')),
  });
});
