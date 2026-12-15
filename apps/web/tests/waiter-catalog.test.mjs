import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const pageUrl = new URL('../src/app/(waiter)/waiter/page.client.tsx', import.meta.url);
const text = readFileSync(pageUrl, 'utf8');
const source = ts.createSourceFile(pageUrl.pathname, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
let disabledExpression;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.initializer) declarations.set(node.name.getText(source), node.initializer.getText(source));
  if (ts.isJsxOpeningElement(node) && node.tagName.getText(source) === 'button' &&
      node.attributes.getText(source).includes('addCartItem')) {
    const disabled = node.attributes.properties.find(attribute => attribute.name?.getText(source) === 'disabled');
    disabledExpression = disabled.initializer.expression.getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source);
const helpers = {};
new Function('exports', ts.transpileModule(readFileSync(new URL('../src/features/waiter/waiter-workspace-state.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(helpers);
const helperUrl = new URL('../src/features/waiter/waiter-catalog.ts', import.meta.url);
if (existsSync(helperUrl)) {
  new Function('exports', ts.transpileModule(readFileSync(helperUrl, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(helpers);
}
function evaluate(expression, context) {
  return new Function(...Object.keys(context), ts.transpileModule(`return (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText)(...Object.values(context));
}
function declaration(name, context = {}) {
  assert.ok(declarations.has(name), `missing page declaration ${name}`);
  return evaluate(declarations.get(name), { ...helpers, composeSearch: '', rankScope: '', beverageRankSnapshot: { current: null }, useMemo: fn => fn(), ...context });
}
const product = (id, category = 'Jugos naturales', extra = {}) => ({
  id, name: id, code: id, category: { id: category, name: category }, isActive: true,
  kind: 'DIRECT_STOCK', trackStock: false, currentStock: 0, salePrice: 5000, ...extra,
});
const catalog = [
  ...Array.from({ length: 12 }, (_, index) => product(`jugo-${index}`)),
  product('papitas', 'Adiciones', { code: 'porción de papitas ' }),
  product('combo-activo', 'Hamburguesas', { kind: 'PREPARED' }),
  product('agua', 'Aguas'), product('MAXY-FAMILY', 'Hamburguesas', { isActive: false }),
  product('COMBO-1', 'Hamburguesas', { isActive: false }),
];

test('all active kinds remain in Todos with exactly four ordered shortcuts', () => {
  const before = structuredClone(catalog);
  const activeProducts = declaration('activeProducts', { products: { data: catalog } });
  assert.equal(activeProducts.length, 15);
  const categories = declaration('composeCategories', { activeProducts });
  assert.deepEqual(categories, ['Combos', 'Bebidas', 'Adiciones', 'Todos']);
  const all = declaration('composeFilteredProducts', { activeProducts, composeCategory: 'Todos' });
  assert.deepEqual(all.map(p => p.id), activeProducts.map(p => p.id));
  const juices = declaration('composeFilteredProducts', { activeProducts, composeCategory: 'Bebidas' });
  assert.equal(juices.length, 13);
  assert.deepEqual(catalog, before);
});

test('category aliases tolerate display whitespace/case and disappearing filters never hide the catalog', () => {
  const activeProducts = [product('combo', ' hamburguesas '), product('agua', ' AGUAS '), product('fries', 'Adiciones')];
  assert.deepEqual(declaration('composeFilteredProducts', { activeProducts, composeCategory: 'Combos' }).map(p => p.id), ['combo']);
  assert.deepEqual(declaration('composeFilteredProducts', { activeProducts, composeCategory: 'Bebidas' }).map(p => p.id), ['agua']);
  assert.deepEqual(declaration('composeFilteredProducts', { activeProducts, composeCategory: 'Categoria retirada' }), activeProducts);
});

test('search filters real name or code without accents/case, preserves category and resets for another table', () => {
  const activeProducts = [product('fries', 'Adiciones', { name: 'Porción de papitas', code: 'PAPA-001' }),
    product('burger', 'Hamburguesas', { name: 'Combo 2X1', code: 'HAMB-2X1' })];
  const search = (composeCategory, composeSearch) => declaration('composeFilteredProducts', { activeProducts, composeCategory, composeSearch });
  assert.deepEqual(search('Todos', ' PORCION ').map(p => p.id), ['fries']);
  assert.deepEqual(search('Todos', 'papa-001').map(p => p.id), ['fries']);
  assert.deepEqual(search('Combos', 'papitas'), []);
  assert.deepEqual(search('Todos', 'no existe'), []);
  assert.deepEqual(search('Todos', '   '), activeProducts);
  assert.ok(text.includes('htmlFor="waiter-product-search"'));
  assert.ok(text.includes('data-testid="waiter-product-search"'));
});

test('untracked direct-stock products can be selected and increased; tracked and unknown stock remain guarded', () => {
  const errors = [];
  const add = declaration('addCartItem', { toast: { error: message => errors.push(message) } });
  const untracked = product('jugo');
  let cart = add([], untracked, 'stock');
  assert.equal(cart.length, 1);
  cart = add(cart, untracked, 'stock');
  assert.equal(cart[0].quantity, 2);
  const update = declaration('updateQuantity', {
    activeProducts: [untracked], setCart: updater => { cart = updater(cart); }, toast: { error: message => errors.push(message) },
  });
  update(0, 4);
  assert.equal(cart[0].quantity, 4);
  assert.deepEqual(errors, []);
  for (const trackStock of [true, undefined]) {
    const tracked = product('tracked', 'Bebidas', { trackStock });
    assert.deepEqual(add([], tracked, 'stock'), []);
    assert.equal(evaluate(disabledExpression, { product: tracked, products: { isError: false } }), true);
  }
  assert.equal(evaluate(disabledExpression, { product: untracked, products: { isError: false } }), false);
});

test('catalog revalidates for the current waiter without brand/kind/pagination narrowing', async () => {
  const calls = [];
  const options = declaration('products', { useQuery: value => value, user: { sub: 'waiter-1' },
    apiFetch: async (...args) => { calls.push(args); return catalog; } });
  assert.equal(options.enabled, true);
  assert.ok(options.queryKey.includes('waiter-1'));
  assert.equal(options.refetchOnWindowFocus, true);
  assert.equal(options.refetchOnReconnect, true);
  assert.ok(options.refetchInterval > 0);
  await options.queryFn();
  assert.equal(calls[0][0], '/products/sellable?waiterRank=1');
  const disabled = declaration('products', { useQuery: value => value, user: null, apiFetch() {} });
  assert.equal(disabled.enabled, false);
});

test('catalog refresh is automatic and does not expose manual refresh/show-all buttons', () => {
  assert.doesNotMatch(text, /waiter-catalog-refresh|waiter-catalog-show-all/);
  assert.doesNotMatch(text, /Actualiza el catalogo para reintentar|Reintenta antes de agregar productos/);
  const options = declaration('products', { useQuery: value => value, user: { sub: 'waiter-1' }, apiFetch() {} });
  assert.equal(options.refetchInterval, 30000);
  assert.equal(options.refetchOnWindowFocus, true);
  assert.equal(options.refetchOnReconnect, true);
});

test('a stock refresh must not prevent reducing an existing quantity to the new availability', () => {
  for (const [name, setter, key] of [['updateQuantity', 'setCart', 0], ['_updateModalQuantity', 'setModalExtraItems', 'tracked']]) {
    let items = [{ productId: 'tracked', name: 'Producto', kind: 'DIRECT_STOCK', quantity: 5,
      stock: 5, trackStock: true }];
    const errors = [];
    const change = declaration(name, {
      activeProducts: [product('tracked', 'Adiciones', { trackStock: true, currentStock: 3 })],
      [setter]: updater => { items = updater(items); }, toast: { error: value => errors.push(value) },
    });
    change(key, 4);
    assert.equal(items[0].quantity, 4);
    change(key, 3);
    assert.equal(items[0].quantity, 3);
    assert.equal(errors.length, 0);
    change(key, 4);
    assert.equal(items[0].quantity, 3);
    assert.equal(errors.length, 1);
  }
});

test('opening another table resets only the category UI and retains stock/data protections', () => {
  let category = 'Bebidas';
  let search = 'papitas';
  const context = { tableOrderMap: new Map(), router: { replace() {} }, setComposeCategory: value => { category = value; },
    tableAccessRef: { current: { ready: true, actorId: 'waiter', tables: [{ id: 'table-2', isActive: true, status: 'FREE' }], orders: [] } },
    setComposeSearch: value => { search = value; } };
  for (const match of declarations.get('openComposer').matchAll(/\b(set\w+)\(/g)) context[match[1]] ??= () => {};
  declaration('openComposer', context)('table-2');
  assert.equal(category, 'Combos');
  assert.equal(search, '');
  assert.ok(text.includes('data-testid={`waiter-product-${product.id}`}'));
  assert.ok(!text.includes('no-scrollbar rounded-xl'));
});


test('visual grouping prioritizes combos and beverages without dropping or duplicating active search results', () => {
  const active = [product('jugo','Jugos naturales'),product('agua','Aguas'),product('adicion','Adiciones'),product('combo','Hamburguesas'),product('combo-2','Combos')];
  const groups = helpers.groupWaiterCatalog(active);
  assert.deepEqual(groups.map(g=>g.category),['Combos','Bebidas','Adiciones']);
  assert.deepEqual(groups.flatMap(g=>g.products.map(p=>p.id)).sort(),active.map(p=>p.id).sort());
  assert.deepEqual(helpers.groupWaiterCatalog([]),[]);
  assert.deepEqual(helpers.groupWaiterCatalog(helpers.filterWaiterCatalog(active,'Todos','agua')).map(g=>g.category),['Bebidas']);
});


test('commercial drink subcategories are reachable through Bebidas without renaming products', () => {
  const slugs = ['com-coca-cola','com-postobon-1-5-l','com-jugos-naturales-en-leche-16-oz','com-limonadas-naturales','com-cervezas-refajos-y-micheladas'];
  const drinks = slugs.map((slug,i)=>product('drink-'+i,'Original',{name:'Bebida real '+i,category:{name:'Original',slug}}));
  const extra = product('papas','Acompañamientos');
  const products = [...drinks,extra];
  assert.deepEqual(helpers.filterWaiterCatalog(products,'Bebidas'),drinks);
  assert.deepEqual(helpers.filterWaiterCatalog(products,'Todos'),products);
  assert.deepEqual(helpers.filterWaiterCatalog(products,'Combos'),[]);
  assert.deepEqual(helpers.waiterCatalogCategories([]),['Combos','Bebidas','Adiciones','Todos']);
  assert.match(text,/useState\('Combos'\)/);
});


test('beverages use commercial priority then paid-sales ordinal without mutating input', () => {
  const beverage = (id,name,slug,waiterPopularityRank=null) => product(id,slug,{ name, category:{name:slug,slug}, waiterPopularityRank });
  const items = [
    beverage('water','Agua Con Gas','com-aguas-y-sodas'),
    beverage('hit','Jugo Hit 1L','com-gaseosas-y-refrescos'),
    beverage('sol','CERVEZA SOL','com-cervezas-y-refajos'),
    beverage('cola400','Coca-Cola Original – 400 ml','com-coca-cola'),
    beverage('cola15','Coca-Cola Original – 1,5 L','com-coca-cola'),
    beverage('post','Manzana Postobón – 1,5 L','com-postobon-1-5-l'),
  ];
  const before = structuredClone(items);
  const order = rows => helpers.groupWaiterCatalog(helpers.filterWaiterCatalog(rows,'Bebidas'))[0].products.map(p=>p.id);
  assert.deepEqual(order(items),['cola15','cola400','post','hit','water','sol']);
  assert.deepEqual(items,before);
  const ranked=items.map(p=>({...p,waiterPopularityRank:({water:1,cola400:2,cola15:2})[p.id]??null}));
  assert.deepEqual(order(ranked),['water','cola15','cola400','post','hit','sol']);
});
