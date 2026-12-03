import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test';
import { clearObservedPdf, extractPdfKitContent, observeNativePdfBlobs, readActualOpenedPdf } from '../fixtures/pdf-observer';

// Run only inside the official ephemeral runner, using artifacts matching its source identity.
// No SQL writes, auth injection, response mocks, operational sessions or fixture resets.
type Product = { id: string; code: string; name: string; salePrice: string | number };
type Item = { productId: string; quantity: string | number; unitPrice: string | number; totalPrice: string | number };
type Order = {
  id: string; number: string; status: string; revision: number; notes: string;
  subtotal: string | number; manualCharge: string | number; discount: string | number;
  deliveryFee: string | number; items: Item[];
};
type Sale = Omit<Order, 'revision'> & {
  total: string | number;
  payments: Array<{ paymentMethodId: string; amount: string | number; receivedAmount: string | number; changeAmount: string | number }>;
};
type Line = { code: string; quantity: number; unitPrice: number; totalPrice: number };
type Financials = { products: number; charge: number; discount: number; total: number };
type Session = { catalog: Product[]; cashMethodId: string; get: <T>(endpoint: string) => Promise<T> };
type RunSnapshot = {
  sourceRoot: string; branch: string; dirtyBuild: boolean;
  runId: string; project: string; head: string; ports: { api: number; web: number; db: number };
  operationalResourcesMounted: boolean; realSessionsMounted: boolean; externalProvidersEnabled: boolean;
};

const forbiddenPorts = new Set(['3301', '4300', '55451', '5432', '55432', '55433']);
const browserFailures = new WeakMap<Page, string[]>();
const priceInput = (amount: number) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(amount);
const money = (amount: number) => `COP ${priceInput(amount)}`;
const desiredTotalInput = (page: Page) => page.getByRole('textbox', { name: 'Total final deseado', exact: true });

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; use the official ephemeral E2E environment.`);
  return value;
}

async function readJson<T>(file: string): Promise<T> {
  // Paths come exclusively from the official local runner, never from API/browser input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

async function assertIsolatedRuntime(request: APIRequestContext, baseURL: string | undefined) {
  expect(process.env.EPHEMERAL_TEST_MODE).toBe('true');
  const runId = requiredEnv('EPHEMERAL_TEST_RUN_ID');
  expect(runId).toMatch(/^[a-z0-9-]{8,64}$/);
  expect(requiredEnv('COMPOSE_PROJECT_NAME')).toBe(`inventory-e2e-${runId}`);

  // Reuse the repository's guard without opening a database connection or changing data.
  const guard = JSON.parse(execFileSync(process.execPath, ['infra/testing/db-guard.mjs'], { encoding: 'utf8' })) as {
    status: string; host: string; port: string;
  };
  expect(guard.status).toBe('PASS');
  expect(guard.host).toBe('127.0.0.1');
  expect(forbiddenPorts.has(guard.port)).toBe(false);

  const snapshot = await readJson<RunSnapshot>(path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'), 'snapshot.json'));
  expect(snapshot.runId).toBe(runId);
  expect(snapshot.project).toBe(`inventory-e2e-${runId}`);
  expect(snapshot.ports.db).toBe(Number(guard.port));
  expect(snapshot.operationalResourcesMounted).toBe(false);
  expect(snapshot.realSessionsMounted).toBe(false);
  expect(snapshot.externalProvidersEnabled).toBe(false);
  expect(execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim()).toBe(snapshot.branch);
  expect(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(snapshot.head);
  expect(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()).toBe(snapshot.sourceRoot);
  expect(typeof snapshot.branch).toBe('string');
  expect(typeof snapshot.dirtyBuild).toBe('boolean');
  expect(Boolean(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim())).toBe(snapshot.dirtyBuild);

  const api = new URL(requiredEnv('EPHEMERAL_API_BASE_URL'));
  const web = new URL(requiredEnv('EPHEMERAL_WEB_BASE_URL'));
  for (const [url, port] of [[api, snapshot.ports.api], [web, snapshot.ports.web]] as const) {
    expect(url.protocol).toBe('http:');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe(String(port));
    expect(forbiddenPorts.has(url.port)).toBe(false);
    expect(url.pathname).toBe('/');
    expect(url.username + url.password + url.search + url.hash).toBe('');
  }
  expect(baseURL).toBe(web.origin);

  const manifest = await readJson<{ dirtyBuild: boolean; commitSha: string; buildId: string; environment: string }>(
    path.join(process.env.EPHEMERAL_RUN_ROOT ?? '/tmp/inventory-ephemeral', runId, 'release-manifest.json'),
  );
  expect(manifest.dirtyBuild, 'Artifact must match the actual run source clean/dirty state.').toBe(snapshot.dirtyBuild);
  expect(manifest.environment).toBe('test');
  expect(manifest.commitSha).toBe(snapshot.head);
  // Check the web proxy too: a loopback web server must not forward mutations to owner API.
  for (const url of [`${api.origin}/version`, `${web.origin}/version`, `${web.origin}/api/version`]) {
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status(), 'Runtime identity endpoint must not redirect.').toBe(200);
    const version = await response.json() as { commitSha: string; buildId: string; environment: string };
    expect(version.commitSha).toBe(manifest.commitSha);
    expect(version.buildId).toBe(manifest.buildId);
    expect(version.environment).toBe('test');
  }
}

test.describe('POS global adjustments - real isolated browser/API regression', () => {
  test.describe.configure({ mode: 'default', timeout: 90_000 });

  test.beforeEach(async ({ page, request, baseURL }, testInfo) => {
    expect(testInfo.project.name).toBe('desktop');
    expect(testInfo.config.workers).toBe(1);
    await assertIsolatedRuntime(request, baseURL);
    await observeNativePdfBlobs(page);
    const failures: string[] = [];
    browserFailures.set(page, failures);
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 500) failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    // This is an outbound safety gate, not a response mock. All permitted requests hit real servers.
    const origins = new Set([requiredEnv('EPHEMERAL_WEB_BASE_URL'), requiredEnv('EPHEMERAL_API_BASE_URL')]);
    await page.context().route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (origins.has(url.origin) && !forbiddenPorts.has(url.port)) return route.continue();
      failures.push(`Blocked request outside this ephemeral run: ${url.origin}`);
      await route.abort('blockedbyclient');
    });
  });

  test.afterEach(async ({ page }) => {
    expect(browserFailures.get(page) ?? []).toEqual([]);
  });

  test('35,000 -> 68,000 persists a 33,000 charge without rewriting unit prices, then charges and prints 68,000', async ({ page }) => {
    const session = await startPos(page);
    const lines: Line[] = [
      { code: 'HAMB-2X1', quantity: 1, unitPrice: 20_000, totalPrice: 20_000 },
      { code: 'CC-ORG-400', quantity: 1, unitPrice: 15_000, totalPrice: 15_000 },
    ];
    const financials = { products: 35_000, charge: 33_000, discount: 0, total: 68_000 };
    await fillCart(page, session, lines);
    await expectBreakdown(page, { products: 35_000, charge: 0, discount: 0, total: 35_000 });
    await desiredTotalInput(page).fill('68000');
    await expectBreakdown(page, financials);
    await expectCartPrices(page, session, lines);
    const order = await saveAndReload(page, session, lines, financials);
    await checkoutAndReceipt(page, session, order, lines, financials, 70_000, 2_000);
  });

  test('68,000 -> 60,000 persists an 8,000 discount without reducing unit prices or applying it twice at checkout', async ({ page }) => {
    const session = await startPos(page);
    const lines: Line[] = [
      { code: 'HAMB-2X1', quantity: 2, unitPrice: 20_000, totalPrice: 40_000 },
      { code: 'CC-ORG-400', quantity: 2, unitPrice: 14_000, totalPrice: 28_000 },
    ];
    const financials = { products: 68_000, charge: 0, discount: 8_000, total: 60_000 };
    await fillCart(page, session, lines);
    await expectBreakdown(page, { products: 68_000, charge: 0, discount: 0, total: 68_000 });
    await desiredTotalInput(page).fill('60000');
    await expectBreakdown(page, financials);
    await expectCartPrices(page, session, lines);
    const order = await saveAndReload(page, session, lines, financials);
    await checkoutAndReceipt(page, session, order, lines, financials, 60_000, 0);
  });

  for (const scenario of [
    { name: 'charge', price: 35_000, desired: 68_000, charge: 33_000, discount: 0 },
    { name: 'discount', price: 68_000, desired: 60_000, charge: 0, discount: 8_000 },
  ]) {
    test(`Restablecer clears a persisted ${scenario.name} and keeps it cleared after save/reload`, async ({ page }) => {
      const session = await startPos(page);
      const lines = [{ code: 'HAMB-2X1', quantity: 1, unitPrice: scenario.price, totalPrice: scenario.price }];
      await fillCart(page, session, lines);
      await desiredTotalInput(page).fill(String(scenario.desired));
      const order = await saveAndReload(page, session, lines, {
        products: scenario.price, charge: scenario.charge, discount: scenario.discount, total: scenario.desired,
      });
      await page.getByRole('button', { name: 'Restablecer', exact: true }).click();
      await expect(desiredTotalInput(page)).toHaveValue('');
      const cleared = { products: scenario.price, charge: 0, discount: 0, total: scenario.price };
      await expectBreakdown(page, cleared);
      const saved = await saveAndReload(page, session, lines, cleared, order);
      expect(saved.id).toBe(order.id);
      expect(saved.revision).toBeGreaterThan(order.revision);
      await expect(page.getByRole('button', { name: 'Restablecer', exact: true })).toHaveCount(0);
    });
  }

  test('cent adjustment survives save/reload and cash checkout returns exactly 1.25 change in the receipt', async ({ page }) => {
    const session = await startPos(page);
    const lines = [{ code: 'HAMB-2X1', quantity: 1, unitPrice: 35_000.25, totalPrice: 35_000.25 }];
    const financials = { products: 35_000.25, charge: 0.5, discount: 0, total: 35_000.75 };
    await fillCart(page, session, lines);
    await desiredTotalInput(page).fill('35000,75');
    await expectBreakdown(page, financials);
    const order = await saveAndReload(page, session, lines, financials);
    await checkoutAndReceipt(page, session, order, lines, financials, 35_002, 1.25);
  });
});

async function startPos(page: Page): Promise<Session> {
  expect(requiredEnv('EPHEMERAL_ADMIN_EMAIL')).toBe('admin.e2e@invalid.local');
  await page.goto('/login');
  await page.getByTestId('login-email').fill(requiredEnv('EPHEMERAL_ADMIN_EMAIL'));
  await page.getByTestId('login-password').fill(requiredEnv('EPHEMERAL_ADMIN_PASSWORD'));
  const loginResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/auth/login') && response.request().method() === 'POST',
  );
  await page.getByTestId('login-submit').click();
  const response = await loginResponse;
  expect(response.status()).toBe(201);
  const { accessToken } = await response.json() as { accessToken?: string };
  if (!accessToken) throw new Error('Real seeded-account login did not return an access token.');
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
  const get = async <T>(endpoint: string): Promise<T> => {
    if (!endpoint.startsWith('/') || endpoint.startsWith('//')) throw new Error('Only relative API paths are allowed.');
    const result = await page.request.get(`${requiredEnv('EPHEMERAL_API_BASE_URL')}${endpoint}`, {
      headers: { Authorization: `Bearer ${accessToken}` }, maxRedirects: 0,
    });
    expect(result.status(), `Authenticated GET ${endpoint}`).toBe(200);
    return result.json() as Promise<T>;
  };
  const cash = await get<{ id: string; status: string } | null>('/cash-register/current');
  expect(cash?.id, 'The synthetic seed must supply an open cash session; never open an owner session.').toBeTruthy();
  expect(cash?.status).toBe('OPEN');
  const catalog = await get<Product[]>('/products/sellable');
  const methods = await get<Array<{ id: string; code: string }>>('/payment-methods');
  const cashMethod = methods.find((method) => method.code === 'cash');
  if (!cashMethod) throw new Error('Seeded cash payment method is missing.');
  await page.goto('/pos');
  await expect(page.getByTestId('pos-page')).toBeVisible();
  await page.getByTestId('pos-delivery-mode').selectOption('COUNTER');
  await page.getByTestId('pos-order-metadata-panel').locator('textarea').fill(`Synthetic POS global adjustment ${requiredEnv('EPHEMERAL_TEST_RUN_ID')}`);
  return { catalog, cashMethodId: cashMethod.id, get };
}

function productFor(session: Session, code: string) {
  const product = session.catalog.find((item) => item.code === code);
  if (!product) throw new Error(`Seeded catalog product ${code} is missing.`);
  return product;
}

async function fillCart(page: Page, session: Session, lines: Line[]) {
  for (const line of lines) {
    const product = productFor(session, line.code);
    await page.getByTestId('pos-search').fill(line.code);
    const button = page.getByTestId(`pos-product-${line.code.toLowerCase()}`);
    for (let quantity = 0; quantity < line.quantity; quantity += 1) await button.click();
    const input = page.getByRole('textbox', { name: `Precio de ${product.name}`, exact: true });
    await input.fill(priceInput(line.unitPrice));
    await input.blur();
  }
  await expectCartPrices(page, session, lines);
}

async function expectCartPrices(page: Page, session: Session, lines: Line[]) {
  await expect(page.getByTestId('pos-cart-panel').getByRole('textbox')).toHaveCount(lines.length);
  for (const line of lines) {
    await expect(page.getByRole('textbox', { name: `Precio de ${productFor(session, line.code).name}`, exact: true }))
      .toHaveValue(priceInput(line.unitPrice));
    await expect(page.getByTestId(`pos-cart-qty-${line.code.toLowerCase()}`)).toHaveText(String(line.quantity));
  }
}

async function expectBreakdown(page: Page, values: Financials) {
  const breakdown = page.getByTestId('pos-financial-breakdown');
  for (const [label, value] of [['Productos', values.products], ['Cargo', values.charge], ['Descuento', values.discount]] as const) {
    const row = breakdown.locator('p').filter({ has: page.getByText(label, { exact: true }) });
    await expect(row.locator('span').last()).toHaveText(`${label === 'Descuento' ? '-' : ''}${money(value)}`);
  }
  // The current markup has no total test id; anchor to the same financial card.
  const summary = breakdown.locator('..').locator('.grid');
  await expect(summary.locator('div').filter({ has: page.getByText('Total', { exact: true }) }).locator('p').last())
    .toHaveText(money(values.total));
}

function expectSnapshots(items: Item[], session: Session, lines: Line[]) {
  expect(items).toHaveLength(lines.length);
  for (const line of lines) {
    const item = items.find((entry) => entry.productId === productFor(session, line.code).id);
    expect(item, `Persisted ${line.code} snapshot`).toBeDefined();
    expect(Number(item!.quantity)).toBe(line.quantity);
    expect(Number(item!.unitPrice)).toBe(line.unitPrice);
    expect(Number(item!.totalPrice)).toBe(line.totalPrice);
  }
}

function expectOrder(order: Order, session: Session, lines: Line[], values: Financials) {
  expectSnapshots(order.items, session, lines);
  expect(Number(order.subtotal)).toBe(values.total);
  expect(Number(order.manualCharge)).toBe(values.charge);
  expect(Number(order.discount)).toBe(values.discount);
  expect(Number(order.deliveryFee)).toBe(0);
  expect(order.status).toBe('OPEN');
}

function isResponse(response: Response, method: string, endpoint: string) {
  return response.request().method() === method &&
    new URL(response.url()).pathname.replace(/^\/api(?=\/)/, '') === endpoint;
}

async function saveAndReload(page: Page, session: Session, lines: Line[], values: Financials, existing?: Order) {
  const savedResponse = page.waitForResponse((response) =>
    existing ? isResponse(response, 'PUT', `/orders/${existing.id}/items`) : isResponse(response, 'POST', '/orders'),
  );
  await expect(page.getByTestId('pos-delivery-save')).toBeEnabled();
  await page.getByTestId('pos-delivery-save').click();
  const response = await savedResponse;
  expect(response.status()).toBe(existing ? 200 : 201);
  const saved = await response.json() as Order;
  // Creation can be followed by a real adjustment PUT. Workspace clears only on full success.
  await expect(page.getByTestId('pos-cart-panel').getByRole('textbox')).toHaveCount(0);
  const order = await session.get<Order>(`/orders/${saved.id}`);
  expectOrder(order, session, lines, values);
  expect(order.notes).toContain(`Synthetic POS global adjustment ${requiredEnv('EPHEMERAL_TEST_RUN_ID')}`);
  await page.reload();
  const card = page.getByTestId(`order-card-${order.number.toLowerCase()}`);
  await expect(card).toBeVisible();
  await expect(card).toContainText(money(values.total));
  await card.click();
  await expectCartPrices(page, session, lines);
  await expectBreakdown(page, values);
  await expect(desiredTotalInput(page)).toHaveValue(values.charge || values.discount ? priceInput(values.total) : '');
  return order;
}

async function checkoutAndReceipt(
  page: Page, session: Session, order: Order, lines: Line[], values: Financials, received: number, change: number,
) {
  const payment = page.getByTestId('pos-payment-panel');
  await payment.getByRole('combobox').selectOption(session.cashMethodId);
  await expect(payment.getByRole('textbox').nth(0)).toHaveValue(priceInput(values.total));
  await payment.getByRole('textbox').nth(1).fill(priceInput(received));
  await expect(payment.getByText('Cambio', { exact: true }).locator('..').locator('p').last()).toHaveText(money(change));
  await expect(page.getByTestId('pos-checkout-order')).toBeEnabled();
  await page.getByTestId('pos-checkout-order').click();
  const dialog = page.getByRole('dialog', { name: 'Cobrar y cerrar', exact: true });
  await expect(dialog).toContainText(money(values.total));
  const checkoutResponse = page.waitForResponse((response) => isResponse(response, 'POST', `/orders/${order.id}/checkout`));
  await dialog.getByRole('button', { name: 'S\u00ed, cobrar y cerrar', exact: true }).click();
  const response = await checkoutResponse;
  expect(response.status()).toBe(201);
  const result = await response.json() as { order: Order; sale: Sale };
  expect(result.order.id).toBe(order.id);
  expect(result.order.status).toBe('PAID');
  const sale = await session.get<Sale>(`/sales/${result.sale.id}`);
  expect(sale.status).toBe('PAID');
  expectSnapshots(sale.items, session, lines);
  expect(Number(sale.subtotal)).toBe(values.products + values.charge);
  expect(Number(sale.manualCharge)).toBe(values.charge);
  expect(Number(sale.discount)).toBe(values.discount);
  expect(Number(sale.total)).toBe(values.total);
  expect(sale.payments).toHaveLength(1);
  const paid = sale.payments[0]!;
  expect(paid.paymentMethodId).toBe(session.cashMethodId);
  expect(Number(paid.amount)).toBe(values.total);
  expect(Number(paid.receivedAmount)).toBe(received);
  expect(Number(paid.changeAmount)).toBe(change);
  expect((await session.get<Order>(`/orders/${order.id}`)).status).toBe('PAID');

  const receipt = page.getByTestId('pos-last-receipt-panel');
  await expect(receipt).toBeVisible();
  await expect(receipt).toContainText(money(values.total));
  const popupPromise = page.waitForEvent('popup');
  const pdfResponse = page.waitForResponse(response => isResponse(response, 'GET', `/sales/${sale.id}/receipt-pdf`));
  await clearObservedPdf(page);
  await receipt.getByRole('button', { name: 'Imprimir', exact: true }).click();
  const popup = await popupPromise;
  try {
    const rendered = await pdfResponse;
    expect(rendered.status()).toBe(200);
    expect(rendered.headers()['content-type']).toContain('application/pdf');
    const bytes = await readActualOpenedPdf(page);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    const { text } = extractPdfKitContent(bytes);
    const compact = text.replace(/\s+/g, '');
    for (const line of lines) {
      expect(text).toContain(productFor(session, line.code).name);
      expect(compact).toContain(priceInput(line.totalPrice));
      if (line.quantity > 1) expect(compact).toContain(`${priceInput(line.unitPrice)}c/u`);
    }
    const expectReceiptRow = (label: string, value: number) => {
      expect(compact).toContain(`${label.replace(/\s+/g, '')}${value < 0 ? '-' : ''}$${priceInput(Math.abs(value))}`);
    };
    expectReceiptRow('TOTAL', values.total);
    expectReceiptRow('Subtotal productos', values.products);
    if (values.charge) expectReceiptRow('Recargo manual', values.charge);
    else expect(text).not.toContain('Recargo manual');
    if (values.discount) expectReceiptRow('Descuento', -values.discount);
    else expect(text).not.toContain('Descuento');
    if (change) {
      expectReceiptRow('Recibido', received);
      expectReceiptRow('Cambio', change);
    }
    expect(text).toContain('902083395');
    expect(text).toContain('2x1bugerco@gmail.com');
    expect(compact).toContain('Cra22#8ASUR-04Local3');
    expect(text).toContain('3146465414');
    expect(bytes.toString('latin1')).toContain('/Subtype /Image');
  } finally {
    await popup.close();
  }
  // Custom sale prices and global adjustments must never rewrite the seeded catalog.
  const catalog = await session.get<Product[]>('/products/sellable');
  for (const line of lines) {
    expect(catalog.find((product) => product.code === line.code)?.salePrice).toBe(productFor(session, line.code).salePrice);
  }
  // PAID leaves the editable authority but stays selectable for service only.
  expect((await session.get<Order[]>('/orders?activeOnly=true')).some(entry => entry.id === order.id)).toBe(false);
  const paidCard = page.getByTestId(`order-card-${order.number.toLowerCase()}`);
  await expect(paidCard).toContainText('Pagada');
  const selectedResponse = page.waitForResponse(response => isResponse(response, 'GET', `/orders/${order.id}`));
  await paidCard.click();
  const selected = await selectedResponse;
  expect(selected.status()).toBe(200);
  const selectedOrder = await selected.json() as Order;
  expect(selectedOrder).toMatchObject({ id: order.id, number: order.number, status: 'PAID' });
  expectSnapshots(selectedOrder.items, session, lines);
  expect(Number(selectedOrder.subtotal)).toBe(values.total);
  expect(Number(selectedOrder.manualCharge)).toBe(values.charge);
  expect(Number(selectedOrder.discount)).toBe(values.discount);
  const details = page.getByTestId('pos-paid-order-details');
  await expect(details.getByRole('heading', { level: 2 })).toHaveText('Mostrador');
  await expect(details).not.toContainText(order.number);
  await expect(details).toContainText(money(values.total));
  for (const line of lines) {
    await expect(details.getByText(`${line.quantity} ${productFor(session, line.code).name}`, { exact: true })).toBeVisible();
  }
  await expect(details).toContainText('Solo lectura');
  await expect(details.locator('input')).toHaveCount(0);
  await expect(page.getByTestId('pos-delivery-save')).toHaveCount(0);
  await expect(page.getByTestId('pos-checkout-order')).toHaveCount(0);
  const afterInspection = await session.get<Sale>(`/sales/${sale.id}`);
  expect(afterInspection.id).toBe(sale.id);
  expect(afterInspection.status).toBe('PAID');
  expect(afterInspection.payments).toEqual(sale.payments);
  expectSnapshots(afterInspection.items, session, lines);
  expect(Number(afterInspection.total)).toBe(values.total);
  expect(Number(afterInspection.manualCharge)).toBe(values.charge);
  expect(Number(afterInspection.discount)).toBe(values.discount);
  expect((await session.get<Order>(`/orders/${order.id}`)).status).toBe('PAID');
}
