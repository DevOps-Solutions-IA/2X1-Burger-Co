import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const protectedPath = 'apps/api/src/delivery/providers/google-budget-architecture.spec.ts';
const approved = 'ae4f56261b82d10ac4e64cb1e3cbae626dac156f5dd938d7c030d76834f6ab08';

test('one-file lint false-positive exception is constrained by approved immutable source SHA', async () => {
  const source = readFileSync(path.join(root, protectedPath));
  assert.equal(createHash('sha256').update(source).digest('hex'), approved);
  const printConfig = (file) => JSON.parse(execFileSync('pnpm', ['exec', 'eslint', '--print-config', file], {
    cwd: root, encoding: 'utf8',
  }));
  const protectedConfig = printConfig(protectedPath);
  const otherConfig = printConfig('apps/api/src/modules/notifications/notifications.architecture.spec.ts');
  assert.equal(protectedConfig.rules['security/detect-non-literal-fs-filename'][0], 0);
  assert.equal(otherConfig.rules['security/detect-non-literal-fs-filename'][0], 1);
});

test('modified pinned source fails closed before ESLint can apply its scoped exception', () => {
  const program = [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import { pathToFileURL } from 'node:url';",
    "import path from 'node:path';",
    "const original = fs.readFileSync;",
    "fs.readFileSync = (...args) => String(args[0]).includes('google-budget-architecture.spec.ts') ? Buffer.from('TAMPERED TEST SOURCE') : original(...args);",
    "syncBuiltinESMExports();",
    "try { await import(pathToFileURL(path.resolve('eslint.config.mjs')).href); process.exitCode = 7; }",
    "catch (error) { if (error.message !== 'OWNER_PINNED_ARCHITECTURE_TEST_CHANGED_WITHOUT_REVIEW') throw error; console.log('PINNED_SOURCE_REJECTED'); }",
  ].join('\n');
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', program], { cwd: root, encoding: 'utf8' });
  assert.match(output, /PINNED_SOURCE_REJECTED/);
});
