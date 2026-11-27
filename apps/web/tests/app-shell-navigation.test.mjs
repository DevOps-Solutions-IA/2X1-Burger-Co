import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(import.meta.dirname, '../../..');

function evaluate(source, filename, resolve = require) {
  const output = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${output}\n})`, { filename })(
    resolve, loaded, loaded.exports,
  );
  return loaded.exports;
}

// Extract only pure permission declarations, never execute the database seed.
const seedFile = path.join(root, 'prisma/seed.ts');
const seed = ts.createSourceFile(seedFile, readFileSync(seedFile, 'utf8'), ts.ScriptTarget.Latest, true);
const declarations = new Map();
function collect(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
    && ['permissionsByModule', 'allPermissions', 'roles'].includes(node.name.text)) {
    declarations.set(node.name.text, node.getText(seed));
  }
  ts.forEachChild(node, collect);
}
collect(seed);
const { roles } = evaluate(
  ['permissionsByModule', 'allPermissions', 'roles'].map((name) => {
    assert.ok(declarations.has(name), `Missing seed declaration: ${name}`);
    return `const ${declarations.get(name)};`;
  }).join('\n') + '\nexport { roles };', seedFile,
);
const accessFile = path.join(root, 'apps/web/src/features/auth/access-control.ts');
const access = evaluate(readFileSync(accessFile, 'utf8'), accessFile);

function renderNavigation(role, permissions = roles[role], pathname = '/dashboard') {
  const user = role ? { fullName: 'Navigation Test', roles: Array.isArray(role) ? role : [role], permissions } : null;
  const filename = path.join(root, 'apps/web/src/components/app-shell.tsx');
  const { AppShell } = evaluate(readFileSync(filename, 'utf8'), filename, (dependency) => {
    if (dependency === '@/features/auth/auth-provider') return { useAuth: () => ({ user, logout() {} }) };
    if (dependency === '@/features/auth/access-control') return access;
    if (dependency === '@/lib/jornada-product-counters') {
      const helper = path.join(root, 'apps/web/src/lib/jornada-product-counters.ts');
      return evaluate(readFileSync(helper, 'utf8'), helper, (name) => {
        if (name !== './catalog-product-order') return require(name);
        const catalog = path.join(root, 'apps/web/src/lib/catalog-product-order.ts');
        return evaluate(readFileSync(catalog, 'utf8'), catalog);
      });
    }
    if (dependency === './app-shell-navigation') {
      const helper = path.join(root, 'apps/web/src/components/app-shell-navigation.ts');
      return evaluate(readFileSync(helper, 'utf8'), helper);
    }
    if (dependency === './sale-counters') return {
      SaleCounters: () => ((permissions ?? []).includes('reports.read')
        ? React.createElement('div', null, 'Resumen de ventas de la jornada')
        : null),
    };
    if (dependency === '@/lib/utils') return { cn: (...classes) => classes.filter(Boolean).join(' ') };
    if (dependency === '@/lib/api') return { apiFetch() { throw new Error('No network allowed'); } };
    if (dependency === '@tanstack/react-query') return { useQuery: () => ({ data: undefined }) };
    if (dependency === 'next/navigation') return { usePathname: () => pathname, useRouter: () => ({}) };
    if (dependency === 'next/link') return { __esModule: true, default: 'a' };
    if (dependency === 'next/image') return { __esModule: true, default: (props) => {
      const imageProps = { ...props };
      delete imageProps.priority;
      return React.createElement('img', imageProps);
    } };
    return require(dependency);
  });
  return renderToStaticMarkup(React.createElement(AppShell, null, 'Operational content'));
}

const sofiaLinks = ['href="/sofia"'];

test('CRM is reached inside Sofia instead of a duplicate sidebar entry', () => {
  assert.ok(!renderNavigation('admin').includes('href="/sofia/crm"'));
});

test('seeded cashier sees operational modules and expenses, never Sofia links', () => {
  assert.ok(roles.cashier.includes('orders.read'));
  assert.ok(!roles.cashier.includes('settings.read'));
  const html = renderNavigation('cashier');
  for (const link of sofiaLinks) assert.ok(!html.includes(link), `Cashier must not see ${link}`);
  for (const href of ['/pos', '/tables', '/deliveries', '/cash', '/reports', '/expenses']) {
    assert.ok(html.includes(`href="${href}"`), `Cashier retains ${href}`);
  }
});

for (const role of ['admin', 'supervisor']) {
  test(`${role} retains Sofia, CRM and permitted navigation`, () => {
    const html = renderNavigation(role);
    for (const link of sofiaLinks) assert.ok(html.includes(link));
    for (const href of ['/users', '/settings', '/cash', '/expenses']) assert.ok(html.includes(`href="${href}"`));
    if (role === 'admin') {
      for (const href of ['/inventory', '/purchases', '/suppliers', '/products', '/ingredients', '/categories', '/recipes']) {
        assert.ok(html.includes(`href="${href}"`));
      }
    }
  });
}

test('cashier remains hidden even with settings.read while administrative multi-roles take priority', () => {
  for (const assignedRoles of [['cashier'], ['cashier', 'inventory'], ['inventory', 'cashier']]) {
    const html = renderNavigation(assignedRoles, [...roles.cashier, 'settings.read']);
    for (const link of sofiaLinks) assert.ok(!html.includes(link));
  }
  for (const assignedRoles of [['cashier', 'admin'], ['supervisor', 'cashier'], ['cashier', 'supervisor']]) {
    const html = renderNavigation(assignedRoles, ['orders.read']);
    for (const link of sofiaLinks) assert.ok(html.includes(link));
  }
});

test('other roles retain orders.read eligibility without substituting settings.read', () => {
  for (const role of ['admin', 'supervisor', 'inventory']) {
    const html = renderNavigation(role, ['orders.read']);
    for (const link of sofiaLinks) assert.ok(html.includes(link), role);
    const withoutOrders = renderNavigation(role, ['settings.read']);
    for (const link of sofiaLinks) assert.ok(!withoutOrders.includes(link), role);
  }
});

test('existing direct route guard remains stricter than navigation and blocks standard cashier', () => {
  for (const href of ['/sofia', '/sofia/crm', '/sofia/crm/customers/test']) {
    assert.equal(access.canAccessRoute(href, roles.cashier), false);
    assert.equal(access.canAccessRoute(href, roles.admin), true);
  }
});

test('no session or missing permissions cannot expose protected links or empty groups', () => {
  for (const html of [renderNavigation(null), renderNavigation('admin', [])]) {
    assert.ok(html.includes('href="/dashboard"'));
    for (const href of ['/sofia', '/sofia/crm', '/expenses', '/cash', '/users']) assert.ok(!html.includes(`href="${href}"`));
    assert.ok(!html.includes('>Abastecimiento</h2>'));
    assert.ok(!html.includes('>Administración</h2>'));
  }
});

test('supply including expenses immediately follows operations without bottom distribution', () => {
  for (const role of ['cashier', 'admin', 'supervisor']) {
    const html = renderNavigation(role);
    const nav = html.match(/<nav class="([^"]*)">([\s\S]*?)<\/nav>/);
    assert.ok(nav);
    assert.ok(!nav[1].split(' ').includes('justify-between'), 'Groups must not be distributed to the bottom');
    const titles = [...nav[2].matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);
    assert.deepEqual(titles.slice(0, 2), ['Operación', 'Abastecimiento']);
    const supply = nav[2].split('>Abastecimiento</h2>')[1].split('<h2')[0];
    assert.ok(supply.includes('href="/expenses"'));
  }
});

test('existing brand identity and shared responsive navigation are preserved', () => {
  const html = renderNavigation('cashier');
  assert.ok(html.includes('/brand/sidebar-logo.png'));
  assert.ok(html.includes('alt="2X1 Burger Co."'));
  assert.equal((html.match(/aria-label="Navegación principal"/g) ?? []).length, 1);
  assert.ok(html.includes('xl:translate-x-0'));
  assert.ok(html.includes('invisible -translate-x-'));
  assert.ok(html.includes('aria-controls="primary-navigation"'));
  assert.ok(html.includes('min-h-11'));
  assert.ok(html.includes('Abrir menú de navegación'));
});

test('mobile navigation uses one in-header menu action on every app route', () => {
  for (const pathname of ['/dashboard', '/pos', '/tables', '/tables/qa', '/inventory']) {
    const html = renderNavigation('admin', roles.admin, pathname);
    const header = html.match(/<header[^>]*>([\s\S]*?)<\/header>/)?.[1];
    assert.match(header ?? '', /aria-label="Abrir menú de navegación"/, pathname);
    assert.equal((html.match(/aria-label="[^"]*menú de navegación"/gi) ?? []).length, 1, pathname);
  }
});

test('sales summary is not an empty landmark without reports permission', () => {
  const html = renderNavigation('cashier', ['sales.read']);
  assert.ok(!html.includes('Resumen de ventas de la jornada'));
  assert.ok(renderNavigation('cashier', ['reports.read']).includes('Resumen de ventas de la jornada'));
});
