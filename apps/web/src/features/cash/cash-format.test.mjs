import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
function load(relative, mocks = {}) {
  const file = path.join(root, relative), container = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(name => {
    if (mocks[name]) return mocks[name];
    if (name.startsWith('@/')) return load(name.slice(2) + '.ts', mocks);
    if (name.startsWith('.')) return load(path.relative(root, path.resolve(path.dirname(file), name)) + '.ts', mocks);
    return require(name);
  }, container, container.exports);
  return container.exports;
}
const cash = load('features/cash/cash-format.ts');

test('deleting a generated separator edits the adjacent digit without trapping the caret', () => {
  assert.equal(cash.editCashAmount('1234', 1, {
    previousValue: '1.234', inputType: 'deleteContentBackward', selectionStart: 2, selectionEnd: 2,
  }).value, '234');
  assert.equal(cash.editCashAmount('1234', 1, {
    previousValue: '1.234', inputType: 'deleteContentForward', selectionStart: 1, selectionEnd: 1,
  }).value, '134');
  assert.equal(cash.editCashAmount('1234', 1, {
    previousValue: '1.234', inputType: 'deleteContentBackward', selectionStart: 1, selectionEnd: 2,
  }).value, '1.234');
});

test('typing whole COP formats every keystroke without changing the amount or multiplying by ten', () => {
  for (const digits of ['20000', '200000', '1234567890']) {
    let value = '';
    for (let i = 0; i < digits.length; i++) {
      value = cash.editCashAmount(value + digits[i]).value;
      assert.equal(cash.parseCashAmount(value), Number(digits.slice(0, i + 1)));
    }
    assert.equal(value, new Intl.NumberFormat('es-CO').format(Number(digits)));
  }
});
test('empty, zero, leading zeros, deleting and selecting text preserve monetary semantics', () => {
  assert.equal(cash.editCashAmount('').value, '');
  assert.equal(cash.parseCashAmount(''), null);
  assert.equal(cash.parseCashAmount('0'), null);
  assert.equal(cash.editCashAmount('00020000').value, '20.000');
  assert.equal(cash.editCashAmount('20.00', 5).value, '2.000');
  assert.equal(cash.editCashAmount('20000', 2).caret, 2);
  assert.equal(cash.pasteCashAmount('20.000', '3', 0, 1).value, '30.000');
});
test('raw, grouped and copied COP pastes never become fractions or ten times the amount', () => {
  for (const value of ['20000', '20.000', 'COP\u00a020.000', '$ 20.000', 'COP $20.000']) {
    const result = cash.pasteCashAmount('', value, 0, 0);
    assert.equal(result.value, '20.000'); assert.equal(result.error, '');
    assert.equal(cash.requireCashAmount(result.value), 20000);
  }
  assert.equal(cash.pasteCashAmount('200', '0', 3, 3).value, '2.000');
  for (const value of ['20000,25', '20.000,25', 'COP\u00a020.000,25']) {
    const result = cash.pasteCashAmount('', value, 0, 0);
    assert.equal(result.value, '20.000,25'); assert.equal(result.error, '');
    assert.equal(cash.requireCashAmount(result.value), 20000.25);
  }
  assert.equal(cash.requireCashAmount(cash.pasteCashAmount('', '20,50', 0, 0).value), 20.5);
  assert.equal(cash.pasteCashAmount('20,00', '50', 3, 5).value, '20,50');
});
test('typing cents keeps comma and explicit trailing zero without losing caret or multiplying units', () => {
  let value = '';
  for (const char of '20000,25') value = cash.editCashAmount(value + char).value;
  assert.equal(value, '20.000,25'); assert.equal(cash.parseCashAmount(value), 20000.25);
  assert.equal(cash.editCashAmount('20,').value, '20,');
  assert.equal(cash.parseCashAmount('20,'), null);
  assert.equal(cash.editCashAmount('20,50', 4).caret, 4);
  assert.equal(cash.editCashAmount('20000,25', 6).caret, 7);
  assert.equal(cash.editCashAmount('00020,00').value, '20,00');
  assert.equal(cash.parseCashAmount('0,01'), 0.01);
  assert.equal(cash.parseCashAmount('0,00'), null);
  assert.equal(cash.editCashAmount('20.000,2').value, '20.000,2');
});
test('invalid or ambiguous pastes retain the prior value but block a stale-value submit', () => {
  for (const value of ['20.00', '20.000,001', '20,501', '20,,50', '-20000', '+20000', '2e4', 'Infinity', 'NaN', 'abc20000', '20/000']) {
    const pasted = cash.pasteCashAmount('5.000', value, 0, 5);
    assert.equal(pasted.value, '5.000', value); assert.ok(pasted.error, value);
    assert.equal(cash.parseCashAmount(value), null, value);
    assert.throws(() => cash.requireCashAmount(pasted.value, pasted.error), /importe/);
  }
});
test('a typed decimal point is not mistaken for an existing thousands separator', () => {
  const edit = cash.editCashAmount('1.234.', 6, { previousValue: '1.234', inputType: 'insertText' });
  assert.equal(edit.value, '1.234,');
  assert.equal(cash.parseCashAmount(edit.value), null);
  assert.equal(cash.parseCashAmount(cash.editCashAmount(edit.value + '50').value), 1234.5);
  assert.ok(cash.editCashAmount(edit.value + '501').error);
  assert.equal(cash.editCashAmount(',5').value, '0,5');
});
test('a keyboard insertion containing a decimal and cents preserves the amount', () => {
  const appended = cash.editCashAmount('1.234.50', 8, {
    previousValue: '1.234', inputType: 'insertText', insertedText: '.50',
  });
  assert.equal(appended.value, '1.234,50');
  assert.equal(appended.caret, 8);
  assert.equal(cash.requireCashAmount(appended.value), 1234.5);

  const replaced = cash.editCashAmount('1.2345', 6, {
    previousValue: '50.000', inputType: 'insertText', selectionStart: 0, selectionEnd: 6,
  });
  assert.ok(replaced.error);
  assert.throws(() => cash.requireCashAmount(replaced.value, replaced.error));

  const grouped = cash.editCashAmount('1.234', 5, {
    previousValue: '', inputType: 'insertText', insertedText: '1.234',
  });
  assert.equal(cash.requireCashAmount(grouped.value), 1234);
});

test('limits match full Decimal(12,2) and never clamp, round or truncate', () => {
  assert.equal(cash.requireCashAmount('9.999.999.999'), 9999999999);
  assert.equal(cash.requireCashAmount('9.999.999.999,99'), 9999999999.99);
  assert.equal(cash.editCashAmount('9999999999,99').value, '9.999.999.999,99');
  for (const value of ['10.000.000.000', '10.000.000.000,00', '20,001', '9007199254740993', '999999999999999999999999999']) {
    assert.equal(cash.parseCashAmount(value), null);
    assert.ok(cash.editCashAmount(value).error);
    assert.throws(() => cash.requireCashAmount(value));
  }
});

const React = require('react');
const elements = (node, predicate) => !node || typeof node !== 'object' ? [] : [
  ...(predicate(node) ? [node] : []), ...React.Children.toArray(node.props?.children).flatMap(n => elements(n, predicate)),
];
function workspace({ requestError } = {}) {
  let index = 0; const states = [], calls = [], mutations = [], errors = [];
  const mocks = {
    react: { useState: initial => { const i = index++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value; }]; },
    useRef: initial => ({ current: initial }), useEffect() {} },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async () => {}, setQueryData() {} }),
      useQuery: ({ queryKey }) => ({ data: queryKey[0] === 'cash-current' ? { id: 'cash-1', status: 'OPEN' }
        : ['sales', 'cash-history', 'tables'].includes(queryKey[0]) ? [] : {}, isLoading: false }),
      useMutation: options => { const m = { ...options, isPending: false, mutate: async () => {
        try { const result = await options.mutationFn(); await options.onSuccess?.(result); }
        catch (error) { options.onError?.(error); }
      } }; mutations.push(m); return m; },
    },
    'next/navigation': { useRouter: () => ({ push() {} }) },
    '@/features/auth/auth-provider': { useAuth: () => ({ user: { roles: ['cashier'], permissions: ['cash.read'] } }) },
    '@/lib/api': { apiFetch: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); if (requestError) throw new Error(requestError); return {}; } },
    sonner: { toast: { success() {}, warning() {}, error: message => errors.push(message) } },
  };
  const componentMocks = new Proxy(mocks, { get: (target, name) => target[name] ?? (name.startsWith('@/components/')
    ? new Proxy({}, { get: (_t, name) => name }) : undefined) });
  const Page = load('app/(app)/cash/page.tsx', componentMocks).default;
  const render = () => { index = 0; mutations.length = 0; return Page(); };
  const input = tree => elements(tree, n => n.props?.['data-testid'] === 'cash-manual-amount')[0];
  const movement = () => mutations.find(m => String(m.mutationFn).includes('/cash-register/movements/manual'));
  return { render, input, movement, calls, errors, mutations };
}
test('actual cash page sends exactly the displayed amount, including cents, to the canonical endpoint', async () => {
  const view = workspace(); let tree = view.render();
  assert.equal(view.input(tree).props.type, 'text'); assert.equal(view.input(tree).props.inputMode, 'decimal');
  for (const raw of ['20000', '200000', '20000,25', '20,50', '0,01', '9999999999,99']) {
    view.input(tree).props.onChange({ target: { value: raw, selectionStart: raw.length } }); tree = view.render();
    const amount = Number(raw.replace(',', '.'));
    const [whole, fraction] = raw.split(',');
    assert.equal(view.input(tree).props.value, Number(whole).toLocaleString('es-CO') + (fraction === undefined ? '' : ',' + fraction));
    await view.movement().mutationFn();
    assert.equal(view.calls.at(-1).url, '/cash-register/movements/manual');
    assert.equal(view.calls.at(-1).body.amount, amount);
  }
  view.input(tree).props.onChange({ target: { value: '1234', selectionStart: 4 } });
  tree = view.render();
  view.input(tree).props.onChange({
    target: { value: '1.234.50', selectionStart: 8 },
    nativeEvent: { inputType: 'insertText', data: '.50' },
  });
  tree = view.render();
  assert.equal(view.input(tree).props.value, '1.234,50');
  await view.movement().mutationFn();
  assert.equal(view.calls.at(-1).body.amount, 1234.5);
});
test('empty/invalid handlers cannot send requests, including after an invalid paste over a valid amount', async () => {
  const view = workspace(); let tree = view.render();
  await assert.rejects(async () => view.movement().mutationFn()); assert.equal(view.calls.length, 0);
  view.input(tree).props.onChange({ target: { value: '20000', selectionStart: 5 } }); tree = view.render();
  let prevented = false;
  view.input(tree).props.onPaste({ preventDefault() { prevented = true; }, clipboardData: { getData: () => '20,501' },
    currentTarget: { selectionStart: 0, selectionEnd: 6 } }); tree = view.render();
  assert.equal(prevented, true); assert.equal(view.input(tree).props.value, '20.000');
  await assert.rejects(async () => view.movement().mutationFn()); assert.equal(view.calls.length, 0);
});
test('submit gating and handler reject incomplete/overprecise cents but accept the same valid decimal', async () => {
  const view = workspace(); let tree = view.render();
  const submit = node => elements(node, n => n.type === 'Button' && n.props.children === 'Registrar movimiento')[0];
  for (const raw of ['', '0', '0,00', '20,', '20,001', '10000000000,00']) {
    view.input(tree).props.onChange({ target: { value: raw, selectionStart: raw.length } }); tree = view.render();
    assert.equal(submit(tree).props.disabled, true, raw);
    await assert.rejects(async () => view.movement().mutationFn());
  }
  assert.equal(view.calls.length, 0);
  view.input(tree).props.onChange({ target: { value: '20,50', selectionStart: 5 } }); tree = view.render();
  assert.equal(submit(tree).props.disabled, false);
  await view.movement().mutationFn(); assert.equal(view.calls[0].body.amount, 20.5);
});
test('server failure retains the formatted amount and existing error handling', async () => {
  const view = workspace({ requestError: 'La caja ya esta cerrada.' }); let tree = view.render();
  view.input(tree).props.onChange({ target: { value: '20000', selectionStart: 5 } }); tree = view.render();
  await view.movement().mutate(); tree = view.render();
  assert.equal(view.input(tree).props.value, '20.000'); assert.deepEqual(view.errors, ['La caja ya esta cerrada.']);
});
test('closing observations stay verbatim in notes on the canonical close payload', async () => {
  const view = workspace(); let tree = view.render();
  const field = elements(tree, n => n.props?.label === 'Observaciones de cierre')[0];
  const note = '  Conteo revisado: entrega de turno\nSin novedades.  ';
  field.props.children.props.onChange({ target: { value: note } }); tree = view.render();
  const close = view.mutations.find(m => String(m.mutationFn).includes("'/cash-register/close'"));
  await close.mutationFn();
  assert.equal(view.calls.at(-1).url, '/cash-register/close'); assert.equal(view.calls.at(-1).body.notes, note);
});
