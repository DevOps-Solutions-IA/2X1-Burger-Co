import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const file = new URL('../src/features/settings/whatsapp-control-contracts.ts', import.meta.url);
const loaded = { exports: {} };
vm.runInThisContext(`(function(require,module,exports){${ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText}\n})`)(createRequire(file), loaded, loaded.exports);
const { whatsappUsageKeys: keys, whatsappControlSchema: schema } = loaded.exports;
const state = () => ({ schemaVersion: 1, revision: 0, requested: Object.fromEntries(keys.map(key => [key, false])),
  effective: Object.fromEntries(keys.map(key => [key, { enabled: false, state: 'DISABLED', blockers: [] }])),
});

test('all six uses are separate and no saved request constitutes runtime activation', () => {
  for (const key of keys) {
    const value = state(); value.requested[key] = true;
    value.effective[key] = { enabled: false, state: 'BLOCKED', blockers: ['OWNER_AUTHORIZATION_EVIDENCE_REQUIRED'] };
    assert.equal(schema.safeParse(value).success, true);
    assert.equal(schema.safeParse({ ...value, effective: { ...value.effective, [key]: { ...value.effective[key], enabled: true } } }).success, false);
  }
});

test('rejects missing, unexpected, malformed and forged status fields', () => {
  const value = state();
  for (const patch of [{ revision: -1 }, { revision: 0.5 }, { schemaVersion: 2 }, { ownerApproved: true }, { token: 'fake' },
    { requested: { ...value.requested, invoice: 'true' } }, { effective: {} }]) {
    assert.equal(schema.safeParse({ ...value, ...patch }).success, false);
  }
  for (const key of keys) { const missing = state(); delete missing.requested[key]; assert.equal(schema.safeParse(missing).success, false); }
});

test('settings uses the dedicated revisioned endpoint, never toggles env or sends from the browser', () => {
  const source = readFileSync(new URL('../src/features/settings/WhatsAppSettingsPanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /\/settings\/whatsapp\/requested/);
  assert.match(source, /expectedRevision: value.revision/);
  assert.match(source, /whatsappControlSchema/);
  assert.match(source, /user\.roles\]\.sort/);
  assert.match(source, /key=\{scope\}/);
  assert.doesNotMatch(source, /test-send|sendTextMessage|ALLOW_REAL_SEND|effective: true/);
  assert.match(source, /status === 409/);
  assert.match(source, /Preferencias guardadas\. No se activaron envíos/);
  const settings = readFileSync(new URL('../src/app/(app)/settings/page.tsx', import.meta.url), 'utf8');
  assert.match(settings, /<WhatsAppSettingsPanel/);
  assert.doesNotMatch(settings, /Integración de grupo retirada|data-testid="settings-whatsapp-group-retired"/);
});
