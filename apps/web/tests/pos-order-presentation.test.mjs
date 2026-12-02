import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const file = path.join(root, 'src/features/pos/pos-order-presentation.ts');
let cached;
function presentation() {
  if (cached) return cached;
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(module,exports){${source}\n})`, { filename: file })(module, module.exports);
  cached = module.exports;
  return cached;
}

function order(overrides = {}) {
  return { id: 'active', number: 'ORD-000042', type: 'DINE_IN',
    table: { id: 'table', label: 'Mesa Jardín 4' }, customerName: 'María José',
    waiterNameSnapshot: 'Andrés', assignedWaiter: { fullName: 'Lucía' },
    createdBy: { fullName: 'Ana' }, ...overrides };
}

test('normalizes search case, accents, composed Unicode and whitespace without changing names for display', () => {
  const { normalizePosOrderSearch } = presentation();
  assert.equal(normalizePosOrderSearch('  MARÍA\t JoSE\u0301\n '), 'maria jose');
  assert.equal(normalizePosOrderSearch('Mesa JARDÍN'), 'mesa jardin');
  assert.equal(normalizePosOrderSearch(null), '');
  assert.equal(normalizePosOrderSearch(undefined), '');
});

test('searches table labels, client names and canonical order number even if UI hides it', () => {
  const { matchesPosOrderSearch } = presentation();
  for (const query of ['mesa jardin 4', 'JARDÍN', 'maria jose', 'ORD-000042', '000042', 'jardin maria 42']) {
    assert.equal(matchesPosOrderSearch(order(), query), true, query);
  }
  for (const query of ['000043', 'Pedro', 'Mesa terraza', 'maria missing']) {
    assert.equal(matchesPosOrderSearch(order(), query), false, query);
  }
});

test('never searches absent customer fields, notes, phone, creator, agent or delivery reference', () => {
  const { matchesPosOrderSearch } = presentation();
  const projected = { id: 'paid', number: 'ORD-99', type: 'DELIVERY', table: null,
    assignedWaiter: null, notes: 'Cliente NombrePrivado', customerPhone: 'private-phone',
    deliveryReference: 'DireccionPrivada', createdBy: { fullName: 'CreadorPrivado' },
    whatsappDeliveryOrder: { customerNameSnapshot: 'SnapshotPrivado', createdByAgentNameSnapshot: 'AgentePrivado' } };
  for (const query of ['NombrePrivado', 'private-phone', 'DireccionPrivada', 'CreadorPrivado', 'SnapshotPrivado', 'AgentePrivado']) {
    assert.equal(matchesPosOrderSearch(projected, query), false, query);
  }
  assert.equal(matchesPosOrderSearch(projected, 'ord-99'), true);
  assert.equal(matchesPosOrderSearch(projected, '  '), true);
});

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

test('filters active/paid projections without sorting, editing, deduplicating or cloning records', () => {
  const { filterPosOrders } = presentation();
  const active = order();
  const paid = { id: 'paid', number: 'ORD-000043', type: 'COUNTER', table: null, assignedWaiter: null };
  const rows = freeze([paid, active, active]);
  const before = JSON.stringify(rows);
  const all = filterPosOrders(rows, '');
  assert.notEqual(all, rows);
  assert.deepEqual(all, rows);
  assert.equal(all[0], paid);
  assert.deepEqual(filterPosOrders(rows, 'maria'), [active, active]);
  assert.deepEqual(filterPosOrders(rows, '000043'), [paid]);
  assert.deepEqual(filterPosOrders(undefined, 'mesa'), []);
  assert.deepEqual(filterPosOrders(null, ''), []);
  assert.deepEqual(filterPosOrders(rows, 'missing'), []);
  assert.equal(JSON.stringify(rows), before);
});

test('dine-in operator uses named waiter snapshot before current assigned waiter', () => {
  const { getPosOrderOperatorPresentation } = presentation();
  assert.deepEqual(getPosOrderOperatorPresentation(order()), {
    label: 'Mesero', name: 'Andrés', source: 'waiter_snapshot', text: 'Mesero: Andrés',
  });
  assert.deepEqual(getPosOrderOperatorPresentation(order({ waiterNameSnapshot: ' \t' })), {
    label: 'Mesero', name: 'Lucía', source: 'assigned_waiter', text: 'Mesero: Lucía',
  });
});

test('creator fallback is Responsable, never falsely attributed as waiter or cashier', () => {
  const { getPosOrderOperatorPresentation } = presentation();
  for (const type of ['DINE_IN', 'COUNTER', 'TAKEAWAY', 'DELIVERY']) {
    const input = order({ type, waiterNameSnapshot: null, assignedWaiter: null, createdBy: { fullName: ' Ana ' } });
    assert.deepEqual(getPosOrderOperatorPresentation(input), {
      label: 'Responsable', name: 'Ana', source: 'created_by', text: 'Responsable: Ana',
    });
  }
});

test('missing evidence shows explicit unknowns, never customer, access name, user ID or Sofia as operator', () => {
  const { getPosOrderOperatorPresentation } = presentation();
  const input = order({ waiterNameSnapshot: '', waiterAccessNameSnapshot: 'pin-label',
    assignedWaiterId: 'waiter-id', assignedWaiter: { fullName: ' ', accessName: 'PIN-only' },
    createdById: 'creator-id', createdBy: { fullName: ' ', accessName: 'admin' },
    whatsappDeliveryOrder: { createdByAgentNameSnapshot: 'Sofía' } });
  assert.deepEqual(getPosOrderOperatorPresentation(input), {
    label: 'Mesero', name: null, source: 'unavailable', text: 'Mesero: Sin asignar',
  });
  assert.deepEqual(getPosOrderOperatorPresentation({ ...input, type: 'DELIVERY', assignedWaiter: { fullName: 'Mesero anterior' } }), {
    label: 'Responsable', name: null, source: 'unavailable', text: 'Responsable: No disponible',
  });
});

test('paid kitchen projection uses only the available waiter, never reconstructs its customer/creator', () => {
  const { getPosOrderOperatorPresentation, getPosOrderCustomerLine } = presentation();
  const paid = freeze({ id: 'paid', number: 'ORD-PAID', type: 'DINE_IN',
    status: 'PAID', table: { label: 'Mesa 2' }, assignedWaiter: { fullName: 'María' } });
  assert.equal(getPosOrderOperatorPresentation(paid).text, 'Mesero: María');
  assert.equal(getPosOrderOperatorPresentation({ ...paid, assignedWaiter: null }).text, 'Mesero: Sin asignar');
  assert.equal(getPosOrderCustomerLine({ ...paid, type: 'DELIVERY' }), 'Cliente: No disponible');
  assert.equal(getPosOrderOperatorPresentation({ ...paid, type: 'COUNTER' }).text, 'Responsable: No disponible');
});

test('privileged POS pending-service metadata supports paid customer search/context without enriching the TV projection', () => {
  const { filterPosOrders, getPosOrderOperatorPresentation, getPosOrderCustomerLine } = presentation();
  const paidMetadata = freeze({
    id: 'paid-delivery', number: 'ORD-PAID-0042', type: 'DELIVERY', status: 'PAID',
    revision: 3, servedAt: null, openedAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-16T12:05:00Z',
    table: null, customerName: 'María José', waiterNameSnapshot: null, assignedWaiter: null,
    createdBy: { fullName: 'Ángela' }, items: [{ quantity: '2', product: { name: 'Burger' } }],
  });
  const tv = freeze({
    id: paidMetadata.id, number: paidMetadata.number, type: paidMetadata.type, status: 'PAID',
    table: null, assignedWaiter: null, items: paidMetadata.items,
  });
  const before = JSON.stringify({ paidMetadata, tv });
  assert.deepEqual(filterPosOrders([paidMetadata], 'maria 0042'), [paidMetadata]);
  assert.equal(getPosOrderCustomerLine(paidMetadata), 'Cliente: María José');
  assert.equal(getPosOrderOperatorPresentation(paidMetadata).text, 'Responsable: Ángela');
  assert.deepEqual(filterPosOrders([tv], 'maria'), []);
  assert.equal(getPosOrderCustomerLine(tv), 'Cliente: No disponible');
  assert.equal(getPosOrderOperatorPresentation(tv).name, null);
  assert.equal(JSON.stringify({ paidMetadata, tv }), before);
  assert.equal('customerName' in tv, false);
  assert.equal('createdBy' in tv, false);
});

test('every order type shows a canonical customer line, preserving accents and never inventing missing names', () => {
  const { getPosOrderCustomerLine, getPosOrderOperatorPresentation } = presentation();
  const input = freeze(order({ type: 'DELIVERY', customerName: ' María José ' }));
  const before = JSON.stringify(input);
  assert.equal(getPosOrderCustomerLine(input), 'Cliente: María José');
  assert.equal(getPosOrderCustomerLine({ ...input, customerName: ' ', deliveryReference: 'No es un cliente' }), 'Cliente: No disponible');
  assert.equal(getPosOrderCustomerLine({ ...input, customerName: null, whatsappDeliveryOrder: { customerNameSnapshot: 'No reconstruir' } }), 'Cliente: No disponible');
  for (const type of ['DINE_IN', 'TAKEAWAY', 'COUNTER', 'DELIVERY']) {
    assert.equal(getPosOrderCustomerLine({ ...input, type }), 'Cliente: María José');
    assert.equal(getPosOrderCustomerLine({ type, number: 'ORD-1' }), 'Cliente: No disponible');
  }
  getPosOrderOperatorPresentation(input);
  assert.equal(JSON.stringify(input), before);
});

test('TypeScript contracts accept actual ActiveOrder/KitchenTvOrder and retain generic result types', () => {
  const virtual = path.join(root, 'tests/pos-order-presentation.contract.ts');
  const code = `
    import type { ActiveOrder } from '../src/features/pos/pos.types';
    import type { KitchenTvOrder } from '../src/features/kitchen/kitchen-queue';
    import { filterPosOrders, matchesPosOrderSearch, getPosOrderOperatorPresentation,
      getPosOrderCustomerLine, type PosOrderPresentationInput } from '../src/features/pos/pos-order-presentation';
    declare const active: ActiveOrder;
    declare const paid: KitchenTvOrder;
    const inputs: readonly PosOrderPresentationInput[] = [active, paid];
    const activeResult: ActiveOrder[] = filterPosOrders([active] as readonly ActiveOrder[], 'mesa');
    const paidResult: KitchenTvOrder[] = filterPosOrders([paid] as readonly KitchenTvOrder[], '42');
    const paidMetadata = {
      id: 'paid', number: 'ORD-42', type: 'DELIVERY' as const, status: 'PAID' as const,
      revision: 1, servedAt: null, openedAt: '2026-11-16T12:00:00Z', updatedAt: '2026-11-16T12:00:00Z',
      table: null, customerName: 'Cliente', waiterNameSnapshot: null, assignedWaiter: null,
      createdBy: { fullName: 'Operador' }, items: [{ quantity: '2', product: { name: 'Burger' } }],
    };
    const metadataResult: typeof paidMetadata[] = filterPosOrders([paidMetadata], 'cliente');
    getPosOrderCustomerLine(paidMetadata); getPosOrderOperatorPresentation(paidMetadata);
    for (const input of inputs) {
      matchesPosOrderSearch(input, 'cliente');
      getPosOrderOperatorPresentation(input);
      getPosOrderCustomerLine(input);
    }
    void activeResult; void paidResult; void metadataResult;
  `;
  const options = { noEmit: true, strict: true, skipLibCheck: true, esModuleInterop: true,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [] };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, ...rest) => name === virtual
    ? ts.createSourceFile(name, code, languageVersion, true) : original(name, languageVersion, ...rest);
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([virtual], options, host));
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});

test('takeaway created by a waiter uses the assigned waiter rather than cashier attribution', () => {
  const { getPosOrderOperatorPresentation } = presentation();
  assert.equal(getPosOrderOperatorPresentation(order({ type: 'TAKEAWAY', waiterNameSnapshot: 'Ana', assignedWaiter: { fullName: 'Ana' } })).text, 'Mesero: Ana');
  assert.equal(getPosOrderOperatorPresentation(order({ type: 'TAKEAWAY', waiterNameSnapshot: null, assignedWaiter: null, createdBy: { fullName: 'Caja' } })).text, 'Responsable: Caja');
});
