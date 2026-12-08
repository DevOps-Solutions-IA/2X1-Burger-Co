import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Locator, type Page, type Response } from '@playwright/test';
import { clearObservedPdf, extractPdfKitContent, observeNativePdfBlobs, readActualOpenedPdf } from '../fixtures/pdf-observer';

// Only the official ephemeral runner may execute these real API/UI mutations.
// No SQL, JWT injection, response mocks, physical printer or operational server.
type Money = string | number;
type Product = { id: string; code: string; name: string; salePrice: Money };
type Item = { productId: string; quantity: Money; unitPrice: Money; totalPrice: Money };
type Order = {
  id: string; number: string; status: string; revision: number; cashSessionId: string;
  subtotal: Money; manualCharge: Money; discount: Money; deliveryFee: Money; items: Item[];
};
type Sale = {
  id: string; number: string; status: string; total: Money; manualCharge: Money; items: Item[];
  orderTicketId: string | null; orderTicket: Order | null; conversion: unknown;
  payments: Array<{ id: string; amount: Money; paymentMethodId: string }>;
};
type Cash = {
  id: string; status: string;
  movements: Array<{ id: string; amount: Money; referenceType: string; referenceId: string }>;
};
type Thermal = {
  enabled: boolean; paperWidthMm: 58 | 80; mode: 'browser';
  status: 'DRIVER_NOT_VERIFIED'; printerName?: string;
};
type RunSnapshot = {
  sourceRoot: string; branch: string; dirtyBuild: boolean;
  runId: string; project: string; head: string; ports: { api: number; web: number; db: number };
  operationalResourcesMounted: boolean; realSessionsMounted: boolean; externalProvidersEnabled: boolean;
};
type Session = {
  cashSessionId?: string;
  get: <T>(endpoint: string) => Promise<T>;
  send: (method: 'GET' | 'POST' | 'PUT', endpoint: string, data?: unknown) => ReturnType<APIRequestContext['fetch']>;
};

const forbiddenPorts = new Set(['3301', '4300', '55451', '5432', '55432', '55433']);
const browserFailures = new WeakMap<Page, string[]>();
const money = (amount: number) => `COP ${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(amount)}`;
const publicContact = ['902083395', '2x1bugerco@gmail.com', 'Cra 22 # 8A SUR - 04 Local 3', '3146465414'];

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; use the official ephemeral runner.`);
  return value;
}

async function readJson<T>(file: string): Promise<T> {
  // File paths are supplied only by the local runner, never by API/browser input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

async function assertIsolatedRuntime(request: APIRequestContext, baseURL: string | undefined) {
  expect(process.env.EPHEMERAL_TEST_MODE).toBe('true');
  const runId = requiredEnv('EPHEMERAL_TEST_RUN_ID');
  expect(runId).toMatch(/^[a-z0-9-]{8,64}$/);
  expect(requiredEnv('COMPOSE_PROJECT_NAME')).toBe(`inventory-e2e-${runId}`);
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
  expect(execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim())
    .toBe(snapshot.branch);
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
  expect(new Set(Object.values(snapshot.ports)).size).toBe(3);
  expect(baseURL).toBe(web.origin);
  const manifest = await readJson<{ dirtyBuild: boolean; commitSha: string; buildId: string; environment: string }>(
    path.join(process.env.EPHEMERAL_RUN_ROOT ?? '/tmp/inventory-ephemeral', runId, 'release-manifest.json'),
  );
  expect(manifest.dirtyBuild, 'Artifact must match the actual run source clean/dirty state.').toBe(snapshot.dirtyBuild);
  expect(manifest.environment).toBe('test');
  expect(manifest.commitSha).toBe(snapshot.head);
  expect(manifest.buildId).toBeTruthy();
  // The web proxy must identify the same test API before any UI/API mutation.
  for (const url of [`${api.origin}/version`, `${web.origin}/version`, `${web.origin}/api/version`]) {
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    const version = await response.json() as { commitSha: string; buildId: string; environment: string };
    expect(version.commitSha).toBe(manifest.commitSha);
    expect(version.buildId).toBe(manifest.buildId);
    expect(version.environment).toBe('test');
  }
}

async function guardBrowser(page: Page) {
  await observeNativePdfBlobs(page);
  const failures: string[] = [];
  browserFailures.set(page, failures);
  page.on('pageerror', error => failures.push(error.message));
  page.on('response', response => {
    if (response.status() >= 500) failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  const origins = new Set(['EPHEMERAL_API_BASE_URL', 'EPHEMERAL_WEB_BASE_URL'].map(name => new URL(requiredEnv(name)).origin));
  // Outbound safety gate only: every allowed request reaches the real server.
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url());
    if (origins.has(url.origin) && !forbiddenPorts.has(url.port)) return route.continue();
    failures.push(`Blocked request outside this ephemeral run: ${url.origin}`);
    await route.abort('blockedbyclient');
  });
}

function isResponse(response: Response, method: string, endpoint: string) {
  return response.request().method() === method &&
    new URL(response.url()).pathname.replace(/^\/api(?=\/)/, '') === endpoint;
}

async function login(page: Page, actor: 'admin' | 'supervisor' = 'admin'): Promise<Session> {
  expect(requiredEnv('EPHEMERAL_ADMIN_EMAIL')).toBe('admin.e2e@invalid.local');
  await page.goto('/login');
  // Supervisor credentials are synthetic constants from ephemeral-fixtures.ts.
  await page.getByTestId('login-email').fill(actor === 'admin' ? requiredEnv('EPHEMERAL_ADMIN_EMAIL') : 'supervisor.e2e@invalid.local');
  await page.getByTestId('login-password').fill(actor === 'admin' ? requiredEnv('EPHEMERAL_ADMIN_PASSWORD') : 'Supervisor-E2E-2300!');
  const pending = page.waitForResponse(response => isResponse(response, 'POST', '/auth/login'));
  await page.getByTestId('login-submit').click();
  const response = await pending;
  expect(response.status()).toBe(201);
  const { accessToken } = await response.json() as { accessToken?: string };
  if (!accessToken) throw new Error('Seeded UI login did not return an access token.');
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20_000 });
  const send: Session['send'] = (method, endpoint, data) => {
    if (!endpoint.startsWith('/') || endpoint.startsWith('//')) throw new Error('Only relative API endpoints are allowed.');
    return page.request.fetch(`${new URL(endpoint, requiredEnv('EPHEMERAL_API_BASE_URL'))}`, {
      method, data, headers: { Authorization: `Bearer ${accessToken}` }, maxRedirects: 0,
    });
  };
  return {
    send,
    get: async <T>(endpoint: string): Promise<T> => {
      const result = await send('GET', endpoint);
      expect(result.status(), `Authenticated GET ${endpoint}`).toBe(200);
      return result.json() as Promise<T>;
    },
  };
}

async function financialSnapshot(session: Session) {
  const cash = await session.get<Cash | null>('/cash-register/current');
  if (!cash || typeof cash.id !== 'string' || !cash.id.trim()) {
    throw new Error('This isolated run must already have a current cash session; never create or reset one.');
  }
  expect(cash.status).toBe('OPEN');
  session.cashSessionId ??= cash.id;
  expect(cash.id, 'The current cash session must remain unchanged within this scenario.').toBe(session.cashSessionId);
  const sales = await session.get<Sale[]>('/sales');
  const orders = await session.get<Order[]>('/orders');
  const inventory = await session.get<Array<{ id: string }>>('/inventory/movements?limit=500');
  expect(inventory.length, 'A truncated API window cannot prove no additional stock reversals.').toBeLessThan(500);
  return {
    cashSessionId: cash.id,
    sales: sales.map(sale => ({ id: sale.id, status: sale.status, total: sale.total })).sort((a, b) => a.id.localeCompare(b.id)),
    payments: sales.flatMap(sale => sale.payments).sort((a, b) => a.id.localeCompare(b.id)),
    orders: orders.map(order => ({ id: order.id, status: order.status, revision: order.revision })).sort((a, b) => a.id.localeCompare(b.id)),
    cash: cash.movements.map(movement => ({
      id: movement.id, amount: movement.amount, referenceType: movement.referenceType, referenceId: movement.referenceId,
    })).sort((a, b) => a.id.localeCompare(b.id)),
    inventory: inventory.map(movement => movement.id).sort(),
  };
}

function inspectPdf(pdf: Buffer, width: 58 | 80) {
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  const raw = pdf.toString('latin1');
  expect(raw).toContain('/Subtype /Image');
  expect(raw.match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
  const mediaBox = raw.match(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/);
  expect(mediaBox, 'The real PDF must declare its thermal paper width.').not.toBeNull();
  expect(Number(mediaBox?.[1])).toBeCloseTo(width * 72 / 25.4, 3);
  expect(Number(mediaBox?.[2])).toBeGreaterThan(0);
  const { drawing, text } = extractPdfKitContent(pdf);
  expect(drawing).toContain('0 0 0 scn');
  for (const contact of publicContact) expect(text).toContain(contact);
  return text;
}

async function clickPdf(page: Page, button: Locator, endpoint: string, width: 58 | 80) {
  await clearObservedPdf(page);
  const pending = page.waitForResponse(response => isResponse(response, 'GET', endpoint));
  const popupPending = page.waitForEvent('popup');
  await button.click();
  const response = await pending;
  const popup = await popupPending;
  try {
    expect(popup).toBeTruthy();
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toMatch(/^application\/pdf\b/);
    return inspectPdf(await readActualOpenedPdf(page), width);
  } finally {
    await popup.close();
  }
}

test.describe('POS receipt, ordinary recovery and browser thermal settings', () => {
  test.describe.configure({ mode: 'default', timeout: 120_000 });

  test.beforeEach(async ({ page, request, baseURL }, testInfo) => {
    expect(testInfo.project.name).toBe('desktop');
    expect(testInfo.config.workers).toBe(1);
    await assertIsolatedRuntime(request, baseURL);
    await guardBrowser(page);
  });

  test.afterEach(async ({ page }) => {
    expect(browserFailures.get(page) ?? []).toEqual([]);
  });

  test('ordinary checkout is reopened from Caja through /orders/:id/reopen with its 33,000 charge intact', async ({ page }) => {
    const session = await login(page);
    const before = await financialSnapshot(session);
    const thermal = await session.get<Thermal>('/settings/thermal-printer');
    expect(thermal).toMatchObject({ enabled: true, paperWidthMm: 80, mode: 'browser', status: 'DRIVER_NOT_VERIFIED' });
    const catalog = await session.get<Product[]>('/products/sellable');
    const methods = await session.get<Array<{ id: string; code: string }>>('/payment-methods');
    const cashMethod = methods.find(method => method.code === 'cash');
    if (!cashMethod) throw new Error('Synthetic cash method is missing.');
    const items = [{ code: 'HAMB-2X1', unitPrice: 20_000 }, { code: 'CC-ORG-400', unitPrice: 15_000 }].map(line => {
      const product = catalog.find(product => product.code === line.code);
      if (!product) throw new Error(`Synthetic product ${line.code} is missing.`);
      return { productId: product.id, quantity: 1, unitPrice: line.unitPrice };
    });
    const expectItems = (actual: Item[]) => expect(actual.map(item => ({
      productId: item.productId, quantity: Number(item.quantity), unitPrice: Number(item.unitPrice), totalPrice: Number(item.totalPrice),
    })).sort((a, b) => a.productId.localeCompare(b.productId))).toEqual(items.map(item => ({
      ...item, totalPrice: item.unitPrice,
    })).sort((a, b) => a.productId.localeCompare(b.productId)));
    const createdResponse = await session.send('POST', '/orders', {
      type: 'COUNTER', customerName: `Synthetic recovery ${requiredEnv('EPHEMERAL_TEST_RUN_ID')}`,
      notes: 'Ephemeral ordinary paid-order recovery, not a converted direct sale', items,
    });
    expect(createdResponse.status()).toBe(201);
    const created = await createdResponse.json() as Order;
    expect(created.cashSessionId).toBe(before.cashSessionId);
    expect(Number(created.subtotal)).toBe(35_000);
    expectItems(created.items);
    const adjustedResponse = await session.send('PUT', `/orders/${created.id}/items`, {
      items, desiredTotal: 68_000, expectedRevision: created.revision, adjustmentRequestId: randomUUID(),
    });
    expect(adjustedResponse.status()).toBe(200);
    const adjusted = await session.get<Order>(`/orders/${created.id}`);
    expect(Number(adjusted.manualCharge)).toBe(33_000);
    expectItems(adjusted.items);
    const checkoutResponse = await session.send('POST', `/orders/${created.id}/checkout`, {
      expectedRevision: adjusted.revision,
      payments: [{ paymentMethodId: cashMethod.id, amount: 68_000, receivedAmount: 70_000, changeAmount: 2_000 }],
    });
    expect(checkoutResponse.status()).toBe(201);
    const checkout = await checkoutResponse.json() as { order: Order; sale: Sale };
    expect(checkout.order.status).toBe('PAID');
    const paid = await session.get<Sale>(`/sales/${checkout.sale.id}`);
    expect(paid.status).toBe('PAID');
    expect(paid.orderTicketId).toBe(created.id);
    expect(paid.orderTicket?.id).toBe(created.id);
    expect(paid.conversion).toBeNull();
    expect(Number(paid.total)).toBe(68_000);
    expect(Number(paid.manualCharge)).toBe(33_000);
    expectItems(paid.items);

    await page.goto('/cash');
    const salesRegion = page.getByRole('region', { name: 'Ventas de la jornada', exact: true });
    const row = salesRegion.locator(':scope > div').filter({ hasText: `Synthetic recovery ${requiredEnv('EPHEMERAL_TEST_RUN_ID')}` });
    await expect(row).toHaveCount(1);
    const beforePrint = await financialSnapshot(session);
    const receipt = await clickPdf(page, row.getByRole('button', { name: 'Abrir comprobante', exact: true }), `/sales/${paid.id}/receipt-pdf`, 80);
    expect(receipt).toContain('COMPROBANTE OPERATIVO POS');
    const cashier = await session.get<{ fullName: string }>('/auth/me');
    expect(receipt).toContain(`Cajero${cashier.fullName}`);
    expect(receipt.indexOf(`Cajero${cashier.fullName}`)).toBeLessThan(receipt.indexOf('DETALLE'));
    expect(receipt).toContain('Recargo manual');
    expect(receipt).toMatch(/TOTAL\s*\$\s*68\.000/);
    for (const contact of publicContact) expect(receipt.indexOf(contact)).toBeGreaterThan(receipt.indexOf('TOTAL'));
    expect(await financialSnapshot(session)).toEqual(beforePrint);
    await expect(row.getByRole('button', { name: 'Recuperar como comanda', exact: true })).toHaveCount(0);
    await row.getByRole('button', { name: 'Reabrir comanda', exact: true }).click();
    const reason = page.getByRole('textbox', { name: /Motivo de reapertura/ });
    const confirm = page.getByRole('button', { name: 'Reabrir comanda', exact: true }).last();
    await expect(confirm).toBeDisabled();
    await reason.fill('corto');
    await expect(confirm).toBeDisabled();
    const explanation = 'Correccion sintetica de cierre anticipado';
    await reason.fill(explanation);
    const recoveryPosts: string[] = [];
    page.on('request', request => {
      const endpoint = new URL(request.url()).pathname.replace(/^\/api(?=\/)/, '');
      if (request.method() === 'POST' && /\/(?:reopen|convert-to-order|reopen-converted-order)$/.test(endpoint)) recoveryPosts.push(endpoint);
    });
    const pending = page.waitForResponse(response => isResponse(response, 'POST', `/orders/${created.id}/reopen`));
    await confirm.click();
    const reopenedResponse = await pending;
    expect(reopenedResponse.status()).toBe(201);
    expect(reopenedResponse.request().postDataJSON()).toEqual({ reason: explanation, expectedSaleId: paid.id });
    const result = await reopenedResponse.json() as { success: boolean; orderTicket: Order };
    expect(result.success).toBe(true);
    expect(result.orderTicket.id).toBe(created.id);
    expect(result.orderTicket.number).toBe(created.number);
    expect(result.orderTicket.status).toBe('OPEN');
    await expect(page).toHaveURL(url => url.pathname === '/pos' && url.searchParams.get('orderId') === created.id);
    await expect(page.getByTestId('pos-page')).toBeVisible();
    expect(recoveryPosts).toEqual([`/orders/${created.id}/reopen`]);
    const expectRecoveredWorkspace = async () => {
      const breakdown = page.getByTestId('pos-financial-breakdown');
      await expect(breakdown.locator('p').filter({ has: page.getByText('Cargo', { exact: true }) }).locator('span').last()).toHaveText(money(33_000));
      await expect(page.getByRole('textbox', { name: 'Total final deseado', exact: true })).toHaveValue('68.000');
      for (const item of items) {
        const product = catalog.find(product => product.id === item.productId)!;
        await expect(page.getByRole('textbox', { name: `Precio de ${product.name}`, exact: true }))
          .toHaveValue(new Intl.NumberFormat('es-CO').format(item.unitPrice));
      }
    };
    await expectRecoveredWorkspace();
    await page.reload();
    // The POS consumes orderId after hydration; reload legitimately starts an unselected workspace.
    const recoveredCard = page.getByTestId(`order-card-${created.number.toLowerCase()}`);
    await expect(recoveredCard).toBeVisible();
    await expect(recoveredCard).toContainText(money(68_000));
    await recoveredCard.click();
    await expectRecoveredWorkspace();
    const reopened = await session.get<Order>(`/orders/${created.id}`);
    expect(reopened.status).toBe('OPEN');
    expect(Number(reopened.manualCharge)).toBe(33_000);
    expect(Number(reopened.subtotal)).toBe(68_000);
    expect(Number(reopened.discount)).toBe(0);
    expect(Number(reopened.deliveryFee)).toBe(0);
    expectItems(reopened.items);
    expect((await session.get<Sale>(`/sales/${paid.id}`)).status).toBe('CANCELLED');
    const afterRecovery = await financialSnapshot(session);
    expect(afterRecovery.cash.filter(movement => movement.referenceType === 'order_reopen' && movement.referenceId === created.id)
      .map(movement => Number(movement.amount))).toEqual([-68_000]);
    const repeat = await session.send('POST', `/orders/${created.id}/reopen`, { reason: explanation, expectedSaleId: paid.id });
    expect([400, 409]).toContain(repeat.status());
    expect(await financialSnapshot(session)).toEqual(afterRecovery);
    expect(afterRecovery.sales.length).toBe(before.sales.length + 1);
    const unchanged = await session.get<Product[]>('/products/sellable');
    for (const item of items) expect(unchanged.find(product => product.id === item.productId)?.salePrice)
      .toBe(catalog.find(product => product.id === item.productId)?.salePrice);
  });

  test('Settings saves browser-only 80/58 mm configuration, persists OFF and generates only a test PDF', async ({ page }) => {
    const session = await login(page);
    const before = await financialSnapshot(session);
    await page.goto('/settings');
    const enabled = page.getByRole('checkbox', { name: 'Habilitar impresi\u00f3n t\u00e9rmica', exact: true });
    const width = page.locator('label').filter({ has: page.getByText('Ancho del papel', { exact: true }) }).getByRole('combobox');
    const printerName = page.locator('label').filter({ has: page.getByText('Nombre de referencia', { exact: true }) }).getByRole('textbox');
    const testPrint = page.getByRole('button', { name: 'Probar impresi\u00f3n', exact: true });
    const save = async (on: boolean, paperWidthMm: 58 | 80) => {
      const pending = page.waitForResponse(response => isResponse(response, 'PATCH', '/settings'));
      await page.locator('form#negocio').getByRole('button', { name: 'Guardar configuraci\u00f3n', exact: true }).click();
      const response = await pending;
      expect(response.status()).toBe(200);
      const body = response.request().postDataJSON() as { items: Array<{ key: string; value: unknown }> };
      expect(body.items.find(setting => setting.key === 'printing.thermal')?.value).toEqual({
        enabled: on, paperWidthMm, mode: 'browser', printerName: 'Synthetic USB PC reference',
      });
      expect(await session.get<Thermal>('/settings/thermal-printer')).toEqual({
        enabled: on, paperWidthMm, mode: 'browser', printerName: 'Synthetic USB PC reference', status: 'DRIVER_NOT_VERIFIED',
      });
    };
    await expect(enabled).toBeEnabled();
    await expect(enabled).toBeChecked();
    await expect(width).toHaveValue('80');
    await expect(page.getByText('Controlador no verificado', { exact: true })).toBeVisible();
    await printerName.fill('Synthetic USB PC reference');
    await expect(testPrint).toBeDisabled();
    await save(true, 80);
    await expect(testPrint).toBeEnabled();
    const text = await clickPdf(page, testPrint, '/settings/thermal-printer/test-pdf', 80);
    expect(text).toContain('PRUEBA DE IMPRESION');
    expect(text).toContain('Sin venta ni movimiento de caja');
    expect(text).toContain('DRIVER_NOT_VERIFIED');
    expect(text).not.toMatch(/TOTAL|SUBTOTAL|\bCOP\b|CONECTADA|CONNECTED|PASS|https?:/i);
    expect(await financialSnapshot(session)).toEqual(before);
    await enabled.uncheck();
    await expect(testPrint).toBeDisabled();
    await save(false, 80);
    await page.reload();
    await expect(enabled).not.toBeChecked();
    await expect(testPrint).toBeDisabled();
    await enabled.check();
    await width.selectOption('58');
    await expect(testPrint).toBeDisabled();
    await save(true, 58);
    await expect(testPrint).toBeEnabled();
    expect(await clickPdf(page, testPrint, '/settings/thermal-printer/test-pdf', 58)).toContain('58 mm / browser');
    await width.selectOption('80');
    await save(true, 80);
    await page.reload();
    await expect(enabled).toBeChecked();
    await expect(width).toHaveValue('80');
    await expect(printerName).toHaveValue('Synthetic USB PC reference');
    await expect(page.getByText('Controlador no verificado', { exact: true })).toBeVisible();
    expect(await financialSnapshot(session)).toEqual(before);
  });

  test('test PDF rejects anonymous and non-admin access; sales readers get only safe printer settings', async ({ page, request, browser, baseURL }) => {
    const admin = await login(page);
    const before = await financialSnapshot(admin);
    const endpoint = `${requiredEnv('EPHEMERAL_API_BASE_URL')}/settings/thermal-printer/test-pdf`;
    const anonymous = await request.get(endpoint, { maxRedirects: 0 });
    expect(anonymous.status()).toBe(401);
    expect(anonymous.headers()['content-type']).not.toMatch(/application\/pdf/);
    const context = await browser.newContext({ baseURL });
    const supervisorPage = await context.newPage();
    try {
      await guardBrowser(supervisorPage);
      const supervisor = await login(supervisorPage, 'supervisor');
      const summary = await supervisor.get<Thermal>('/settings/thermal-printer');
      expect(summary).toMatchObject({ enabled: true, paperWidthMm: 80, mode: 'browser', status: 'DRIVER_NOT_VERIFIED' });
      expect(Object.keys(summary).filter(key => !['enabled', 'paperWidthMm', 'mode', 'status', 'printerName'].includes(key))).toEqual([]);
      const denied = await supervisor.send('GET', '/settings/thermal-printer/test-pdf');
      expect(denied.status()).toBe(403);
      expect(denied.headers()['content-type']).not.toMatch(/application\/pdf/);
      expect(browserFailures.get(supervisorPage) ?? []).toEqual([]);
    } finally {
      await context.close();
    }
    expect(await financialSnapshot(admin)).toEqual(before);
  });

  test('manual cash input formats COP without changing the represented amount or posting a movement', async ({ page }) => {
    const session = await login(page);
    const before = await financialSnapshot(session);
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/cash-register/movements/manual')) {
        writes.push(request.url());
      }
    });
    await page.goto('/cash');
    const input = page.getByTestId('cash-manual-amount');
    await expect(input).toBeVisible();
    await input.fill('20000');
    await expect(input).toHaveValue('20.000');
    await input.fill('200000');
    await expect(input).toHaveValue('200.000');
    await input.fill('20000,25');
    await expect(input).toHaveValue('20.000,25');
    await input.fill('-20000');
    await expect(page.getByRole('button', { name: 'Registrar movimiento', exact: true })).toBeDisabled();
    await input.fill('');
    expect(writes).toEqual([]);
    expect(await financialSnapshot(session)).toEqual(before);
  });

  test('delivery operator login shows authorized original orders and corporate shell on desktop and mobile', async ({ page, browser, baseURL }) => {
    const session = await login(page);
    const before = await financialSnapshot(session);
    const orders = await session.get<Array<{ id: string; number: string; subtotal: Money; assignedRiderId: string | null;
      deliveryReference: string | null; deliveryAddressNormalized: string | null; items: Array<{ quantity: Money; product: { name: string } }> }>>('/orders/delivery-active');
    const available = orders.filter(order => !order.assignedRiderId);
    expect(available.length).toBeGreaterThan(0);
    const role = (await session.get<Array<{ id: string; name: string }>>('/roles')).find(role => role.name === 'delivery');
    expect(role).toBeTruthy();
    const name = 'Reparto Prueba ' + randomUUID().replace(/-/g, '').replace(/\d/g, digit => String.fromCharCode(103 + Number(digit)));
    const accessCode = 'D246802'; // Disposable synthetic account, never an owner credential.
    const created = await session.send('POST', '/users', { fullName: name, accessCode, roleIds: [role!.id] });
    expect(created.status()).toBe(201);
    // A separate operator needs an independent cookie jar, not the administrator's refresh cookie.
    const context = await browser.newContext({ baseURL });
    const deliveryPage = await context.newPage();
    try {
      await guardBrowser(deliveryPage);
      await deliveryPage.goto('/delivery/login');
      await deliveryPage.getByTestId('delivery-login-name').fill(name);
      await deliveryPage.getByTestId('delivery-login-code').fill(accessCode);
      const loggedIn = deliveryPage.waitForResponse(response => isResponse(response, 'POST', '/auth/delivery-login'));
      await deliveryPage.getByTestId('delivery-login-submit').click();
      expect((await loggedIn).status()).toBe(201);
      await expect(deliveryPage).toHaveURL(/\/delivery$/);
      await deliveryPage.getByRole('button', { name: /^Por tomar/ }).click();
      const region = deliveryPage.getByRole('region', { name: 'Entregas por tomar', exact: true });
      await expect(region).toBeVisible();
      for (const order of available) {
        const card = region.getByRole('article', { name: `Entrega ${order.number}`, exact: true });
        await expect(card).toBeVisible();
        for (const item of order.items) await expect(card).toContainText(item.product.name);
        const address = order.deliveryAddressNormalized || order.deliveryReference;
        if (address) await expect(card).toContainText(address);
        await expect(card).toContainText(money(Number(order.subtotal)));
      }
      await expect(deliveryPage.getByRole('img', { name: '2X1', exact: true })).toBeVisible();
      for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]] as const) {
        await deliveryPage.setViewportSize(viewport);
        expect(await deliveryPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await deliveryPage.screenshot({ path: path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'), `delivery-${name}-synthetic-fixtures.png`), fullPage: true });
      }
      expect(browserFailures.get(deliveryPage) ?? []).toEqual([]);
    } finally {
      await context.close();
    }
    expect(await financialSnapshot(session)).toEqual(before);
  });
});
