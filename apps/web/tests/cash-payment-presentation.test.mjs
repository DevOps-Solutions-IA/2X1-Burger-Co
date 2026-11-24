import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../src');
const file = path.join(root, 'app/(app)/cash/page.tsx');
const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const helperFile = path.join(root, 'features/pos/payment-method-presentation.ts');
const helperModule = { exports: {} };
const compile = text => ts.transpileModule(text, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
new Function('exports', compile(readFileSync(helperFile, 'utf8')))(helperModule.exports);
const { presentPaymentMethods } = helperModule.exports;

function declaration(name) {
  let found;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) found = `const ${node.getText(source)};`;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node.getText(source);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(found, `missing real page declaration ${name}`);
  return found;
}

function summary(data) {
  const names = ['enterpriseMethodLabels', 'salesByMethod', 'expensesByMethod', 'purchasesByMethod',
    'digitalExpenses', 'digitalPurchases', 'paymentBreakdown'];
  return new Function('cashDailySummary', 'presentPaymentMethods', compile(
    `${names.map(declaration).join('\n')}\nreturn { digitalExpenses, digitalPurchases, paymentBreakdown };`,
  ))({ data }, presentPaymentMethods);
}

test('cash digital expenses and purchases include Bold exactly once and retain legacy buckets', () => {
  const data = {
    expensesByMethod: { cash: 999, nequi: 1, bold: 100, transfer: 2, daviplata: 4, card: 8, other: 16 },
    purchasesByMethod: { cash: 999, nequi: '10', bold: '1000', transfer: '20', daviplata: '40', card: '80', other: '160' },
  };
  const before = structuredClone(data);
  const result = summary(data);
  assert.equal(result.digitalExpenses, 131);
  assert.equal(result.digitalPurchases, 1310);
  assert.deepEqual(data, before);
});

test('cash breakdown follows the POS helper order and labels without losing legacy totals', () => {
  const data = {
    salesByMethod: { card: 10, transfer: 20, daviplata: 30, bold: 40, nequi: 50, cash: 60, other: 70 },
    methodLabels: { card: 'Tarjeta', daviplata: 'Daviplata', other: 'Otros', transfer: 'Transferencia' },
  };
  const result = summary(data).paymentBreakdown;
  assert.deepEqual(result, [
    { paymentMethod: 'Efectivo', total: 60 }, { paymentMethod: 'Nequi', total: 50 },
    { paymentMethod: 'Bold', total: 40 }, { paymentMethod: 'Transferencia (otros bancos)', total: 20 },
    { paymentMethod: 'Tarjeta', total: 10 }, { paymentMethod: 'Daviplata', total: 30 }, { paymentMethod: 'Otros', total: 70 },
  ]);
  assert.equal(result.reduce((sum, item) => sum + item.total, 0), 280);
  const helperImport = source.statements.find(node => ts.isImportDeclaration(node)
    && node.importClause?.namedBindings?.getText(source).includes('presentPaymentMethods'));
  assert.ok(helperImport, 'cash must reuse the existing helper, not duplicate ordering rules');
  const importPath = helperImport.moduleSpecifier.text;
  const resolved = importPath.startsWith('@/') ? path.join(root, importPath.slice(2)) : path.resolve(path.dirname(file), importPath);
  assert.equal(resolved + '.ts', helperFile);
});

test('cash missing buckets remain zero and generic card never becomes Bold', () => {
  assert.deepEqual(summary(undefined), { digitalExpenses: 0, digitalPurchases: 0, paymentBreakdown: [] });
  assert.deepEqual(summary({ salesByMethod: { card: 25 }, methodLabels: { card: 'Tarjeta' } }).paymentBreakdown,
    [{ paymentMethod: 'Tarjeta', total: 25 }]);
});

test('cash uppercase fallback recognizes Bold and preserves card and Daviplata labels', () => {
  const translate = new Function(compile(`${declaration('translatePaymentMethod')}\nreturn translatePaymentMethod;`))();
  assert.equal(translate('BOLD'), 'Bold');
  assert.equal(translate('CARD'), 'Tarjeta');
  assert.equal(translate('DAVIPLATA'), 'Daviplata');
  assert.equal(translate('custom-method'), 'custom-method');
});
