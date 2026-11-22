import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const base = new URL('../src/', import.meta.url);
const source = (file) => readFileSync(new URL(file, base), 'utf8');
const module = { exports: {} };
const compiled = ts.transpileModule(source('features/sofia/navigation.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
vm.runInThisContext(`(function(module,exports){${compiled}\n})`)(module, module.exports);
const { SOFIA_CONTROL_TOWER_SECTIONS: main, SOFIA_CRM_SECTIONS: crm, findActiveSection } = module.exports;

test('Clientes belongs to Sofia primary navigation, not a second sidebar application', () => {
  assert.deepEqual(main.map((item) => item.href), ['/sofia', '/sofia/conversations', '/sofia/crm', '/sofia/whatsapp-qr', '/sofia/safety']);
  const shell = source('components/app-shell.tsx');
  assert.doesNotMatch(shell, /href: '\/sofia\/crm'/);
  assert.match(shell, /href: '\/sofia', label: 'Sofía'/);
  assert.match(source('components/sofia/CrmFrame.tsx'), /<ControlTowerFrame>/);
  assert.match(source('app/(app)/sofia/crm/customers/[customerId]/page.tsx'), /<CrmFrame>/);
});

test('secondary operational routes remain reachable without exposing technical metrics on the landing', () => {
  const landing = source('app/(app)/sofia/page.tsx');
  assert.match(landing, /href="\/sofia\/validation"/);
  assert.match(landing, /href="\/sofia\/performance"/);
  assert.doesNotMatch(landing, /useSofiaMetricsSummary|autoSafe\.topReasonCodes|productionReadinessStatus/);
  assert.match(landing, /Envío deshabilitado/);
  assert.match(landing, /operationalControlState/);
});

test('nested CRM pages keep both primary and most specific secondary section selected', () => {
  for (const item of crm) {
    for (const path of [item.href, `${item.href}/detail`]) {
      assert.equal(findActiveSection(main, path)?.key, 'crm', path);
      assert.equal(findActiveSection(crm, path)?.key, item.key, path);
    }
  }
  assert.equal(findActiveSection(main, '/sofia/crm-other'), undefined);
  assert.equal(findActiveSection(main, '/sofia'), main[0]);
  assert.equal(findActiveSection(main, '/unrelated'), undefined);
});

test('navigation wraps on narrow screens and retains keyboard focus and current-page semantics', () => {
  const tabs = source('components/sofia/SectionTabs.tsx');
  assert.match(tabs, /flex-wrap/);
  assert.doesNotMatch(tabs, /overflow-x-auto/);
  assert.match(tabs, /aria-current=/);
  assert.match(tabs, /focus-visible:ring/);
  assert.match(tabs, /min-h-11/);
});
