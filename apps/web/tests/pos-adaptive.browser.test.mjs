import { after, before, test } from 'node:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

const port = process.env.POS_ADAPTIVE_TEST_PORT;
if (port && (!/^\d+$/.test(port) || Number(port) === 3301 || Number(port) > 65535)) {
  throw new Error('Use a dedicated loopback test port, never 3301');
}
const origin = `http://127.0.0.1:${port}`;
const captures = process.env.POS_ADAPTIVE_TEST_CAPTURES;
const bounds = (locator) => locator.boundingBox();
const visibleText = (page, text) => page.getByText(text, { exact: true }).filter({ visible: true });
const mobileSalesTrigger = (page) => page.getByTestId('sale-counters-trigger');
async function expectSalesSummary(page) {
  const summary = page.viewportSize().width < 1280
    ? mobileSalesTrigger(page)
    : page.getByTestId('topbar-items-sold');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText(/15\s+unidades/);
}
function posMetric(page, label, desktopValue, mobileValue = desktopValue) {
  if (page.viewportSize().width < 640) {
    const strip = page.locator('dl[aria-label="Resumen operativo del punto de venta"]');
    const term = strip.getByRole('term').filter({ hasText: new RegExp(`^${label}$`) });
    const value = term.locator('..').getByRole('definition');
    return { locator: value, expected: mobileValue };
  }
  return { locator: page.getByRole('paragraph').filter({ hasText: new RegExp(`^${desktopValue}$`) }), expected: desktopValue };
}
const product = {
  id: 'qa-product', code: 'QA01', name: 'Hamburguesa de prueba',
  salePrice: '18000', kind: 'DIRECT_STOCK', currentStock: '12', stockMin: '3',
  category: { id: 'qa-cat', name: 'Hamburguesas' }, isActive: true,
};
const longName = 'Zarzamora maracuyá granizada edición especial 600 ml sin azúcar';
const beverage = { id: 'qa-drinks', name: 'Bebidas' };
const firstTable = {
  id: 'qa-table', label: 'Mesa 1', area: 'Salón', status: 'OCCUPIED', isActive: true,
  capacity: 4, notes: 'Cerca de la ventana',
  orderTickets: [{
    id: 'qa-order', number: '1', type: 'DINE_IN', status: 'OPEN', customerName: 'Cliente de prueba',
    waiterNameSnapshot: 'Mesero de prueba', subtotal: 36000,
    items: [{ id: 'qa-item', quantity: 2, product: { name: product.name } }],
  }],
};
const products = Array.from({ length: 72 }, (_, index) => index === 0 ? product : {
  ...product,
  id: `qa-product-${index + 1}`,
  code: `QA${String(index + 1).padStart(2, '0')}`,
  name: index === 71 ? longName : `Producto de prueba ${index + 1}`,
  category: index >= 60 ? beverage : product.category,
  kind: index === 70 ? 'PREPARED' : product.kind,
  currentStock: index === 69 ? '0' : index === 68 ? '2' : product.currentStock,
});
// Multiple actual sold SKUs, including beverages and additions. The
// global count is the sum of all paid units, never a fixed family list.
const soldProducts = [
  { productId: 'qa-product', productName: 'Hamburguesa de prueba', productCode: 'QA01', quantity: 4 },
  { productId: 'qa-2x1', productName: 'Hamburguesa 2x1', productCode: 'QA02', quantity: 3 },
  { productId: 'qa-double', productName: 'Doble Todo', productCode: 'QA03', quantity: 1 },
  { productId: 'qa-simple', productName: 'Hamburguesa Sencilla', productCode: 'QA04', quantity: 2 },
  { productId: 'qa-family', productName: 'Maxy Family', productCode: 'QA05', quantity: 1 },
  { productId: 'qa-combo', productName: 'Combo #1', productCode: 'QA06', quantity: 1 },
  { productId: 'qa-bacon', productName: 'Adición de Tocineta', productCode: 'QA07', quantity: 1 },
  { productId: 'qa-drink', productName: longName, productCode: 'QA08', quantity: 2 },
];
const fixtures = {
  '/auth/refresh': { accessToken: 'fixture-only' },
  '/auth/me': {
    sub: 'qa', email: 'qa@example.invalid', fullName: 'QA visual', roles: ['cashier'],
    permissions: ['sales.read', 'tables.read', 'reports.read', 'cash.read', 'orders.read'],
  },
  '/reports/operational': { sales: { byProduct: soldProducts, itemsSold: 15 }, operations: { activeOrdersCount: 2, occupiedTablesCount: 1 } },
  '/cash-register/current': { id: 'qa-cash' },
  '/settings/thermal-printer': { enabled: false, paperWidthMm: 80 },
  '/products': products,
  '/tables': [firstTable, { ...firstTable, id: 'qa-unavailable', label: 'Mesa 2', status: 'OUT_OF_SERVICE', isActive: false, orderTickets: [] }],
  '/catalog/availability': [],
  '/catalog/availability/individual': [{ productId: products[70].id, available: false }],
  '/orders/kitchen/queue': { items: [], page: 1, limit: 10000, total: 0, snapshotComplete: true },
};
let browser;

before(async () => { if (port) browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function openPage(t, width, height, path = '/pos', apiOverride) {
  const context = await browser.newContext({
    viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce',
    locale: 'es-CO', timezoneId: 'America/Bogota', hasTouch: width < 1280,
  });
  t.after(() => context.close());
  const unexpectedRequests = [];
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) {
      unexpectedRequests.push(url.origin);
      return route.abort();
    }
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.slice(4);
      if (await apiOverride?.(route, path, req)) return;
      // Never forward an API request, including auth and availability POSTs.
      if (req.method() === 'GET' || ['/auth/refresh', '/catalog/availability', '/catalog/availability/individual'].includes(path)) {
        return route.fulfill({ json: fixtures[path] ?? [] });
      }
      unexpectedRequests.push(`${req.method()} ${path}`);
      return route.abort();
    }
    if (req.method() !== 'GET') return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('response', response => { if (response.status() >= 500) failures.push(response.url()); });
  t.after(() => {
    expect(unexpectedRequests).toEqual([]);
    expect(failures).toEqual([]);
  });
  await page.clock.setFixedTime(new Date('2026-11-27T15:00:00Z'));
  await page.goto(`${origin}${path}`);
  if (path === '/pos') {
    await expect(page.getByTestId('pos-product-qa01')).toBeVisible({ timeout: 30_000 });
    await expectSalesSummary(page);
    const cash = posMetric(page, 'Caja', 'Abierta');
    await expect(cash.locator).toBeVisible();
    await expect(cash.locator).toHaveText(cash.expected);
  }
  return page;
}

async function openPos(t, width, height = 844) {
  return openPage(t, width, height);
}

async function capture(page, name) {
  if (!captures) return;
  await mkdir(captures, { recursive: true });
  await page.screenshot({
    path: join(captures, `${name}.png`), animations: 'disabled',
    style: 'nextjs-portal { display: none !important; }',
  });
}

test('mobile menu is in the header and moves keyboard focus into and out of the drawer', { skip: !port }, async (t) => {
  const page = await openPos(t, 390);
  const open = page.getByRole('button', { name: /menú de navegación/i });
  const close = page.getByRole('button', { name: 'Cerrar panel de navegación' });
  await expect(open).toHaveCount(1);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Abrir menú de navegación' })).toBeVisible();
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(close).toBeFocused();
  await expect(open).toHaveCount(1);
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  expect(await open.evaluate(node => node.closest('[inert]') !== null)).toBe(true);
  await expect(page.getByRole('dialog', { name: 'Panel de navegación' })).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await expect(page.getByTestId('nav-pos')).toHaveAttribute('aria-current', 'page');
  const newOrder = page.getByRole('button', { name: 'Nueva comanda' });
  expect(await newOrder.evaluate(node => node.closest('[inert]') !== null)).toBe(true);
  await page.locator('main button').filter({ hasText: /^Nueva comanda$/ }).evaluate((button) => button.focus());
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await newOrder.focus();
  await expect(newOrder).toBeFocused();
  await open.click();
  await expect(close).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(close).toBeHidden();
  await newOrder.focus();
  await expect(newOrder).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(open).toHaveAttribute('aria-expanded', 'false');
});

test('360×800 Mesas shares the shell and shows a complete occupied table with direct touch actions', { skip: !port }, async (t) => {
  const page = await openPage(t, 360, 800, '/tables');
  const menu = page.getByRole('button', { name: /menú de navegación/i });
  await expect(menu).toHaveCount(1);
  await expect(page.getByRole('banner').getByRole('button', { name: /menú de navegación/i })).toBeVisible();
  await expectSalesSummary(page);
  const card = page.getByTestId('table-card-mesa-1');
  await expect(card).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  const edit = card.getByRole('button', { name: 'Editar mesa Mesa 1' });
  const resume = card.getByRole('link', { name: 'Retomar comanda de Mesa 1' });
  for (const action of [edit, resume]) {
    const target = await bounds(action);
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
  }
  await expect(resume).toHaveAttribute('href', '/pos?tableId=qa-table');
  await expect(page.getByTestId('table-card-mesa-2').getByRole('button', { name: 'Abrir comanda' })).toBeDisabled();
  await capture(page, '360x800-mesas');
  await edit.tap();
  await expect(page.getByRole('heading', { name: 'Editar Mesa 1' })).toBeVisible();
  await expect(page.locator('#table-editor input').first()).toBeFocused();
});

for (const width of [360, 390, 1024]) {
  test(`${width}px POS puts the metrics side by side and keeps the search above the fold`, { skip: !port }, async (t) => {
    const page = await openPos(t, width, width === 360 ? 800 : width === 390 ? 844 : 768);
    const cashMetric = posMetric(page, 'Caja', 'Abierta');
    const orderMetric = posMetric(page, 'Comandas', '2 abiertas', '2');
    await expect(cashMetric.locator).toHaveText(cashMetric.expected);
    await expect(orderMetric.locator).toHaveText(orderMetric.expected);
    const cash = await bounds(cashMetric.locator);
    const orders = await bounds(orderMetric.locator);
    const search = await bounds(page.getByTestId('pos-search'));
    expect(Math.abs(cash.y - orders.y)).toBeLessThan(2);
    if (width === 1024) {
      const tables = await bounds(visibleText(page, 'Mesas ocupadas'));
      const cashLabel = await bounds(visibleText(page, 'Caja'));
      expect(Math.abs(cashLabel.y - tables.y)).toBeLessThan(2);
    }
    expect(search.y + search.height).toBeLessThan(page.viewportSize().height);
    const product = await bounds(page.getByTestId('pos-product-qa01'));
    expect(product.y + 44).toBeLessThanOrEqual(page.viewportSize().height);
  });
}

test('320px POS can jump to the draft and edit quantities without clipping', { skip: !port }, async (t) => {
  const page = await openPos(t, 320);
  await page.getByTestId('pos-product-qa01').click();
  await page.getByRole('button', { name: /Ver carrito/ }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo pedido' })).toBeFocused();
  const increase = page.getByRole('button', { name: 'Aumentar cantidad de Hamburguesa de prueba' });
  await increase.click();
  await expect(page.getByTestId('pos-cart-qty-qa01')).toHaveText('2');
  const size = await bounds(increase);
  expect(size.width).toBeGreaterThanOrEqual(44);
  expect(size.height).toBeGreaterThanOrEqual(44);
  const price = await bounds(page.getByRole('textbox', { name: 'Precio de Hamburguesa de prueba' }));
  const cart = await bounds(page.getByTestId('pos-cart-panel'));
  expect(price.x + price.width).toBeLessThanOrEqual(cart.x + cart.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('1280px POS keeps the persistent sidebar and side-by-side workspaces', { skip: !port }, async (t) => {
  const page = await openPos(t, 1280, 900);
  const soldRegion = page.getByRole('region', { name: 'Productos vendidos' });
  await expect(soldRegion).toBeVisible();
  await expect(soldRegion).toHaveAttribute('tabindex', '0');
  await soldRegion.focus();
  await expect(soldRegion).toBeFocused();
  const catalog = await bounds(page.getByRole('heading', { name: 'Carta' }));
  const draft = await bounds(page.getByRole('heading', { name: 'Nuevo pedido' }));
  expect(draft.x).toBeGreaterThan(catalog.x + catalog.width);
  await expect(page.getByTestId('nav-tables')).toBeVisible();
  await expect(page.getByRole('button', { name: /Ver carrito/ })).toHaveCount(0);
});

test('a 360px POS keeps all sales categories accessible without horizontal scroll', { skip: !port }, async (t) => {
  const page = await openPos(t, 360, 800);
  await expectSalesSummary(page);
  const trigger = mobileSalesTrigger(page);
  await trigger.click();
  const details = page.getByRole('dialog', { name: 'Ventas de la jornada' });
  await expect(details).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(details.getByText('15', { exact: true })).toBeVisible();
  const rows = details.locator('[data-testid^="sale-counter-row-"]');
  await expect(rows).toHaveCount(soldProducts.length);
  for (const item of soldProducts) {
    const row = details.getByTestId('sale-counter-row-' + item.productId);
    await expect(row.getByText(item.productName, { exact: true })).toBeVisible();
    await expect(row.locator('.numeric-tabular')).toHaveText(String(item.quantity));
    expect(await row.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(soldProducts.reduce((sum, item) => sum + item.quantity, 0)).toBe(15);
  const overflow = await details.evaluate(node => node.scrollWidth - node.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  const close = details.getByRole('button', { name: 'Cerrar detalle de ventas' });
  await expect(close).toBeFocused();
  await close.click();
  await expect(details).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await expect(details).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(trigger).toBeFocused();
});

const viewports = [
  [320, 568], [320, 800], [360, 800], [375, 812], [390, 844], [412, 915], [414, 896],
  [430, 932], [600, 960], [768, 1024], [820, 1180], [834, 1194],
  [999, 768], [1000, 768], [1024, 768], [1032, 768], [1032, 1376],
  [1180, 820], [1280, 800], [1366, 768], [1440, 900], [1536, 864], [1920, 1080],
];

for (const [width, height] of viewports) {
  test(`72-product POS matrix at ${width}x${height}`, { skip: !port }, async (t) => {
    const page = await openPos(t, width, height);
    const header = page.getByRole('banner');
    const catalog = page.getByRole('heading', { name: 'Carta' });
    const draft = page.getByRole('heading', { name: 'Nuevo pedido' });
    const search = page.getByRole('textbox', { name: 'Buscar productos' });
    const category = page.getByRole('combobox', { name: 'Filtrar productos por categoría' });
    const first = page.getByTestId('pos-product-qa01');
    const cards = page.getByTestId(/^pos-product-qa\d/);
    await expect(cards).toHaveCount(72);
    const categoryMetrics = await category.evaluate((select) => {
      const styles = getComputedStyle(select);
      const text = document.createElement('canvas').getContext('2d');
      text.font = `${styles.fontWeight} ${styles.fontSize} ${styles.fontFamily}`;
      const available = select.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
      return { available, required: text.measureText(select.selectedOptions[0].label).width };
    });
    t.diagnostic(`category label: ${JSON.stringify(categoryMetrics)}`);
    expect(categoryMetrics.available).toBeGreaterThanOrEqual(categoryMetrics.required);
    await capture(page, `${width}x${height}-pos`);
    const headerBox = await bounds(header);
    const searchBox = await bounds(search);
    const firstBox = await bounds(first);
    t.diagnostic(`header height=${headerBox.height}, search y=${searchBox.y}, first product y=${firstBox.y}`);

    if (width < 640) {
      // V5.1 owner-approved header is 70px; preserve the independent search and first-card visibility budgets.
      expect(headerBox.height).toBeLessThanOrEqual(70);
      expect(searchBox.y).toBeLessThanOrEqual(460);
      const newOrder = await bounds(page.getByRole('button', { name: 'Nueva comanda' }));
      const viewCart = await bounds(page.getByRole('button', { name: 'Ver carrito' }));
      expect(Math.abs(newOrder.y - viewCart.y)).toBeLessThan(2);
      expect(viewCart.height).toBeGreaterThanOrEqual(44);
    }
    expect(searchBox.height).toBeGreaterThanOrEqual(44);
    expect(firstBox.y + 44).toBeLessThanOrEqual(height);
    const firstRow = await cards.evaluateAll(nodes => nodes.filter(node => node.offsetTop === nodes[0].offsetTop).length);
    if (width < 1280) expect(firstRow).toBe(width < 360 ? 1 : 2);
    expect((await bounds(draft)).x > (await bounds(catalog)).x + (await bounds(catalog)).width).toBe(width >= 1000);

    const overflow = async () => page.evaluate(() => [document.documentElement,
      document.querySelector('[data-testid="app-main"]'), document.querySelector('[data-testid="pos-page"]'),
    ].map(node => node.scrollWidth - node.clientWidth));
    expect(await overflow()).toEqual([0, 0, 0]);
    await category.selectOption(beverage.id);
    await expect(cards).toHaveCount(12);
    await expect(page.getByTestId('pos-product-qa70')).toBeDisabled();
    await expect(page.getByTestId('pos-product-qa71')).toBeDisabled();
    await expect(page.getByTestId('pos-product-qa69')).toContainText('Stock bajo');
    await search.fill('QA72');
    await expect(cards).toHaveCount(1);
    const longProduct = page.getByTestId('pos-product-qa72');
    const name = longProduct.getByText(longName, { exact: true });
    await expect(name).toBeVisible();
    if (width < 1280) {
      expect(await name.evaluate(node => ({
        x: node.scrollWidth - node.clientWidth,
        y: node.scrollHeight - node.clientHeight,
      }))).toEqual({ x: 0, y: 0 });
      await longProduct.click();
      const cart = page.getByRole('button', { name: 'Ver carrito (1)' });
      expect((await bounds(cart)).height).toBeGreaterThanOrEqual(44);
      await cart.click();
      await expect(draft).toBeFocused();
      await expect(page.getByTestId('pos-cart-qty-qa72')).toHaveText('1');
    }
    expect(await overflow()).toEqual([0, 0, 0]);
  });
}

for (const [path, heading] of [['/tables', 'Mesas'], ['/cocina', 'Cocina']]) {
  for (const [width, height] of [[390, 844], [1032, 768], [1440, 900]]) {
    test(`${heading} visual guard at ${width}x${height}`, { skip: !port }, async (t) => {
      const page = await openPage(t, width, height, path);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      if (path === '/tables') await expectSalesSummary(page);
      else await expect(page.getByTestId('kitchen-pending-count')).toHaveText('0');
      await capture(page, `${width}x${height}-${path.slice(1)}`);
    });
  }
}


test('owner desktop jornada has five permanent counters and no sales drawer', { skip: !port }, async (t) => {
  const page = await openPos(t, 1440, 900);
  await expectSalesSummary(page);
  const total = page.getByTestId('topbar-items-sold');
  await expect(total).not.toHaveAttribute('aria-haspopup', 'dialog');
  for (const family of ['2X1', 'Doble todo', 'Sencilla', 'Maxy Family', 'Combo 1']) {
    await expect(page.getByTestId('sale-counter-family-' + family)).toBeVisible();
  }
  await total.click();
  await expect(page.getByRole('dialog', { name: 'Ventas de la jornada' })).toHaveCount(0);
  await expect(mobileSalesTrigger(page)).toBeHidden();
});

test('owner mobile jornada closes when switching to desktop and navigation scroll remains functional', { skip: !port }, async (t) => {
  const page = await openPos(t, 390, 600);
  await mobileSalesTrigger(page).click();
  const details = page.getByRole('dialog', { name: 'Ventas de la jornada' });
  await expect(details).toBeVisible();
  const panel = await details.boundingBox();
  expect(Math.abs(panel.y + panel.height - 600)).toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(details).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 600 });
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
  const nav = page.locator('#primary-navigation');
  await expect(nav).toBeVisible();
  expect(await nav.evaluate(n => getComputedStyle(n).scrollbarWidth)).toBe('none');
  const scroll = await nav.evaluate(n => { n.scrollTop = n.scrollHeight; return { top: n.scrollTop, height: n.scrollHeight, client: n.clientHeight }; });
  expect(scroll.height).toBeGreaterThan(scroll.client);
  expect(scroll.top).toBeGreaterThan(0);
});


test('checkout unlocks the next comanda on the first click while operational reads are still blocked', { skip: !port }, async (t) => {
  const paymentMethod = { id: 'qa-cash-payment', code: 'cash', name: 'Efectivo', isActive: true };
  const makeOrder = (id, number) => ({
    id, number, revision: 1, status: 'PAYMENT_PENDING', type: 'TAKEAWAY', table: null, tableId: null,
    customerName: 'Cliente ' + number, customerPhone: null, deliveryFee: 0, deliveryReference: null,
    deliveryDistanceKm: null, deliveryZoneLabel: null, notes: null, subtotal: 18000, manualCharge: 0,
    discount: 0, updatedAt: '2026-11-27T14:00:00Z',
    items: [{ productId: product.id, quantity: 1, unitPrice: 18000, totalPrice: 18000, notes: null, product }],
  });
  const a = makeOrder('qa-a', 'QA-A');
  const b = makeOrder('qa-b', 'QA-B');
  let checkoutWrites = 0;
  let checkedOut = false;
  let started;
  const checkoutStarted = new Promise(resolve => { started = resolve; });
  let confirm;
  const confirmation = new Promise(resolve => { confirm = resolve; });
  let release;
  const refreshBarrier = new Promise(resolve => { release = resolve; });
  let waitingReads = 0;
  const page = await openPage(t, 1440, 1000, '/pos', async (route, path, req) => {
    const method = req.method();
    let response;
    if (method === 'GET' && path === '/payment-methods') response = [paymentMethod];
    else if (method === 'GET' && path === '/orders') {
      if (checkedOut) { waitingReads++; await refreshBarrier; }
      response = checkedOut ? [b] : [a, b];
    } else if (method === 'PATCH' && path === '/orders/qa-a') response = { ...a, revision: 2 };
    else if (method === 'PUT' && path === '/orders/qa-a/items') response = { ...a, revision: 3 };
    else if (method === 'POST' && path === '/orders/qa-a/checkout') {
      checkoutWrites++;
      started();
      await confirmation;
      checkedOut = true;
      response = { order: { ...a, status: 'PAID', revision: 4 }, sale: {
        id: 'qa-sale', number: 'QA-SALE', status: 'PAID', createdById: 'qa', soldAt: a.updatedAt,
        channel: 'PARA_LLEVAR', subtotal: 18000, discount: 0, total: 18000,
        items: a.items, payments: [{ paymentMethod, amount: 18000, receivedAmount: 18000, changeAmount: 0 }],
      } };
    } else return false;
    await route.fulfill({ json: response });
    return true;
  });
  try {
    const cardA = page.getByTestId('order-card-qa-a');
    const cardB = page.getByTestId('order-card-qa-b');
    await cardA.click();
    await page.getByTestId('pos-checkout-order').click();
    await page.getByRole('button', { name: 'Sí, cobrar y cerrar' }).click();
    await checkoutStarted;
    await expect(cardB).toBeDisabled();
    await expect(cardA).toHaveCount(1);
    const confirmationReleasedAt = performance.now();
    confirm();
    await expect.poll(() => waitingReads, { timeout: 1500 }).toBeGreaterThan(0);
    // The request is still outstanding, so Playwright cannot silently wait for it to finish.
    await expect(cardB).toBeEnabled({ timeout: 1500 });
    await expect(cardA).toHaveCount(0, { timeout: 1500 });
    await cardB.click({ timeout: 1500 });
    await expect(page.locator('#pos-draft-heading')).toHaveText('Editar pedido');
    t.diagnostic('Confirmation to next selection (loopback): ' + Math.round(performance.now() - confirmationReleasedAt) + ' ms');
    await expect(page.getByTestId('pos-checkout-order')).toBeEnabled();
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orders' &&
      response.request().method() === 'GET');
    release();
    await refreshed;
    await expect(cardB).toHaveClass(/border-brand-400/);
    expect(checkoutWrites).toBe(1);
  } finally {
    confirm();
    release();
  }
});
