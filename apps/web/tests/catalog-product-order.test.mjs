import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(relative, mocks = {}) {
  const url = new URL(relative, import.meta.url);
  const container = { exports: {} };
  const js = ts.transpileModule(readFileSync(url, 'utf8'), {
    fileName: url.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  Function('require', 'exports', js)(name => mocks[name] ?? require(name), container.exports);
  return container.exports;
}
const helper = load('../src/lib/catalog-product-order.ts');
const { sortCatalogProducts } = helper;
const product = (name, code = name, extra = {}) => ({
  id: code, name, code, salePrice: 12000, kind: 'PREPARED', brand: 'HOUSE',
  isActive: true, category: { id: 'food', name: 'Comida' }, ...extra,
});
const names = list => list.map(item => item.name);

test('commercial combo labels are exact while codes, prices and unknown future presentations remain unchanged', () => {
  assert.equal(typeof helper.commercialProductName, 'function');
  for (const [name, code, expected] of [
    ['Hamburguesa 2x1', 'HAMB-2X1', 'COMBO 2X1'],
    ['Hamburguesa 2X1\u{1f488}', 'HAMB-2X1\u{1f488}', 'COMBO 2X1'],
    ['Hamburguesa Doble ', 'DOBLE CARNE ', 'DOBLE TODO'],
    ['Maxi Family', 'MAXY-FAMILY', 'MAXY FAMILY'],
    ['Combo 1', 'COMBO-1', 'COMBO 1'],
    ['Coca-Cola Original 400 ml', 'CC-ORG-400', 'Coca-Cola Original 400 ml'],
    ['Jugo natural de mango en leche', 'JUGO-MANGO-LECHE', 'Jugo natural de mango en leche'],
    ['Adicion doble carne', 'EXTRA-CARNE', 'Adicion doble carne'],
  ]) {
    const original = Object.freeze(product(name, code));
    assert.equal(helper.commercialProductName(original), expected);
    assert.equal(original.name, name);
    assert.equal(original.code, code);
    assert.equal(original.salePrice, 12000);
  }
});

test('approved catalog codes keep exactly the owner-approved professional names', () => {
  for (const [name, code] of [
    ['Hamburguesa 2x1', 'HMB-HAMBURGUESA-2X1-003'],
    ['Hamburguesa Doble', 'HMB-HAMBURGUESA-DOBLE-002'],
    ['Combo No. 1', 'CMB-COMBO-NO-1-004'],
    ['Combo Maxy Family', 'CMB-COMBO-MAXY-FAMILY-007'],
  ]) assert.equal(helper.commercialProductName(product(name, code)), name);
});

test('owner order puts Doble Todo before Maxy Family, regardless of input order', () => {
  const input = ['Sencilla', 'Combo 1', 'Maxy Family', 'Doble Todo', 'Combo 2x1'].map(name => product(name));
  assert.deepEqual(names(sortCatalogProducts(input)), ['Combo 2x1', 'Doble Todo', 'Maxy Family', 'Combo 1', 'Sencilla']);
});

test('normalizes case, accents, whitespace, punctuation and multiplication aliases', () => {
  const input = [' HAMBURGUESA SENCILLA ', 'Combo-1', 'M\u00e1xy_Family', 'DOBLE-TODO', ' c\u00f3mbo 2 \u00d7 1 '].map(name => product(name));
  assert.deepEqual(sortCatalogProducts(input), [...input].reverse());
  for (const alias of ['Hamburguesa Sencilla', 'Sencilla']) {
    assert.deepEqual(names(sortCatalogProducts([product('Agua'), product(alias), product('Combo 1')])),
      ['Combo 1', alias, 'Agua']);
  }
});

test('recognizes legacy POS codes without changing the original names', () => {
  const input = [product('Original sencilla', 'HAMBURGESA SAENCILLA'), product('Original promo', 'HAMB-2X1')];
  assert.deepEqual(sortCatalogProducts(input), [...input].reverse());
});

test('owner-verified existing double name and code receive visual priority without content equivalence', () => {
  const promo = Object.freeze(product('Hamburguesa 2x1', 'HAMB-2X1'));
  const sencilla = Object.freeze(product('Hamburguesa Sencilla'));
  // Test each alias independently so one cannot hide a missing name/code match.
  for (const double of [
    product('Hamburguesa Doble ', 'unrecognized-code'),
    product('Unchanged original name', 'DOBLE CARNE '),
    product('Hamburguesa Doble ', 'DOBLE CARNE '),
  ]) {
    Object.freeze(double);
    const input = Object.freeze([sencilla, double, promo]);
    assert.deepEqual(sortCatalogProducts(input), [promo, double, sencilla]);
    assert.equal(sortCatalogProducts(input)[1], double);
    assert.equal(input[1].name, double.name);
    assert.deepEqual(sortCatalogProducts([product('Maxy Family'), double]), [double, product('Maxy Family')]);
  }
});

test('double aliases do not promote add-ons or unrelated longer names', () => {
  const input = ['Extra Doble Carne', 'Hamburguesa Doble Especial', 'Sencilla'].map(name => product(name));
  assert.deepEqual(names(sortCatalogProducts(input)), ['Sencilla', 'Extra Doble Carne', 'Hamburguesa Doble Especial']);
});

test('exact aliases avoid Combo 1 collisions with 2x1, 10 and unrelated products', () => {
  const input = ['Combo 10', 'Extra Combo 2x1', 'Combo 1', 'Combo 2x1', 'Combo 21'].map(name => product(name));
  assert.deepEqual(names(sortCatalogProducts(input)), ['Combo 2x1', 'Combo 1', 'Combo 10', 'Combo 21', 'Extra Combo 2x1']);
});

test('unknowns use deterministic name/code/id ties and preserve exact ties', () => {
  const a = product('Agua', 'A', { id: 'a' });
  const b = product('Agua', 'A', { id: 'b' });
  const c = product('Agua', 'B');
  const d = product('Papas');
  assert.deepEqual(sortCatalogProducts([d, c, b, a]), [a, b, c, d]);
  assert.deepEqual(sortCatalogProducts([a, d, c, b]), [a, b, c, d]);
  const twin = { ...a };
  assert.equal(sortCatalogProducts([twin, a])[0], twin);
});

test('never mutates frozen input or objects and preserves only the filtered subset', () => {
  const input = Object.freeze([Object.freeze(product('Sencilla')), Object.freeze(product('Combo 2x1'))]);
  const result = sortCatalogProducts(input);
  assert.notEqual(result, input);
  assert.equal(result[0], input[1]);
  assert.equal(input[0].name, 'Sencilla');
  assert.deepEqual(sortCatalogProducts(input.filter(p => p.name === 'Sencilla')), [input[0]]);
  assert.deepEqual(sortCatalogProducts([]), []);
});

test('actual POS grid overrides parent ordering without restoring filtered products or changing cart payloads', () => {
  const { PosProductGrid } = load('../src/features/pos/PosProductGrid.tsx', {
    '@/lib/catalog-product-order': helper,
    '@/components/ui/badge': { Badge: 'Badge' }, '@/components/ui/skeleton': { Skeleton: 'Skeleton' },
    '@/lib/format': { formatNumber: String }, '@/lib/money-format': { formatMoney: String },
  });
  const input = Object.freeze([product('Maxy Family'), product('Doble Todo'), product('Combo 2x1')]);
  const added = [];
  const tree = PosProductGrid({ products: input, isLoading: false, onAddToCart: p => added.push(p) });
  const buttons = tree.props.children.flat(Infinity).filter(node => node?.type === 'button');
  assert.deepEqual(buttons.map(node => node.props['data-testid']), ['pos-product-combo 2x1', 'pos-product-doble todo', 'pos-product-maxy family']);
  buttons[0].props.onClick();
  assert.equal(added[0], input[2]);
  assert.equal(buttons.length, input.length);
});

test('POS product titles use commercial names without replacing the original cart payload', () => {
  const { PosProductGrid } = load('../src/features/pos/PosProductGrid.tsx', {
    '@/lib/catalog-product-order': helper,
    '@/components/ui/badge': { Badge: 'Badge' }, '@/components/ui/skeleton': { Skeleton: 'Skeleton' },
    '@/lib/format': { formatNumber: String }, '@/lib/money-format': { formatMoney: String },
  });
  const original = Object.freeze(product('Hamburguesa 2x1', 'HAMB-2X1'));
  const added = [];
  const tree = PosProductGrid({ products: [original], isLoading: false, onAddToCart: p => added.push(p) });
  assert.ok(JSON.stringify(tree).includes('COMBO 2X1'));
  const button = tree.props.children.flat(Infinity).find(node => node?.type === 'button');
  button.props.onClick();
  assert.equal(added[0], original);
});

test('approved catalog stock labels distinguish source gaps from live physical balance', () => {
  const source = readFileSync(new URL('../src/app/(app)/products/page.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const required = new Set(['approvedCatalogStock', 'approvedStockDisplay']);
  const declarations = ast.statements.filter(node => ts.isFunctionDeclaration(node)
    && node.name && required.has(node.name.text)).map(node => node.getText(ast));
  assert.equal(declarations.length, 2);
  const js = ts.transpileModule(declarations.join('\n'), { compilerOptions: {
    target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const show = Function('formatNumber', `${js}\nreturn approvedStockDisplay;`)(String);
  const description = stock => `Catálogo comercial definitivo aprobado 2026-11-22; SKU COM-EXAMPLE-001. Estado inventario del catálogo: ${stock}.`;
  assert.equal(show({ kind: 'DIRECT_STOCK', currentStock: 4, description: description('recorded (31)') }), '4');
  assert.equal(show({ kind: 'DIRECT_STOCK', currentStock: 0, description: description('recorded (31)') }), '0');
  assert.equal(show({ kind: 'DIRECT_STOCK', currentStock: 0, description: description('unassigned') }), 'Por asignar');
  assert.equal(show({ kind: 'DIRECT_STOCK', currentStock: 2, description: description('unassigned') }), '2');
  assert.equal(show({ kind: 'PREPARED', currentStock: 0, description: description('recorded (95)') }), '95 (PDF)');
  assert.equal(show({ kind: 'PREPARED', currentStock: 0, description: description('shared') }), 'Compartido');
});

test('actual catalog filter retains search/kind/brand/status before ordering', () => {
  const source = readFileSync(new URL('../src/app/(app)/products/page.tsx', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'filteredProducts') callback = node.initializer.arguments[0].getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(callback);
  const js = ts.transpileModule(`const filter = ${callback};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const run = (list, search = '', kind = 'ALL', brand = 'ALL', status = 'ACTIVE') =>
    Function('products', 'search', 'kindFilter', 'brandFilter', 'statusFilter', 'matchesSearch', 'filterVisibleCatalogProducts', `${js}\nreturn filter();`)(
      { data: list }, search, kind, brand, status,
      (values, term) => values.some(value => value.toLowerCase().includes(term.toLowerCase())), helper.filterVisibleCatalogProducts,
    );
  const list = [
    product('Maxy Family', 'CMB-COMBO-MAXY-FAMILY-007'),
    product('Doble Todo', 'HMB-HAMBURGUESA-DOBLE-002'),
    product('Combo 2x1', 'HMB-HAMBURGUESA-2X1-003'),
    product('Combo 1', 'CMB-COMBO-NO-1-004', { isActive: false }),
    product('Agua', 'AGU-AGUA-123', { kind: 'DIRECT_STOCK', brand: 'OTHER' }),
    product('Histórico', 'LEGACY-OLD', { isActive: false }),
  ];
  assert.deepEqual(names(run(list)), ['Combo 2x1', 'Doble Todo', 'Maxy Family', 'Agua']);
  assert.deepEqual(names(run(list, 'doble')), ['Doble Todo']);
  assert.deepEqual(names(run(list, '', 'DIRECT_STOCK', 'OTHER')), ['Agua']);
  assert.deepEqual(run(list, '', 'DIRECT_STOCK', 'HOUSE'), []);
  assert.deepEqual(names(run(list, '', 'ALL', 'ALL', 'INACTIVE')), ['Combo 1', 'Histórico']);
  assert.equal(run(list, '', 'ALL', 'ALL', 'ALL').length, 6);
  assert.equal(run(list, '', 'ALL', 'ALL', 'ALL').some(item => item.code === 'LEGACY-OLD'), true);
});

test('new user-created limonadas are visible even with a non-commercial SKU', () => {
  const input = [
    product('Limonada de coco', 'LIMONADA-COCO', { category: { name: 'Limonadas' } }),
    product('Limonada cerezada', 'LIM-CEREZA-01', { category: { name: 'Limonadas' }, isActive: false }),
    product('Combo aprobado', 'CMB-COMBO-NO-1-004'),
  ];
  const match = (values, search) => values.join(' ').toLowerCase().includes(search.toLowerCase());
  const catalog = helper.filterVisibleCatalogProducts(input,
    { search: '', kind: 'ALL', brand: 'ALL', status: 'ACTIVE' }, match);
  assert.deepEqual(new Set(catalog.map(item => item.code)),
    new Set(['LIMONADA-COCO', 'CMB-COMBO-NO-1-004']));
  const all = helper.filterVisibleCatalogProducts(input,
    { search: 'limonada', kind: 'ALL', brand: 'ALL', status: 'ALL' }, match);
  assert.deepEqual(new Set(all.map(item => item.code)), new Set(['LIMONADA-COCO', 'LIM-CEREZA-01']));
  assert.equal(input.length, 3, 'the underlying catalog is not mutated or deleted');
});

test('brand filter distinguishes dynamic brands from the legacy Other group', () => {
  const items = [product('Custom','custom',{brand:'OTHER',catalogBrandId:'custom-1'}), product('Other','other',{brand:'OTHER'})];
  const filter = brand => helper.filterVisibleCatalogProducts(items,{search:'',kind:'ALL',brand,status:'ALL'},()=>true);
  assert.deepEqual(filter('custom-1').map(p=>p.code),['custom']);
  assert.deepEqual(filter('OTHER').map(p=>p.code),['other']);
});
