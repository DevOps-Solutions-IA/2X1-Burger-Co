import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const root = path.resolve(import.meta.dirname, '../src');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const module = { exports: {} };
  const localRequire = createRequire(file);
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(
    name => {
      if (!name.startsWith('.') && !name.startsWith('@/')) return localRequire(name);
      const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : path.resolve(path.dirname(file), name);
      return load(['.ts', '.tsx'].map(ext => base + ext).find(candidate => existsSync(candidate)) ?? base);
    }, module, module.exports,
  );
  cache.set(file, module.exports);
  return module.exports;
}

const method = (code, name = code) => ({ id: `persisted-${code}`, code, name });
const presentation = () => load(path.join(root, 'features/pos/payment-method-presentation.ts'));

test('orders canonical codes and labels without mutating persisted methods', () => {
  const methods = Object.freeze([
    method('transfer', 'Transferencia'), method('bold', 'Terminal Bold'),
    method('nequi', 'NEQUI'), method('cash', 'Caja efectivo'),
  ].map(Object.freeze));
  const result = presentation().presentPaymentMethods(methods);
  assert.deepEqual(result.map(item => [item.id, item.code, item.name, item.label]), [
    ['persisted-cash', 'cash', 'Caja efectivo', 'Efectivo'],
    ['persisted-nequi', 'nequi', 'NEQUI', 'Nequi'],
    ['persisted-bold', 'bold', 'Terminal Bold', 'Bold'],
    ['persisted-transfer', 'transfer', 'Transferencia', 'Transferencia (otros bancos)'],
  ]);
  assert.deepEqual(methods.map(item => item.code), ['transfer', 'bold', 'nequi', 'cash']);
});

test('preserves additional methods in their input order after canonical methods', () => {
  const extras = [method('card', 'Tarjeta'), method('daviplata', 'Daviplata'), method('tarjeta', 'Otra tarjeta')];
  const result = presentation().presentPaymentMethods([extras[0], method('transfer'), extras[1], method('cash'), extras[2]]);
  assert.deepEqual(result.slice(2), extras.map(item => ({ ...item, label: item.name })));
  assert.equal(result.some(item => item.code === 'bold'), false);
});

test('never infers a canonical method from a name or an unverified alias', () => {
  const methods = [method('card', 'Bold'), method('NEQUI_MANUAL', 'Nequi manual'), method('bank_transfer', 'Banco')];
  assert.deepEqual(presentation().presentPaymentMethods(methods), methods.map(item => ({ ...item, label: item.name })));
});

test('does not invent missing methods and accepts an empty catalog', () => {
  assert.deepEqual(presentation().presentPaymentMethods([]), []);
  assert.deepEqual(presentation().presentPaymentMethods([method('transfer')]).map(item => item.code), ['transfer']);
});

function panelProps() {
  const methods = [method('transfer', 'Transferencia'), method('bold'), method('nequi'), method('cash'), method('card', 'Tarjeta')];
  return {
    activeOrderId: 'order-1',
    payments: [{ paymentMethodId: 'persisted-cash', amount: '10000', receivedAmount: '12000' }],
    sortedPaymentMethods: methods,
    paymentMethodMap: new Map(methods.map(item => [item.id, item])),
    checkoutIssues: [],
    onPaymentMethodChange() {}, onPaymentAmountChange() {}, onReceivedAmountChange() {}, onRemovePayment() {},
  };
}

test('panel renders canonical option order with persisted IDs and unchanged cash amounts', () => {
  const { PosPaymentPanel } = load(path.join(root, 'features/pos/PosPaymentPanel.tsx'));
  const props = panelProps();
  const before = JSON.stringify(props.payments);
  const html = renderToStaticMarkup(PosPaymentPanel(props));
  const options = [...html.matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)];
  assert.deepEqual(options.map(match => [match[1], match[2]]), [
    ['', 'Selecciona método'], ['persisted-cash', 'Efectivo'], ['persisted-nequi', 'Nequi'],
    ['persisted-bold', 'Bold'], ['persisted-transfer', 'Transferencia (otros bancos)'], ['persisted-card', 'Tarjeta'],
  ]);
  assert.match(html, /value="persisted-cash" selected=""/);
  assert.match(html, /value="10000"/);
  assert.match(html, /value="12000"/);
  assert.match(html, /2\.000/);
  assert.equal(JSON.stringify(props.payments), before);
});

test('panel preserves selection callback ID and stays hidden without an active order', () => {
  const { PosPaymentPanel } = load(path.join(root, 'features/pos/PosPaymentPanel.tsx'));
  const props = panelProps();
  const calls = [];
  props.onPaymentMethodChange = (...args) => calls.push(args);
  function findSelect(node) {
    if (!node || typeof node !== 'object') return undefined;
    if (node.props?.onChange && node.props?.value === 'persisted-cash') return node;
    return [node.props?.children].flat(Infinity).map(findSelect).find(Boolean);
  }
  findSelect(PosPaymentPanel(props)).props.onChange({ target: { value: 'persisted-bold' } });
  assert.deepEqual(calls, [[0, 'persisted-bold']]);
  assert.equal(PosPaymentPanel({ ...props, activeOrderId: null }), null);
});
