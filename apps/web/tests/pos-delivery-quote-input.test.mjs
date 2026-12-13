import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/features/pos/delivery-quote-input.ts', import.meta.url), 'utf8');
const module = { exports: {} };
Function('require', 'exports', ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(name => {
  assert.equal(name, './pos.helpers');
  return { toPosMoneyCents: value => Math.round(value * 100) };
}, module.exports);
const { deliveryQuoteSubtotal, deliveryQuoteNeedsRefresh, savedDeliveryQuote } = module.exports;

test('new orders price the draft while existing metadata updates price the persisted items', () => {
  assert.equal(deliveryQuoteSubtotal(80000, null), 80000);
  const saved = { items: [{ totalPrice: '35000.00' }] };
  assert.equal(deliveryQuoteSubtotal(80000, saved), 35000);
  assert.deepEqual(saved, { items: [{ totalPrice: '35000.00' }] });
  assert.equal(deliveryQuoteSubtotal(35000, { items: [{ totalPrice: '80000.00' }] }), 80000);
});
test('returning to the persisted destination restores its approved quote without repricing or mutating the order', () => {
  const order = { deliveryPricingStatus: 'AUTO_PRICED', deliveryFee: '8000', deliveryFeeSuggested: '8000',
    deliveryZoneLabel: 'Zona media', deliveryDistanceKm: '3.35', deliveryRequiresManualQuote: false,
    deliveryPricingConfidence: 'HIGH', deliveryPricingBreakdown: [], deliveryCalculationVersion: 'saved' };
  const before = structuredClone(order);
  assert.deepEqual(savedDeliveryQuote(order), savedDeliveryQuote(order));
  assert.equal(savedDeliveryQuote(order).finalFee, 8000);
  assert.equal(savedDeliveryQuote(order).canCheckout, true);
  assert.deepEqual(order, before);
  assert.equal(savedDeliveryQuote({}), null);
});
test('only quote validation errors invalidate the approved quote, not network/revision/general failures', () => {
  assert.equal(deliveryQuoteNeedsRefresh(new Error('La tarifa cambió. Vuelve a calcular.')), true);
  assert.equal(deliveryQuoteNeedsRefresh(new Error('Selecciona de nuevo la dirección sugerida para cotizar.')), true);
  for (const error of [new Error('No hay conexión con el servidor.'), new Error('La comanda cambió.'), new Error('Permiso denegado.'), null]) {
    assert.equal(deliveryQuoteNeedsRefresh(error), false);
  }
});

test('the actual automatic/manual quote callback restores the frozen quote without network or cart mutation', () => {
  const pageSource = readFileSync(new URL('../src/app/(app)/pos/page.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('page.tsx', pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'requestDeliveryEstimate') expression = node.initializer.arguments[0].getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(expression);
  const names = ['orderType', 'deliveryReference', 'orderSaveState', 'selectedDeliveryLocation', 'savedDeliveryQuote',
    'setDeliveryPricingEstimate', 'setDeliveryFee', 'setDeliveryZoneLabel', 'setDeliveryDistanceKm', 'setDeliveryCalculationStatus',
    'toast', 'buildDeliveryEstimatePayload', 'estimateDeliveryPricingMutate', 'latestDeliveryEstimateKey',
    'lastSubmittedDeliveryEstimateKey', 'deliveryPricingEstimateRef', 'catalogDirty'];
  for (const force of [false, true]) {
    const order = { type: 'DELIVERY', deliveryReference: 'Destino original', deliveryPricingStatus: 'AUTO_PRICED',
      deliveryFee: '8000', deliveryZoneLabel: 'Zona media', deliveryDistanceKm: '3.35', items: [{ totalPrice: '35000' }] };
    const before = structuredClone(order), calls = [];
    const setter = name => value => calls.push([name, value]);
    const noNetwork = () => assert.fail('a frozen quote must not be recalculated');
    const latest = { current: 'stale-other-destination' }, submitted = { current: 'stale-other-destination' };
    const args = ['DELIVERY', 'Destino original', { current: { order } }, null, savedDeliveryQuote,
      setter('quote'), setter('fee'), setter('zone'), setter('distance'), setter('status'), { info: setter('notice') },
      noNetwork, noNetwork, latest, submitted, {}, false];
    const js = ts.transpileModule(`const handler = ${expression};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const handler = Function(...names, `${js}\nreturn handler;`)(...args);
    handler(force);
    assert.equal(calls.find(([name]) => name === 'fee')[1], 8000);
    assert.equal(calls.find(([name]) => name === 'quote')[1].finalFee, 8000);
    assert.equal(calls.find(([name]) => name === 'status')[1], 'READY');
    assert.equal(calls.some(([name]) => name === 'notice'), force);
    assert.equal(latest.current, '');
    assert.equal(submitted.current, '');
    assert.deepEqual(order, before);
  }
  assert.match(pageSource, /savedOrder\.deliveryReference === deliveryReference && !selectedDeliveryLocation && !catalogDirty\) \{\s*if \(\['LOCAL_FREE', 'AUTO_PRICED'\].*requestDeliveryEstimate\(false\);\s*return;/);
});

test('a failed stale estimate cannot invalidate a restored frozen destination', () => {
  const pageSource = readFileSync(new URL('../src/app/(app)/pos/page.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('page.tsx', pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression;
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'onError' &&
      node.initializer.getText(ast).includes("setDeliveryCalculationStatus('ERROR')")) expression = node.initializer.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(expression);
  const fail = () => assert.fail('stale failure changed the current destination state');
  const names = ['latestDeliveryEstimateKey', 'setDeliveryCalculationStatus', 'setDeliveryPricingEstimate',
    'setDeliveryFee', 'selectedDeliveryLocation', 'setSelectedDeliveryLocation', 'deliveryLocationSearch', 'toast'];
  const js = ts.transpileModule(`const handler = ${expression};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const handler = Function(...names, `${js}\nreturn handler;`)({ current: '' }, fail, fail, fail,
    { provider: 'openrouteservice' }, fail, { refetch: fail }, { error: fail });
  handler(new Error('Old request failed'), { requestKey: 'other-destination' });
});

test('late resolution of a previously selected suggestion cannot overwrite the current address', () => {
  const source = readFileSync(new URL('../src/app/(app)/pos/page.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'onSuccess' &&
      node.initializer.getText(ast).startsWith('(location,')) callback = node.initializer.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(callback);
  const js = ts.transpileModule(`const handler = ${callback};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  // Only the current address exists in this scope: touching any setter on stale resolution fails.
  const handler = Function('deliveryReference', 'latestDeliveryResolveId', `${js}\nreturn handler;`)('New destination', { current: 2 });
  assert.doesNotThrow(() => handler({ latitude: 3.2, longitude: -76.5 }, {}, { reference: 'Old destination' }));
  assert.doesNotThrow(() => handler({ latitude: 3.2, longitude: -76.5 }, {}, { reference: 'New destination', requestId: 1 }));
  for (const name of ['onDeliveryReferenceChange', 'onDeliveryNeighborhoodChange']) {
    const offset = source.indexOf(`${name}={`);
    const next = source.slice(offset, offset + 300);
    assert.match(next, /latestDeliveryEstimateKey\.current = '';/);
    assert.match(next, /lastSubmittedDeliveryEstimateKey\.current = '';/);
  }
});
