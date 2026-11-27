import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const repo = path.resolve(import.meta.dirname, '../../..');
function load(relative, overrides = {}) {
  const file = path.join(repo, relative);
  const module = { exports: {} };
  const localRequire = createRequire(file);
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true, emitDecoratorMetadata: true, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(
    name => overrides[name] ?? localRequire(name), module, module.exports,
  );
  return module.exports;
}
const money = load('apps/web/src/lib/money-format.ts');
const pos = load('apps/web/src/features/pos/pos.helpers.ts', { '../../lib/money-format': money });
const format = load('apps/web/src/lib/format.ts');
const helpers = load('apps/web/src/app/(app)/expenses/expense.helpers.ts', {
  '@/features/pos/pos.helpers': pos, '@/lib/format': format,
});
const apiRequire = createRequire(path.join(repo, 'apps/api/package.json'));
apiRequire('reflect-metadata');
const decimal = load('apps/api/src/common/utils/decimal.util.ts');
const amountBoundary = load('apps/api/src/modules/expenses/expense-amount.ts', {
  '../../common/utils/decimal.util': decimal,
});
const dto = load('apps/api/src/modules/expenses/dto/create-expense.dto.ts', {
  '../expense-amount': amountBoundary,
});
const { ExpensesService } = load('apps/api/src/modules/expenses/expenses.service.ts', {
  '../../prisma/prisma.service': { PrismaService: class {} },
  '../audit/audit.service': { AuditService: class {} },
  '../../common/utils/decimal.util': decimal,
  '../../common/utils/cash-session-lock.util': load('apps/api/src/common/utils/cash-session-lock.util.ts'),
  './expense-amount': amountBoundary,
  './expense-categories': load('apps/api/src/modules/expenses/expense-categories.ts'),
});

test('COP capture preserves eighty thousand through numeric JSON and existing money formatter', () => {
  for (const input of ['80000', '80.000', 'COP 80.000', '$ 80.000', '80.000,00', ' 80000 ']) {
    const amount = helpers.parseExpenseAmount(input);
    assert.equal(amount, 80000, input);
    assert.equal(JSON.parse(JSON.stringify({ amount })).amount, 80000);
    assert.equal(money.formatMoney(amount), 'COP\u00a080.000');
  }
  assert.equal(helpers.parseExpenseAmount('80.000,25'), 80000.25);
  assert.equal(helpers.parseExpenseAmount('800.000'), 800000);
});

test('capture -> JSON -> real DTO -> service -> Decimal write/read -> display preserves COP 80.000 (in-memory persistence)', async () => {
  const { plainToInstance } = apiRequire('class-transformer');
  const { validate } = apiRequire('class-validator');
  for (const input of ['80000', '80.000', 'COP 80.000', '80.000,25']) {
    const payload = JSON.parse(JSON.stringify({ concept: 'Carne', amount: helpers.parseExpenseAmount(input) }));
    const command = plainToInstance(dto.CreateExpenseDto, payload, { enableImplicitConversion: true });
    assert.equal((await validate(command)).length, 0);
    const stored = [];
    const movements = [];
    const tx = {
      $queryRaw: async () => [{ id: 'session', status: 'OPEN' }],
      expense: { create: async ({ data }) => { const row = { id: 'expense', ...data }; stored.push(row); return row; } },
      cashMovement: { create: async ({ data }) => { movements.push(data); return data; } },
    };
    const service = new ExpensesService({
      cashSession: { findFirst: async () => ({ id: 'session' }) },
      $transaction: async callback => callback(tx),
      expense: { findMany: async () => JSON.parse(JSON.stringify(stored)) },
    }, { log: async () => {} });
    await service.create(command, 'operator');
    const [readBack] = await service.findAll();
    assert.equal(Number(readBack.amount), payload.amount);
    assert.equal(movements[0].amount.toNumber(), payload.amount);
    assert.equal(money.formatMoney(readBack.amount), input.endsWith(',25') ? 'COP\u00a080.000,25' : 'COP\u00a080.000');
    assert.equal(stored.length, 1);
  }
});

test('malformed, ambiguous and out-of-range capture fails closed instead of stripping digits', () => {
  for (const input of ['', '80.00', '80000.00', '80,000', '80..000', '-80000', '8e4', 'abc80000', '1,001', '0', '10000000000', '80 000']) {
    assert.equal(helpers.parseExpenseAmount(input), null, input);
  }
});

test('new category options exclude retired entries without filtering historical values', () => {
  for (const name of ['Nómina', 'Refrigerios', 'Activo fijo', 'Préstamos', 'PriceSmart', 'Carne', 'Salsamentaria Cali', 'Salsamentaria Jamundí', 'Arriendo local 1', 'Arriendo local 2']) {
    assert.ok(helpers.expenseCategories.includes(name), name);
  }
  for (const name of ['Mantenimiento', 'Bolsas', 'Servilletas', 'Gas']) {
    assert.ok(!helpers.expenseCategories.includes(name));
    assert.equal(helpers.isRetiredExpenseCategory(`  ${name.toUpperCase()}  `), true);
  }
  assert.equal(helpers.isRetiredExpenseCategory('Servicios'), false);
  assert.equal(helpers.isRetiredExpenseCategory('Categoría propia'), false);
  assert.equal(helpers.filterExpenses([{ ...entry('old', '2026-11-01T12:00:00Z'), classification: 'Gas' }], filters).length, 1);
});

const filters = { search: '', period: 'all', category: '', creator: '', from: '', to: '' };
const entry = (id, spentAt, amount = '80000.25') => ({
  id, spentAt, amount, concept: 'Compra', classification: 'Carne', description: null,
  paymentMethod: { id: 'cash', name: 'Efectivo' }, createdBy: { id: 'user', fullName: 'Operador' },
});

test('periods use Bogota business dates, not UTC or device timezone', () => {
  const rows = [entry('prior', '2026-11-16T04:59:59Z'), entry('today', '2026-11-16T05:00:00Z')];
  const now = new Date('2026-11-16T12:00:00Z');
  assert.deepEqual(helpers.filterExpenses(rows, { ...filters, period: 'today' }, now).map(r => r.id), ['today']);
  assert.deepEqual(helpers.filterExpenses(rows, { ...filters, period: 'week' }, now).map(r => r.id), ['today']);
  assert.equal(helpers.filterExpenses(rows, { ...filters, period: 'month' }, now).length, 2);
  assert.equal(helpers.filterExpenses(rows, { ...filters, period: 'custom', from: '2026-11-15', to: '2026-11-15' }, now)[0].id, 'prior');
});

test('search, category and creator filters compose; aggregates preserve stored cents', () => {
  const rows = [entry('a', '2026-11-16T12:00:00Z', '80000.25'), { ...entry('b', '2026-11-16T12:00:00Z', '0.10'), createdBy: null }];
  assert.equal(helpers.filterExpenses(rows, { ...filters, category: 'Carne', creator: 'user', search: 'Operador' }).length, 1);
  assert.equal(helpers.filterExpenses(rows, { ...filters, search: 'no match' }).length, 0);
  assert.equal(helpers.summarizeExpenses(rows).total, 80000.35);
  assert.equal(helpers.summarizeExpenses(rows).categories[0].total, 80000.35);
});

const utils = load('apps/web/src/lib/utils.ts');
const ui = {};
for (const component of ['badge', 'button', 'card', 'empty-state', 'field', 'input', 'section-title', 'select', 'skeleton', 'textarea', 'metric-card', 'stat-strip']) {
  ui[`@/components/ui/${component}`] = load(`apps/web/src/components/ui/${component}.tsx`, {
    '@/lib/utils': utils, './card': ui['@/components/ui/card'],
  });
}

function renderWorkspace(rows, failed = false, paymentQuery = {}) {
  const webRequire = createRequire(path.join(repo, 'apps/web/package.json'));
  const React = webRequire('react');
  const { renderToStaticMarkup } = webRequire('react-dom/server');
  const { default: Page } = load('apps/web/src/app/(app)/expenses/page.tsx', {
    ...ui,
    '@tanstack/react-query': {
      useQueryClient: () => ({}),
      useMutation: () => ({ isPending: false }),
      useQuery: ({ queryKey }) => ({
        data: failed ? undefined : queryKey[0] === 'expenses' ? rows : queryKey[0] === 'payment-methods' ? [] : {},
        isLoading: false, isPending: false, isError: failed,
        isFetching: false,
        ...(queryKey[0] === 'payment-methods' ? paymentQuery : {}),
      }),
    },
    '@/lib/api': {}, '@/lib/format': format, '@/lib/money-format': money,
    './expense.helpers': helpers,
  });
  return renderToStaticMarkup(React.createElement(Page));
}

test('actual page renders stored cents, real creator, legacy category and text-based COP capture', () => {
  const html = renderWorkspace([{ ...entry('old', '2026-11-16T12:00:00Z'), classification: 'Gas' }]);
  assert.match(html, /COP\u00a080\.000,25/);
  assert.match(html, /Operador/);
  assert.match(html, /<option value="Gas">Gas<\/option>/);
  assert.match(html, /data-testid="expense-amount"[^>]*type="text"/);
  assert.match(html, /Importe que se registrará/);
  assert.match(html, /No disponible/);
});

test('actual page distinguishes load errors from a real empty history', () => {
  const html = renderWorkspace([], true);
  assert.match(html, /No se pudo cargar el historial/);
  assert.match(html, /No disponible/);
  assert.doesNotMatch(html, /Sin gastos en esta selección/);
  assert.doesNotMatch(html, /COP\u00a00/);
});

test('payment query contract blocks missing/failed/loading/invalid selections and recovers only with a valid method', () => {
  const ready = { data: [{ id: 'cash' }], isPending: false, isError: false };
  for (const query of [
    { ...ready, isPending: true }, { ...ready, isError: true },
    { ...ready, data: [] }, { ...ready, data: undefined },
  ]) {
    const state = helpers.getExpensePaymentState(query, 'cash');
    assert.equal(state.canSelect, false);
    assert.equal(state.canSubmit, false);
  }
  assert.equal(helpers.getExpensePaymentState(ready, '').canSubmit, false);
  assert.equal(helpers.getExpensePaymentState(ready, 'removed').canSubmit, false);
  assert.equal(helpers.getExpensePaymentState(ready, 'cash').canSubmit, true);
  assert.equal(helpers.getExpensePaymentState({ ...ready, isError: true }, '').canRetry, true);
  assert.equal(helpers.getExpensePaymentState({ ...ready, data: [] }, '').canRetry, true);
});

test('payment loading and error states are accessible, disable submission and expose retry', () => {
  const loading = renderWorkspace([], false, { isPending: true, isFetching: true, data: undefined });
  assert.match(loading, /Cargando métodos de pago/);
  assert.match(loading, /<select(?=[^>]*data-testid="expense-payment-method-select")[^>]* disabled=""/);
  assert.match(loading, /role="status"[^>]*>Cargando métodos de pago/);
  assert.match(loading, /data-testid="expense-submit"[^>]*disabled/);
  const error = renderWorkspace([], false, { isError: true, data: undefined });
  assert.match(error, /role="alert"[^>]*>No se pudieron cargar los métodos de pago/);
  assert.match(error, /Reintentar métodos de pago/);
  assert.match(error, /data-testid="expense-submit"[^>]*disabled/);
  const empty = renderWorkspace([], false, { data: [] });
  assert.match(empty, /No hay métodos de pago disponibles/);
  assert.match(empty, /Reintentar métodos de pago/);
});
