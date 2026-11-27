import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const base = new URL('../src/app/(app)/tables/', import.meta.url);
const page = readFileSync(new URL('page.tsx', base), 'utf8');

test('tables separates service, table configuration and group administration', () => {
  for (const id of ['tables-map', 'table-editor', 'table-groups']) {
    assert.ok(page.includes(`id="${id}"`), `missing destination ${id}`);
  }
  assert.match(page, /aria-label="Navegación de mesas"/);
  assert.match(page, /tables\.isError/);
  assert.match(page, /tables\.refetch\(\)/);
  assert.match(page, /aria-label=\{`Editar mesa/);
  assert.match(page, /aria-label=\{`Asignar mesero a/);
});

const require = createRequire(new URL('../package.json', import.meta.url));
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const src = fileURLToPath(new URL('../src/', import.meta.url));

function renderPage(tableResult, otherQueries = {}) {
  const cache = new Map();
  function load(file) {
    const resolved = [file, `${file}.tsx`, `${file}.ts`].find(candidate => existsSync(candidate));
    assert.ok(resolved, `missing local dependency ${file}`);
    if (cache.has(resolved)) return cache.get(resolved);
    const exports = {};
    cache.set(resolved, exports);
    const compiled = ts.transpileModule(readFileSync(resolved, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const localRequire = name => {
      if (name === '@/lib/api') return { apiFetch() { throw new Error('No network permitted in tables render tests'); } };
      if (name === '@tanstack/react-query') return {
        useQuery: ({ queryKey }) => queryKey[0] === 'tables' ? tableResult : { data: otherQueries[queryKey[0]] ?? [], isLoading: false },
        useMutation: () => ({ isPending: false, mutate() { throw new Error('No mutations permitted in render tests'); } }),
        useQueryClient: () => ({}),
      };
      if (name.startsWith('@/')) return load(path.join(src, name.slice(2)));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(resolved), name));
      return require(name);
    };
    new Function('require', 'exports', compiled)(localRequire, exports);
    return exports;
  }
  const Page = load(fileURLToPath(new URL('page.tsx', base))).default;
  return renderToStaticMarkup(React.createElement(Page));
}

test('real page renders service information and prevents opening unavailable tables', () => {
  const html = renderPage({ data: [
    { id: 't1', label: 'Mesa 1', area: 'Salón', status: 'OCCUPIED', isActive: true, capacity: 4,
      notes: 'Cerca de la ventana', orderTickets: [{ id: 'o1', type: 'DINE_IN', status: 'OPEN',
        customerName: 'Cliente de prueba', waiterNameSnapshot: 'Responsable de prueba', subtotal: 25000,
        items: [{ id: 'i1', quantity: 2, product: { name: 'Burger de prueba' } }] }] },
    { id: 't2', label: 'Auxiliar', area: null, status: 'OUT_OF_SERVICE', isActive: false,
      capacity: 2, notes: null, orderTickets: [] },
  ], isLoading: false, isError: false });
  for (const value of ['Cliente de prueba', 'Responsable de prueba', 'Burger de prueba',
    'Cerca de la ventana', 'Retomar comanda', 'No disponible para abrir servicio.', '2 de 2 mesas']) {
    assert.ok(html.includes(value), `missing rendered content ${value}`);
  }
  assert.ok(html.includes('href="/pos?tableId=t1"'));
  assert.ok(!html.includes('href="/pos?tableId=t2"'));
  assert.match(html, /disabled=""[^>]*>Abrir comanda/);
});

test('real page distinguishes load failure from empty configuration and loading', () => {
  const error = renderPage({ data: undefined, isLoading: false, isError: true });
  assert.ok(error.includes('No pudimos actualizar las mesas'));
  assert.ok(error.includes('Reintentar mesas'));
  assert.ok(!error.includes('No hay mesas todavía'));
  const empty = renderPage({ data: [], isLoading: false, isError: false });
  assert.ok(empty.includes('No hay mesas todavía'));
  const loading = renderPage({ data: undefined, isLoading: true, isError: false });
  assert.ok(loading.includes('Cargando mesas...'));
  assert.ok(!loading.includes('No hay mesas todavía'));
});

test('tables layout fits mobile, tablet and desktop content widths with real components and theme', async () => {
  const { chromium } = require('@playwright/test');
  const postcss = require('postcss');
  const tailwind = require('tailwindcss');
  const configModule = {};
  new Function('exports', ts.transpileModule(readFileSync(new URL('../tailwind.config.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText)(configModule);
  const table = { id: 't1', label: 'Mesa con nombre largo de prueba', area: 'Salón principal',
    status: 'PAYMENT_PENDING', isActive: true, capacity: 4, notes: 'Referencia del salón',
    orderTickets: [{ id: 'o1', type: 'DINE_IN', status: 'PAYMENT_PENDING',
      customerName: 'Cliente con nombre largo de prueba', waiterNameSnapshot: 'Responsable del salón principal',
      subtotal: 1234567, items: [{ id: 'i1', quantity: 2, product: { name: 'Producto con nombre largo de prueba' } }] }] };
  const markup = renderPage({ data: [table], isLoading: false, isError: false }, {
    'table-groups': [{ id: 'g1', name: 'Salón principal', area: 'Interior', isActive: true,
      color: null, description: null, tables: [table], assignments: [] }],
    users: [{ id: 'u1', fullName: 'Responsable del salón', isActive: true, roles: [{ name: 'waiter' }] }],
  });
  const css = await postcss([tailwind({ ...configModule.default, content: [{ raw: markup, extension: 'html' }] })])
    .process(readFileSync(path.join(src, 'app/globals.css'), 'utf8'), { from: undefined });
  const browser = await chromium.launch({ headless: true });
  try {
    const browserPage = await browser.newPage({ reducedMotion: 'reduce' });
    await browserPage.setContent(`<!doctype html><style>${css.css}</style>${markup}`);
    for (const width of [360, 375, 768, 1024, 1280, 1536]) {
      await browserPage.setViewportSize({ width, height: width === 360 ? 800 : 900 });
      const overflow = await browserPage.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      assert.equal(overflow, false, `horizontal page overflow at ${width}px`);
      for (const target of ['#tables-map', '#table-editor', '#table-groups']) {
        const bounds = await browserPage.locator(target).boundingBox();
        assert.ok(bounds.width > 0 && bounds.x >= 0 && bounds.x + bounds.width <= width, `${target} exceeds ${width}px`);
      }
      const toolbar = browserPage.getByTestId('group-admin-toolbar');
      const editor = browserPage.getByTestId('admin-edit-table-group');
      const direct = browserPage.getByTestId('admin-direct-table-assignment');
      assert.equal(await toolbar.getByRole('button', { name: 'Nuevo grupo' }).getAttribute('aria-expanded'), 'false');
      assert.equal(await browserPage.getByPlaceholder('Salón, Exterior, Auxiliar').isVisible(), false);
      assert.equal(await toolbar.getByRole('button', { name: 'Guardar cambios del grupo' }).evaluate(button => button.form?.id), 'table-group-edit-form');
      const tb = await toolbar.boundingBox(), ed = await editor.boundingBox(), dr = await direct.boundingBox();
      assert.ok(ed.y >= tb.y + tb.height && ed.y - tb.y - tb.height < 32, 'editor must immediately follow toolbar');
      if (width >= 1024) {
        assert.ok(Math.abs(ed.y - dr.y) < 2 && dr.x >= ed.x + ed.width, 'desktop columns must align at top');
      } else {
        assert.ok(dr.y >= ed.y + ed.height, 'mobile columns must stack');
      }
      const action = await browserPage.getByRole('link', { name: 'Retomar comanda de Mesa con nombre largo de prueba' }).boundingBox();
      assert.ok(action.height >= 44, `service action too small at ${width}px`);
      if (width === 360) {
        const firstCard = browserPage.getByTestId(/^table-card-/).first();
        const box = await firstCard.boundingBox();
        const sections = await firstCard.evaluate((card) => [...card.closest('[data-testid="tables-page"]').children].map(el => [el.tagName, el.offsetTop, el.offsetHeight]));
        assert.ok(box.y + box.height <= 720, `first card ${JSON.stringify({ box, sections })} must leave 80px for the shared shell`);
      }
    }
  } finally {
    await browser.close();
  }
});

test('table filtering is read-only, accent-insensitive and treats inactive tables as unavailable', () => {
  const exports = {};
  const compiled = ts.transpileModule(readFileSync(new URL('table-filters.ts', base), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', compiled)(exports);
  const tables = [
    { label: 'Mesa 2', area: 'Salón', group: { name: 'Interior' }, status: 'FREE', isActive: true },
    { label: 'Mesa 10', area: null, group: null, status: 'PAYMENT_PENDING', isActive: true },
    { label: 'Auxiliar', area: 'Patio', group: null, status: 'FREE', isActive: false },
    { label: 'Barra', area: null, group: null, status: 'OUT_OF_SERVICE', isActive: true },
    { label: 'Mesa 3', area: 'Patio', group: null, status: 'RESERVED', isActive: true },
  ];
  const before = structuredClone(tables);
  const find = (search, status) => tables.filter(table => exports.matchesTableFilters(table, search, status));
  assert.deepEqual(find('', 'ALL'), tables);
  assert.deepEqual(find(' salon ', 'ALL'), [tables[0]]);
  assert.deepEqual(find('INTERIOR', 'FREE'), [tables[0]]);
  assert.deepEqual(find('', 'FREE'), [tables[0]]);
  assert.deepEqual(find('', 'PAYMENT_PENDING'), [tables[1]]);
  assert.deepEqual(find('', 'UNAVAILABLE'), [tables[2], tables[3]]);
  assert.deepEqual(find('patio', 'RESERVED'), [tables[4]]);
  assert.deepEqual(find('no existe', 'ALL'), []);
  assert.deepEqual(tables, before);
});

test('tables retains operational actions and destructive confirmations', () => {
  for (const action of ['upsertTable', 'deleteSelectedTable', 'deleteSelectedGroup', 'createGroup',
    'assignWaiterToGroup', 'updateSelectedGroup', 'assignTableDirectly']) {
    assert.ok(page.includes(`${action}.mutate(`), `missing action ${action}`);
  }
  assert.match(page, /window\.confirm\(/);
  assert.match(page, /href=\{`\/pos\?tableId=\$\{table\.id\}`\}/);
  assert.match(page, /table\.isActive && table\.status !== 'OUT_OF_SERVICE'/);
  assert.match(page, /refetchInterval: 4000/);
  for (const field of ['activeOrder.customerName', 'activeOrder.status', 'activeOrder.subtotal',
    'item.product.name', 'item.quantity', 'table.capacity', 'table.notes']) {
    assert.ok(page.includes(field), `missing service information ${field}`);
  }
});


test('shared group tables and global direct assignments render in natural numerical order', async () => {
  const { chromium } = require('@playwright/test');
  const tables = [10, 6, 2, 1, 12].map(n => ({ id: `t${n}`, label: `Mesa ${n}`, area: n > 5 ? 'A' : 'Z', status: 'FREE', isActive: true, capacity: 4, notes: null, orderTickets: [] }));
  const groups = [
    { id: 'g1', name: 'Grupo 1', area: null, isActive: true, color: null, description: null, tables: [tables[3]], assignments: [] },
    { id: 'g3', name: 'Grupo 3', area: null, isActive: true, color: null, description: null, tables, assignments: [] },
  ];
  const markup = renderPage({ data: tables, isLoading: false, isError: false }, { 'table-groups': groups, users: [{ id: 'w1', fullName: 'Mesero QA', isActive: true, roles: [{ name: 'waiter' }] }] });
  const browser = await chromium.launch({ headless: true });
  try {
    const browserPage = await browser.newPage();
    await browserPage.setContent(markup);
    const labels = ['Mesa 1', 'Mesa 2', 'Mesa 6', 'Mesa 10', 'Mesa 12'];
    const options = browserPage.getByTestId('group-table-options');
    assert.deepEqual(await options.getByRole('checkbox').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), labels);
    assert.match(await options.innerText(), /Grupo 3/);
    const direct = browserPage.getByTestId('admin-direct-table-assignment');
    assert.deepEqual(await direct.getByRole('combobox').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), labels.map(label => `Asignar mesero a ${label}`));
    assert.equal(await direct.getByRole('option', { name: 'Usar grupos' }).count(), 5);
    assert.equal(await direct.getByRole('textbox', { name: 'Buscar mesa para asignación directa' }).count(), 1);
    assert.equal(await browserPage.getByRole('button', { name: 'Seleccionar todas', exact: true }).count(), 1);
  } finally { await browser.close(); }
});
