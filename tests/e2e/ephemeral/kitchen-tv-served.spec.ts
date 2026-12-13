import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type APIRequestContext, type CDPSession, type Locator, type Page, type Request, type Response } from '@playwright/test';

// Real UI/API acceptance, exclusively inside the official ephemeral runner.
// No database client, fixture reset, injected browser auth or mocked responses.
type Money = string | number;
type OrderType = 'DINE_IN' | 'COUNTER' | 'DELIVERY' | 'TAKEAWAY';
type Product = {
  id: string; code: string; name: string; salePrice: Money;
  kind: 'PREPARED' | 'DIRECT_STOCK'; category: { slug: string };
};
type Item = {
  id: string; productId: string; quantity: Money; notes: string | null;
  unitPrice: Money; totalPrice: Money; modifiersSnapshot: unknown;
  product: { code: string; name: string };
};
type Order = {
  id: string; number: string; type: OrderType; status: string; revision: number;
  notes: string; servedAt: string | null; paidAt: string | null; cancelledAt: string | null;
  cashSessionId: string; createdById: string; assignedWaiterId: string | null;
  tableId: string | null; table: { label: string } | null; items: Item[];
  subtotal: Money; manualCharge: Money; discount: Money; deliveryFee: Money;
  customerName: string | null; customerPhone: string | null;
  deliveryReference: string | null; deliveryWorkflowStatus: string | null;
  deliveryPricingStatus: string | null; deliveryRequiresManualQuote: boolean;
  deliveryCalculationVersion: string | null; deliveryPricingBreakdown: unknown;
};
type Sale = {
  id: string; orderTicketId: string | null; status: string;
  subtotal: Money; total: Money; manualCharge: Money; discount: Money; deliveryFee: Money;
  cashSessionId: string; items: Item[];
  payments: Array<{ id: string; amount: Money; paymentMethodId: string }>;
};
type Cash = { id: string; status: string; movements: Array<{ id: string }> };
type Table = { id: string; label: string; isActive: boolean; status: string };
type KitchenOrder = Pick<Order, 'id' | 'number' | 'type' | 'status' | 'revision' | 'notes' | 'servedAt' | 'table'> & {
  openedAt: string;
  kitchenPendingSince?: string | null;
  kitchenRoundId?: string | null;
  assignedWaiter: { fullName: string } | null;
  customerName?: string | null;
  items: Array<Pick<Item, 'id' | 'productId' | 'quantity' | 'notes' | 'modifiersSnapshot'> & {
    product: Item['product'] & { category: { slug: string } | null };
  }>;
};
type Queue = { items: KitchenOrder[]; total: number; page: number; limit: number; snapshotComplete: boolean };
type PublicKitchenOrder = {
  id: string; type: OrderType; openedAt: string; kitchenRoundId: string; notes: string | null;
  table: { label: string } | null; waiterLabel: string | null; counterLabel: string | null; counterCustomerLabel?: string;
  items: Array<{ id: string; quantity: Money; notes: string | null; product: { name: string } }>;
};
type PublicKitchenSnapshot = { cashState: 'OPEN' | 'CLOSED'; sessionKey: string | null; orders: PublicKitchenOrder[] };
type Snapshot = {
  sourceRoot: string; branch: string; dirtyBuild: boolean;
  runId: string; project: string; head: string; ports: { api: number; web: number; db: number };
  operationalResourcesMounted: boolean; realSessionsMounted: boolean; externalProvidersEnabled: boolean;
};
type Session = {
  userId: string;
  fullName: string;
  get: <T>(endpoint: string) => Promise<T>;
  post: <T>(endpoint: string, data: unknown) => Promise<T>;
  put: <T>(endpoint: string, data: unknown) => Promise<T>;
};
type WaiterCredentials = { id: string; fullName: string; accessCode: string };

const forbiddenPorts = new Set(['3301', '4300', '55451', '5432', '55432', '55433']);
const browserFailures = new WeakMap<Page, string[]>();
const audioProbeSessions = new WeakMap<Page, CDPSession>();
const updateTimeout = 30_000;
const rotationInterval = 12_000;

function requiredEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; use the official ephemeral runner.`);
  return value;
}

function only<T>(items: T[]): T {
  expect(items).toHaveLength(1);
  const item = items[0];
  if (!item) throw new Error('Expected exactly one persisted item.');
  return item;
}

async function readJson<T>(file: string): Promise<T> {
  // Only paths supplied by the local official runner, never browser/API input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return JSON.parse(await readFile(file, 'utf8')) as T;
}

async function assertIsolatedRuntime(request: APIRequestContext, baseURL: string | undefined) {
  expect(process.env.EPHEMERAL_TEST_MODE).toBe('true');
  const runId = requiredEnv('EPHEMERAL_TEST_RUN_ID');
  expect(runId).toMatch(/^[a-z0-9-]{8,64}$/);
  const project = `inventory-e2e-${runId}`;
  expect(requiredEnv('COMPOSE_PROJECT_NAME')).toBe(project);
  const guard = JSON.parse(execFileSync(process.execPath, ['infra/testing/db-guard.mjs'], { encoding: 'utf8' })) as {
    status: string; host: string; port: string;
  };
  expect(guard.status).toBe('PASS');
  expect(guard.host).toBe('127.0.0.1');
  expect(forbiddenPorts.has(guard.port)).toBe(false);
  const snapshot = await readJson<Snapshot>(path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'), 'snapshot.json'));
  expect(snapshot.runId).toBe(runId);
  expect(snapshot.project).toBe(project);
  expect(snapshot.ports.db).toBe(Number(guard.port));
  expect(snapshot.operationalResourcesMounted).toBe(false);
  expect(snapshot.realSessionsMounted).toBe(false);
  expect(snapshot.externalProvidersEnabled).toBe(false);
  expect(await realpath(process.cwd())).toBe(snapshot.sourceRoot);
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
  expect(manifest.commitSha).toBe(snapshot.head);
  expect(manifest.environment).toBe('test');
  expect(manifest.buildId).toBeTruthy();
  for (const url of [`${api.origin}/version`, `${web.origin}/version`, `${web.origin}/api/version`]) {
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      commitSha: manifest.commitSha, buildId: manifest.buildId, environment: 'test',
    });
  }
}

async function guardBrowser(page: Page) {
  const failures: string[] = [];
  browserFailures.set(page, failures);
  page.on('pageerror', error => failures.push(error.message));
  page.on('response', response => {
    if (response.status() >= 500) failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  const origins = new Set(['EPHEMERAL_WEB_BASE_URL', 'EPHEMERAL_API_BASE_URL'].map(name => new URL(requiredEnv(name)).origin));
  // Abort-only network safety gate. Allowed requests always reach the real server.
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url());
    if (origins.has(url.origin) && !forbiddenPorts.has(url.port)) return route.continue();
    failures.push(`Blocked request outside the isolated run: ${url.origin}`);
    await route.abort('blockedbyclient');
  });
}

function isResponse(response: Response, method: string, endpoint: string) {
  return response.request().method() === method &&
    new URL(response.url()).pathname.replace(/^\/api(?=\/)/, '') === endpoint;
}

function isTvQueue(response: Response) {
  return isResponse(response, 'GET', '/kitchen-display/snapshot') &&
    new URL(response.url()).search === '' && response.status() === 200;
}

function publicId(scope: 'order' | 'item' | 'table' | 'waiter', id: string) {
  const key = createHmac('sha256', requiredEnv('JWT_ACCESS_SECRET'))
    .update('public-kitchen-identifiers:v1').digest();
  return createHmac('sha256', key).update(JSON.stringify([scope, id])).digest('hex').slice(0, 32);
}

async function publicQueue(response: Response) {
  const snapshot = await response.json() as PublicKitchenSnapshot;
  expect(snapshot.cashState).toBe('OPEN');
  expect(snapshot.sessionKey).toMatch(/^[a-f0-9]{32}$/);
  expect(new Set(snapshot.orders.map(order => order.id)).size).toBe(snapshot.orders.length);
  return snapshot.orders;
}

async function login(page: Page, actor: 'admin' | 'waiter' | 'cashier', waiterCredentials?: WaiterCredentials): Promise<Session> {
  const endpoint = actor === 'waiter' ? '/auth/waiter-login' : '/auth/login';
  const submit = page.getByTestId(actor === 'waiter' ? 'waiter-login-submit' : 'login-submit');
  const refreshStatuses: number[] = [];
  const profileStatuses: number[] = [];
  let bootstrapFailed = false;
  const observeBootstrap = (response: Response) => {
    const refresh = isResponse(response, 'POST', '/auth/refresh');
    if (!refresh && !isResponse(response, 'GET', '/auth/me')) return;
    // Headers alone do not prove that the rotating cookie handoff completed.
    void response.finished().then(error => {
      if (error) { bootstrapFailed = true; return; }
      (refresh ? refreshStatuses : profileStatuses).push(response.status());
    }).catch(() => { bootstrapFailed = true; });
  };
  page.on('response', observeBootstrap);
  try {
    await page.goto(actor === 'waiter' ? '/waiter/login' : '/login');
    await expect(page).toHaveURL(actor === 'waiter' ? /\/waiter\/login$/ : /\/login$/);
    // Wait for the single anonymous refresh to finish before entering credentials.
    // A rejected refresh does not replay a rotating credential.
    await expect.poll(() => !bootstrapFailed && (
      (refreshStatuses.length === 1 && refreshStatuses.every(status => status === 401)) ||
      (refreshStatuses.includes(201) && profileStatuses.includes(200))
    ), { timeout: 20_000, message: 'Complete the real initial auth bootstrap before submitting a login.' }).toBe(true);
    expect(refreshStatuses, 'login() requires a fresh browser session; do not replace an existing authenticated cookie.')
      .toEqual([401]);
    await expect(submit).toBeEnabled();
  } finally {
    page.off('response', observeBootstrap);
  }
  if (actor === 'waiter') {
    if (!waiterCredentials) throw new Error('KDS requires its own API-created waiter, never the shared mobile seed account.');
    await page.getByTestId('waiter-login-name').fill(waiterCredentials.fullName);
    await page.getByTestId('waiter-login-code').fill(waiterCredentials.accessCode);
  } else {
    const prefix = actor === 'cashier' ? 'EPHEMERAL_CASHIER' : 'EPHEMERAL_ADMIN';
    expect(requiredEnv(`${prefix}_EMAIL`)).toBe(actor === 'cashier' ? 'cashier@2x1burgerco.local' : 'admin.e2e@invalid.local');
    await page.getByTestId('login-email').fill(requiredEnv(`${prefix}_EMAIL`));
    await page.getByTestId('login-password').fill(requiredEnv(`${prefix}_PASSWORD`));
  }
  const pending = page.waitForResponse(response => isResponse(response, 'POST', endpoint));
  await submit.click();
  const response = await pending;
  expect(response.status()).toBe(201);
  const { accessToken, user } = await response.json() as {
    accessToken?: string; user: { sub: string; fullName: string; roles: string[] };
  };
  if (!accessToken) throw new Error('Real seeded browser login did not return an access token.');
  expect(user.roles).toContain(actor);
  if (actor === 'waiter') expect(user.sub).toBe(waiterCredentials!.id);
  expect(typeof user.fullName).toBe('string');
  expect(user.fullName.trim()).not.toBe('');
  await expect(page).toHaveURL(actor === 'waiter' ? /\/waiter$/ : /\/dashboard$/, { timeout: 20_000 });
  const send = async <T>(method: 'GET' | 'POST' | 'PUT', endpoint: string, data?: unknown): Promise<T> => {
    if (!endpoint.startsWith('/') || endpoint.startsWith('//')) throw new Error('Only relative API endpoints are allowed.');
    // Reuse the token issued by this browser's real login, never inject browser state.
    const result = await page.request.fetch(new URL(endpoint, requiredEnv('EPHEMERAL_API_BASE_URL')).href, {
      method, data, headers: { Authorization: `Bearer ${accessToken}` }, maxRedirects: 0,
    });
    expect(result.status(), `${method} ${endpoint}`).toBe(method === 'POST' ? 201 : 200);
    return result.json() as Promise<T>;
  };
  return { userId: user.sub, fullName: user.fullName, get: <T>(endpoint: string) => send<T>('GET', endpoint),
    post: <T>(endpoint: string, data: unknown) => send<T>('POST', endpoint, data),
    put: <T>(endpoint: string, data: unknown) => send<T>('PUT', endpoint, data) };
}

async function createIsolatedWaiter(admin: Session): Promise<WaiterCredentials> {
  expect(process.env.EPHEMERAL_TEST_MODE).toBe('true');
  const role = only((await admin.get<Array<{ id: string; name: string }>>('/roles')).filter(role => role.name === 'waiter'));
  const users = await admin.get<Array<{ id: string; email: string | null }>>('/users');
  const shared = only(users.filter(user => user.email === 'waiter@2x1burgerco.local'));
  const suffix = randomUUID();
  const fullName = 'KDS Waiter ' + suffix.replace(/-/g, '').replace(/\d/g, digit => String.fromCharCode(103 + Number(digit)));
  const accessCode = 'K' + Number.parseInt(suffix.slice(0, 7), 16).toString().padStart(7, '0');
  const created = await admin.post<{ id: string; fullName: string; email: string; roles: Array<{ name: string }> }>('/users', {
    fullName, accessCode, roleIds: [role.id],
  });
  expect(created.id).toBeTruthy();
  expect(created.id).not.toBe(shared.id);
  expect(created).toMatchObject({ fullName });
  // Operational users receive a canonical email from the normal user service.
  expect(created.email).toMatch(new RegExp(`^${fullName.toLowerCase().replace(/ /g, '\\.')}\\.[0-9a-f]{8}@meseros\\.2x1burgerco\\.local$`));
  expect(users.some(user => user.email === created.email)).toBe(false);
  expect(created.roles.map(role => role.name)).toEqual(['waiter']);
  return { id: created.id, fullName, accessCode };
}

async function financialSnapshot(session: Session) {
  const cash = await session.get<Cash | null>('/cash-register/current');
  if (!cash?.id || cash.status !== 'OPEN') throw new Error('The isolated seed must already supply an OPEN cash session.');
  const sales = await session.get<Sale[]>('/sales');
  const movements = await session.get<Array<{ id: string }>>('/inventory/movements?limit=500');
  expect(movements.length, 'A truncated movement window cannot prove stock preservation.').toBeLessThan(500);
  const stock = await session.get<{ items: Array<{ id: string; itemType: string; currentStock: Money }> }>('/inventory/stock');
  expect(stock.items.length).toBeGreaterThan(0);
  const orders = await session.get<Order[]>('/orders');
  return {
    cash: { ...cash, movements: cash.movements.sort((a, b) => a.id.localeCompare(b.id)) },
    sales: sales.map(sale => ({
      id: sale.id, orderTicketId: sale.orderTicketId, status: sale.status, cashSessionId: sale.cashSessionId,
      subtotal: sale.subtotal, total: sale.total, manualCharge: sale.manualCharge, discount: sale.discount,
      deliveryFee: sale.deliveryFee, items: sale.items, payments: sale.payments,
    })).sort((a, b) => a.id.localeCompare(b.id)),
    movements: movements.sort((a, b) => a.id.localeCompare(b.id)),
    stock: stock.items.map(item => ({ id: item.id, type: item.itemType, currentStock: item.currentStock }))
      .sort((a, b) => `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`)),
    orderIds: orders.map(order => order.id).sort(),
  };
}

function preservedOrder(order: Order) {
  return {
    id: order.id, number: order.number, type: order.type, notes: order.notes,
    tableId: order.tableId, cashSessionId: order.cashSessionId, createdById: order.createdById,
    assignedWaiterId: order.assignedWaiterId, paidAt: order.paidAt, cancelledAt: order.cancelledAt,
    customerName: order.customerName, customerPhone: order.customerPhone,
    subtotal: order.subtotal, manualCharge: order.manualCharge, discount: order.discount, deliveryFee: order.deliveryFee,
    deliveryReference: order.deliveryReference, deliveryWorkflowStatus: order.deliveryWorkflowStatus,
    deliveryPricingStatus: order.deliveryPricingStatus, deliveryRequiresManualQuote: order.deliveryRequiresManualQuote,
    deliveryCalculationVersion: order.deliveryCalculationVersion, deliveryPricingBreakdown: order.deliveryPricingBreakdown,
    items: order.items,
  };
}

async function kitchenQueue(session: Session, preparationOnly: boolean) {
  const result = await session.get<Queue>('/orders/kitchen/queue?view=tv&snapshot=complete&page=1&limit=100' +
    (preparationOnly ? '&station=preparation' : ''));
  expect(result.snapshotComplete).toBe(true);
  expect(result.page).toBe(1);
  expect(result.items).toHaveLength(result.total);
  expect(new Set(result.items.map(order => order.id)).size).toBe(result.total);
  for (let index = 1; index < result.items.length; index++) {
    const previous = result.items[index - 1]!;
    const current = result.items[index]!;
    const before = Date.parse(previous.kitchenPendingSince ?? previous.openedAt);
    const after = Date.parse(current.kitchenPendingSince ?? current.openedAt);
    expect(Number.isFinite(before) && Number.isFinite(after)).toBe(true);
    expect(before < after || (before === after && previous.id < current.id), 'Confirmed round FIFO, with ID tie-break.').toBe(true);
  }
  return result.items;
}

async function tvQueue(session: Session) {
  return kitchenQueue(session, true);
}

async function fullServiceQueue(session: Session) {
  return kitchenQueue(session, false);
}

async function prepareGuestKitchen(page: Page) {
  // These cases exercise the anonymous projection, not the staff queue.
  // The setup client retains its test-only bearer token for fixture requests.
  await page.goto('about:blank');
  await page.context().clearCookies();
}

async function openTv(page: Page) {
  await prepareGuestKitchen(page);
  const pending = page.waitForResponse(isTvQueue, { timeout: updateTimeout });
  await page.goto('/cocina');
  await pending;
  await expect(page).toHaveURL(/\/cocina$/);
  await expect(page.getByTestId('app-main')).toHaveCount(0);
  await expect(page.locator('aside')).toHaveCount(0);
  await expect(page.getByTestId('nav-pos')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'SERVIDA', exact: true })).toHaveCount(0);
}

async function createOrder(operator: Session, admin: Session, type: OrderType, paid: boolean,
  content?: { notes: string; itemNotes: string[]; customerName?: string }) {
  const catalog = await admin.get<Product[]>('/products/sellable');
  const product = catalog.find(product => product.code === 'HAMB-2X1');
  if (!product) throw new Error('Seeded HAMB-2X1 product is missing.');
  let table: Table | undefined;
  if (type === 'DINE_IN') {
    table = (await admin.get<Table[]>('/tables')).find(table => table.isActive && table.status === 'FREE');
    if (!table) throw new Error('No free seeded table is available; do not reset operational fixtures.');
    const tableId = table.id;
    await admin.post('/tables/waiter-assignments', {
      scope: 'TABLE', tableId: table.id, waiterId: operator.userId,
    });
    expect((await operator.get<Table[]>('/tables/waiter')).some(entry => entry.id === tableId)).toBe(true);
  }
  // Keep numeric run timestamps out of the TV's intentional PII-redaction patterns.
  const runMarker = requiredEnv('EPHEMERAL_TEST_RUN_ID').replace(/\d/g, digit => String.fromCharCode(97 + Number(digit)));
  const marker = `${runMarker} ${type} ${paid ? 'paid' : 'unpaid'}`;
  const notes = content?.notes ?? `Sin sal; Kitchen acceptance ${marker}`;
  const itemNotes = content?.itemNotes ?? [`Sin cebolla; ${marker}`];
  const created = await operator.post<Order>('/orders', {
    type, tableId: table?.id, customerName: content?.customerName ?? `Synthetic kitchen ${marker}`, notes,
    ...(type === 'DELIVERY' ? {
      customerPhone: '573000002355',
      // The real engine recognizes this local alias without external providers.
      // Unpaid coverage retains the original core-operational reference fixture.
      ...(paid ? { deliveryReference: 'Condados de la Alborada' } : {
        deliveryReference: 'Synthetic address Phase 2.5',
        deliveryFee: 9000, deliveryFeeEditReason: 'Ephemeral kitchen handover only',
      }),
    } : {}),
    items: itemNotes.map(notes => ({ productId: product.id, quantity: 2, notes })),
  });
  expect(created.id).toBeTruthy();
  expect(created.type).toBe(type);
  expect(created.notes).toBe(notes);
  if (table) {
    expect(created.tableId).toBe(table.id);
    expect(created.assignedWaiterId).toBe(operator.userId);
  }
  expect(created.items).toHaveLength(itemNotes.length);
  expect(created.items.map(item => item.notes).sort()).toEqual([...itemNotes].sort());
  for (const item of created.items) {
    expect(item.productId).toBe(product.id);
    expect(Number(item.quantity)).toBe(2);
  }
  return created;
}

function tvTicket(page: Page, order: Pick<Order, 'id'>) {
  // Never match the inert measurement tree or a waiting/duplicated fragment.
  return page.getByTestId('kitchen-page').locator(`li[data-testid="kitchen-ticket"][data-order-id="${publicId('order', order.id)}"]`);
}

async function visibleCycleTimeout(page: Page) {
  const visualPage = page.getByTestId('kitchen-page');
  await expect(visualPage).toBeVisible({ timeout: updateTimeout });
  expect(await visualPage.getByTestId('kitchen-ticket').count()).toBeGreaterThan(0);
  await expect(visualPage.locator('[data-part], [data-parts]')).toHaveCount(0);
  return updateTimeout;
}

async function expectTvOrder(page: Page, order: Order, operator: Pick<Session, 'userId' | 'fullName'>) {
  const id = publicId('order', order.id);
  const response = await page.waitForResponse(async response => isTvQueue(response) &&
    (await publicQueue(response)).some(entry => entry.id === id), { timeout: updateTimeout });
  const snapshot = await publicQueue(response);
  const projected = snapshot.find(entry => entry.id === id)!;
  expect(projected).toMatchObject({
    id, type: order.type, notes: 'sin sal · Consultar indicaciones en el POS',
    kitchenRoundId: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  const item = only(order.items);
  const projectedItem = only(projected.items);
  expect(projectedItem).toMatchObject({
    id: publicId('item', item.id), notes: 'sin cebolla · Consultar indicaciones en el POS',
  });
  expect(Number(projectedItem.quantity)).toBe(2);
  for (const key of ['number', 'status', 'revision', 'servedAt', 'customerName', 'customerPhone', 'deliveryReference',
    'deliveryCustomer', 'subtotal', 'cashSessionId', 'sale', 'payments', 'orderCheckout', 'paymentIntents']) {
    expect(projected).not.toHaveProperty(key);
  }
  expect(projectedItem).not.toHaveProperty('productId');
  expect(projectedItem).not.toHaveProperty('unitPrice');
  expect(projectedItem).not.toHaveProperty('totalPrice');
  expect(projectedItem.product).toEqual({ name: item.product.name });
  const tableLabel = order.table?.label;
  if (order.type === 'DINE_IN' && !tableLabel) throw new Error('DINE_IN fixture must have a table.');
  const destination = order.type === 'DINE_IN'
    ? tableLabel!.normalize('NFC').trim().replace(/\s+/gu, ' ')
    : order.type === 'COUNTER' ? 'Mostrador' : order.type === 'TAKEAWAY' ? 'Para llevar' : 'Domicilio';
  expect(destination).toBeTruthy();
  const card = tvTicket(page, order);
  await expect(card, 'The scenario must enter the fixed FIFO window, not wait for obsolete board rotation.')
    .toHaveCount(1, { timeout: updateTimeout });
  const cycleTimeout = await visibleCycleTimeout(page);
  await expect(card.first()).toBeInViewport({ ratio: 1, timeout: cycleTimeout });
  const turn = snapshot.findIndex(entry => entry.id === id) + 1;
  await expect(card.first().getByRole('article')).toHaveAccessibleName(`Comanda ${destination}, turno ${turn}`);
  await expect(card.first().getByTestId('kitchen-ticket-title')).toHaveText(destination);
  // The public kitchen header intentionally omits internal order references.
  await expect(card.first().getByTestId('kitchen-ticket-header')).not.toContainText(/Referencia|CMD-/);
  if (!item.notes) throw new Error('The scenario must exercise visible item notes.');
  const expectedContent = {
    [`${projectedItem.id}:item`]: `2 x ${item.product.name}`,
    [`${projectedItem.id}:note`]: `Nota de producto: ${projectedItem.notes}`,
    [`${id}:note`]: `Nota de comanda: ${projected.notes}`,
  };
  const content = new Map<string, Map<number, string>>();
  await expect.poll(async () => {
    const exposed = await card.evaluateAll(tickets => tickets.flatMap(ticket => {
      const bounds = ticket.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > innerHeight || bounds.left < 0 || bounds.right > innerWidth) return [];
      return Array.from(ticket.querySelectorAll<HTMLElement>('[data-source-id]')).map(block => ({
        source: block.dataset.sourceId!, offset: Number(block.dataset.offset), text: block.textContent ?? '',
      }));
    }));
    for (const block of exposed) {
      const chunks = content.get(block.source) ?? new Map<number, string>();
      chunks.set(block.offset, block.text);
      content.set(block.source, chunks);
    }
    return Object.fromEntries([...content].map(([source, chunks]) => [source,
      [...chunks].sort(([a], [b]) => a - b).map(([, text]) => text).join('')]));
  }, { timeout: cycleTimeout, intervals: [100, 250, 500] }).toEqual(expectedContent);
  if (order.type === 'DINE_IN') {
    expect(order.assignedWaiterId).toBe(operator.userId);
    const waiterLabel = operator.fullName.normalize('NFC').trim().replace(/\s+/gu, ' ');
    expect(projected.waiterLabel).toBe(waiterLabel);
    await expect(card.first().getByText(`Mesero: ${waiterLabel}`, { exact: true })).toBeVisible({ timeout: cycleTimeout });
    await expect(page.locator('body')).not.toContainText(operator.userId);
  }
  // Approved exception is limited to the restricted counter/takeaway label, not raw contact fields.
  const counterOrTakeaway = order.type === 'COUNTER' || order.type === 'TAKEAWAY';
  if (counterOrTakeaway) {
    const expectedName = order.customerName!.normalize('NFC').trim().replace(/\s+/gu, ' ');
    expect(expectedName).toBeTruthy();
    expect(projected.counterCustomerLabel).toBe(expectedName);
    const customer = card.first().getByTestId('kitchen-ticket-customer');
    await expect(customer).toHaveCount(1);
    await expect(customer).toHaveText(`Cliente: ${expectedName}`);
    await expect(customer).toBeVisible();
  } else {
    expect(projected).not.toHaveProperty('counterCustomerLabel');
    await expect(card.first().getByTestId('kitchen-ticket-customer')).toHaveCount(0);
    if (order.customerName) await expect(page.locator('body')).not.toContainText(order.customerName);
  }
  for (const privateValue of [order.customerPhone, order.deliveryReference]) {
    if (privateValue) {
      expect(JSON.stringify(projected)).not.toContain(privateValue);
      await expect(page.locator('body')).not.toContainText(privateValue);
    }
  }
  return card;
}

function paidServiceCard(page: Page, order: Order) {
  const panel = page.getByRole('region', { name: 'Pagadas pendientes de servir', exact: true });
  // Waiter home renders direct div cards; the shared POS panel renders li cards.
  return order.type === 'DINE_IN'
    ? panel.locator(':scope > div').filter({
      has: page.getByText(`Comanda ${order.number} \u00b7 ${order.table?.label}`, { exact: true }),
    })
    : panel.getByRole('listitem').filter({ has: page.getByText(order.number, { exact: true }) });
}

function expectCheckoutQuote(order: Order) {
  const message = 'Paid DELIVERY requires a real persisted valid quote; never patch pricing or workflow to bypass checkout.';
  expect(order.deliveryPricingStatus, message).toBe('LOCAL_FREE');
  expect(order.deliveryRequiresManualQuote, message).toBe(false);
  expect(order.deliveryCalculationVersion?.trim(), message).toBeTruthy();
  expect(order.deliveryPricingBreakdown, message).toBeDefined();
  expect(order.deliveryPricingBreakdown, message).not.toBeNull();
  expect(Number(order.deliveryFee), message).toBe(0);
}

async function clickServed(page: Page, button: Locator, order: Order, paid: boolean) {
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  const requests: string[] = [];
  const observeMutation = (request: Request) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
      requests.push(`${request.method()} ${new URL(request.url()).pathname.replace(/^\/api(?=\/)/, '')}`);
    }
  };
  page.on('request', observeMutation);
  try {
    const endpoint = `/orders/${order.id}/kitchen-transition`;
    const pending = page.waitForResponse(response => isResponse(response, 'POST', endpoint));
    await button.click();
    const response = await pending;
    expect(response.request().postDataJSON()).toEqual({ action: 'MARK_SERVED', expectedRevision: order.revision });
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({
      id: order.id, status: paid ? 'PAID' : 'SERVED', revision: order.revision + 1, alreadyServed: false,
    });
    // Serving must not secretly save items, run checkout, cancel or recreate a ticket.
    expect(requests).toEqual([`POST ${endpoint}`]);
  } finally {
    page.off('request', observeMutation);
  }
}

async function serveFixtures(session: Session, orders: Order[]) {
  // Only IDs created by this test, through the existing non-financial transition.
  for (const fixture of orders) {
    const order = await session.get<Order>(`/orders/${fixture.id}`);
    expect(['OPEN', 'IN_PREPARATION']).toContain(order.status);
    const result = await session.post<{ id: string; status: string }>(`/orders/${order.id}/kitchen-transition`, {
      action: 'MARK_SERVED', expectedRevision: order.revision,
    });
    expect(result).toMatchObject({ id: order.id, status: 'SERVED' });
    const persisted = await session.get<Order>(`/orders/${order.id}`);
    expect(persisted.servedAt).toBeTruthy();
    expect(preservedOrder(persisted)).toEqual(preservedOrder(order));
  }
}

async function clearIsolatedBacklog(session: Session) {
  // Called only after beforeEach's exact-image/ephemeral isolation gate. These
  // are official runner seed/smoke fixtures, never historical operational data.
  expect(process.env.EPHEMERAL_TEST_MODE).toBe('true');
  // Read the default full TV queue: converted fixtures can have an UNKNOWN
  // preparation baseline. Only explicit MARK_SERVED may establish that baseline.
  const backlog = await fullServiceQueue(session);
  if (!backlog.length) return;
  const before = await financialSnapshot(session);
  for (const entry of backlog) {
    const original = await session.get<Order>(`/orders/${entry.id}`);
    expect(original.servedAt).toBeNull();
    expect(['OPEN', 'IN_PREPARATION', 'PAYMENT_PENDING', 'PAID']).toContain(original.status);
    const response = await session.post<{ id: string; status: string; revision: number; alreadyServed: boolean }>(
      `/orders/${original.id}/kitchen-transition`, { action: 'MARK_SERVED', expectedRevision: original.revision });
    expect(response).toMatchObject({ id: original.id,
      status: ['PAID', 'PAYMENT_PENDING'].includes(original.status) ? original.status : 'SERVED',
      revision: original.revision + 1, alreadyServed: false });
    const persisted = await session.get<Order>(`/orders/${original.id}`);
    expect(persisted.servedAt).toBeTruthy();
    expect(preservedOrder(persisted)).toEqual(preservedOrder(original));
    expect(await financialSnapshot(session)).toEqual(before);
  }
  expect(await fullServiceQueue(session)).toEqual([]);
  expect(await tvQueue(session)).toEqual([]);
  expect(await financialSnapshot(session)).toEqual(before);
}

async function visibleGeometry(page: Page) {
  return page.getByTestId('kitchen-page').evaluate(element => {
    const viewport = document.querySelector('[data-testid="kitchen-viewport"]')!.getBoundingClientRect();
    const within = (inner: DOMRect, outer: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>) =>
      inner.left >= outer.left - 1 && inner.right <= outer.right + 1 &&
      inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
    const issues: string[] = [];
    const unit = innerWidth >= 3000 ? 2 : 1;
    const rect = (bounds: DOMRect) => ({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
    const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    if (element.tagName !== 'OL') issues.push('board is not an ordered list');
    if (!within(viewport, screen)) issues.push('viewport outside screen');
    if (!within(element.getBoundingClientRect(), viewport)) issues.push('board outside viewport');
    if (scrollX !== 0 || scrollY !== 0 || document.documentElement.scrollHeight > innerHeight + 1 ||
      document.documentElement.scrollWidth > innerWidth + 1) issues.push('document overflow or manual scroll');
    const tickets = Array.from(element.querySelectorAll<HTMLElement>('[data-testid="kitchen-ticket"]')).map(ticket => {
      const bounds = ticket.getBoundingClientRect();
      if (ticket.tagName !== 'LI' || ticket.parentElement !== element) issues.push('ticket is not a direct ordered list item');
      if (!within(bounds, viewport)) issues.push('ticket outside viewport');
      if (bounds.width / unit < 319 || bounds.height / unit < 259) issues.push('card below readable logical minimum');
      const header = ticket.querySelector<HTMLElement>('[data-testid="kitchen-ticket-header"]')!;
      const content = ticket.querySelector<HTMLElement>('[data-testid="kitchen-ticket-content"]')!;
      const headerBounds = header.getBoundingClientRect();
      const headerStyle = getComputedStyle(header);
      const contentBounds = content.getBoundingClientRect();
      if (!within(headerBounds, bounds) || headerBounds.height <= 0 ||
        header.scrollHeight > header.clientHeight + 1 || headerStyle.visibility !== 'visible' ||
        headerStyle.display === 'none' || Number(headerStyle.opacity) === 0) issues.push('header hidden or clipped');
      if (!within(contentBounds, bounds) || contentBounds.top < headerBounds.bottom - 1) issues.push('content overlaps fixed header');
      const autoScroll = ticket.dataset.autoScroll === 'true';
      const checkText = (block: HTMLElement, minimum: number, scrolling = false) => {
        const blockBounds = block.getBoundingClientRect();
        const style = getComputedStyle(block);
        const range = document.createRange();
        range.selectNodeContents(block);
        if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0 ||
          Number.parseFloat(style.fontSize) / unit < minimum || style.textOverflow === 'ellipsis' ||
          !['none', ''].includes(style.webkitLineClamp)) issues.push('hidden, shrunk or truncated block');
        if (block.scrollHeight > block.clientHeight + 1 || block.scrollWidth > block.clientWidth + 1 ||
          (!scrolling && !within(blockBounds, bounds)) || Array.from(range.getClientRects()).some(rect =>
            !within(rect, blockBounds) || (!scrolling && (!within(rect, bounds) || !within(rect, viewport))))) issues.push('clipped text');
      };
      const blocks = Array.from(ticket.querySelectorAll<HTMLElement>('[data-source-id]')).map(block => {
        checkText(block, 18, autoScroll);
        if (!autoScroll && !within(block.getBoundingClientRect(), contentBounds)) issues.push('source outside content');
        return { source: block.dataset.sourceId!, offset: Number(block.dataset.offset), text: block.textContent ?? '' };
      });
      const title = ticket.querySelector<HTMLElement>('[data-testid="kitchen-ticket-title"]')!;
      checkText(title, 32);
      const contexts = Array.from(ticket.querySelectorAll<HTMLElement>('[data-testid="kitchen-product-context"]'));
      contexts.forEach(context => checkText(context, 18));
      const created = header.querySelector('time[datetime]');
      if (autoScroll && element.querySelectorAll('[data-testid="kitchen-ticket"]').length !== 1) issues.push('scroll requires one full-size ticket');
      return { id: ticket.dataset.orderId!,
        position: Number(ticket.dataset.position), title: title.textContent, blocks,
        context: contexts.map(context => context.textContent), bounds: rect(bounds), header: rect(headerBounds),
        created: created?.textContent ?? '', openedAt: created?.getAttribute('datetime') };
    });
    const data = (element as HTMLElement).dataset;
    return { issues, tickets, columns: Number(data.columns), rows: Number(data.rows),
      capacity: Number(data.capacity), waiting: Number(data.waiting) };
  });
}

async function expectFixedBoard(page: Page, queue: KitchenOrder[], capacity?: number) {
  const board = page.getByTestId('kitchen-page');
  await expect(board).toBeVisible({ timeout: updateTimeout });
  if (capacity !== undefined) await expect(board).toHaveAttribute('data-capacity', String(capacity));
  await expect.poll(async () => {
    const current = await visibleGeometry(page);
    const prefix = queue.slice(0, capacity ?? current.capacity).map(order => publicId('order', order.id));
    return current.tickets.length === prefix.length &&
      current.tickets.every((ticket, index) => ticket.id === prefix[index]) &&
      current.waiting === Math.max(0, queue.length - current.capacity);
  }, { timeout: updateTimeout, message: 'Render the confirmed FIFO prefix and its matching waiting count.' }).toBe(true);
  await expect.poll(() => board.evaluate(node => node.getAnimations({ subtree: true }).filter(animation =>
    animation.effect instanceof KeyframeEffect && animation.effect.target instanceof HTMLElement &&
    animation.effect.target.dataset.testid === 'kitchen-ticket').length), { timeout: updateTimeout }).toBe(0);
  // Allow real queue-compaction motion to finish, but not persistent clipping.
  await expect.poll(async () => (await visibleGeometry(page)).issues, { timeout: updateTimeout }).toEqual([]);
  const current = await visibleGeometry(page);
  expect(current.tickets.map(ticket => ticket.id)).toEqual(queue.slice(0, current.capacity).map(order => publicId('order', order.id)));
  expect(Number.isInteger(current.capacity) && current.capacity > 0 && current.capacity <= 12).toBe(true);
  expect(Number.isInteger(current.columns) && current.columns > 0).toBe(true);
  expect(Number.isInteger(current.rows) && current.rows > 0).toBe(true);
  expect(current.tickets).toHaveLength(Math.min(queue.length, current.capacity));
  expect(current.waiting).toBe(Math.max(0, queue.length - current.capacity));
  expect(current.tickets.map(ticket => ticket.position)).toEqual(current.tickets.map((_, index) => index + 1));
  expect(current.rows).toBe(Math.ceil(current.tickets.length / current.columns));
  const first = current.tickets[0]!;
  for (const [index, ticket] of current.tickets.entries()) {
    expect(Math.abs(ticket.bounds.width - first.bounds.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(ticket.bounds.height - first.bounds.height)).toBeLessThanOrEqual(1);
    const rowStart = current.tickets[Math.floor(index / current.columns) * current.columns]!;
    expect(Math.abs(ticket.bounds.y - rowStart.bounds.y)).toBeLessThanOrEqual(1);
    if (index % current.columns) expect(ticket.bounds.x).toBeGreaterThan(current.tickets[index - 1]!.bounds.x);
    if (index >= current.columns) expect(ticket.bounds.y).toBeGreaterThan(current.tickets[index - current.columns]!.bounds.y);
    const order = queue[index]!;
    expect(ticket.openedAt).toBe(order.openedAt);
    const expectedTime = new Date(order.openedAt).toLocaleTimeString('en-US', {
      hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'America/Bogota',
    });
    expect(ticket.created).toBe(`Creada ${expectedTime}`);
    const card = tvTicket(page, order);
    const label = index === 0 ? 'L\u00cdDER' : index === 1 ? 'SIGUIENTE' : null;
    await expect(card.getByText('L\u00cdDER', { exact: true })).toHaveCount(index === 0 ? 1 : 0);
    await expect(card.getByText('SIGUIENTE', { exact: true })).toHaveCount(index === 1 ? 1 : 0);
    if (label) {
      const badge = card.getByText(label, { exact: true });
      await expect(badge).toBeVisible();
      expect(await badge.evaluate(node => node.getAnimations().length), 'Priority badges must not blink.').toBe(0);
    }
  }
  await expect(page.getByTestId('kitchen-board-header').getByRole('heading', { name: 'Cocina', exact: true })).toBeVisible();
  await expect(page.getByTestId('kitchen-board-header').getByTestId('kitchen-pending-count')).toHaveText(String(queue.length));
  const waiting = page.getByTestId('kitchen-page-status');
  if (current.waiting) {
    await expect(waiting).toBeVisible();
    await expect(waiting).toHaveText(`${current.waiting} en espera`);
  } else await expect(waiting).toBeEmpty();
  await expect(page.getByRole('button', { name: /SIGUIENTE|Actualizar|Anterior/i })).toHaveCount(0);
  return current;
}

type AudioProbe = {
  contexts: AudioContext[];
  resumes: Array<{ active: boolean }>;
  starts: Array<{ state: AudioContextState; source: 'oscillator' | 'buffer' }>;
  active: number;
  peak: number;
};
type AudioObservation = Omit<AudioProbe, 'contexts' | 'active'> & {
  created: number;
  states: AudioContextState[];
  hasBeenActive: boolean;
  status: string;
  setupTarget: { x: number; y: number } | null;
};

async function instrumentNativeAudio(page: Page) {
  await page.addInitScript(() => {
    const probe: AudioProbe = { contexts: [], resumes: [], starts: [], active: 0, peak: 0 };
    (window as unknown as Window & { __kdsAudioProbe: AudioProbe }).__kdsAudioProbe = probe;
    const Native = window.AudioContext;
    if (!Native) return;
    const resume = Native.prototype.resume;
    Native.prototype.resume = function () {
      probe.resumes.push({ active: navigator.userActivation.isActive });
      return resume.call(this);
    };
    const createOscillator = Native.prototype.createOscillator;
    Native.prototype.createOscillator = function () {
      const oscillator = createOscillator.call(this);
      const start = oscillator.start;
      oscillator.addEventListener('ended', () => { probe.active--; }, { once: true });
      oscillator.start = (when?: number) => {
        probe.starts.push({ state: this.state, source: 'oscillator' });
        probe.active++;
        probe.peak = Math.max(probe.peak, probe.active);
        try { return start.call(oscillator, when); }
        catch (error) { probe.active--; probe.starts.pop(); throw error; }
      };
      return oscillator;
    };
    // The player prefers the real MP3 bell, falling back to an oscillator.
    // Monitoring oscillator only was a false-negative when the buffer decoded.
    const createBufferSource = Native.prototype.createBufferSource;
    Native.prototype.createBufferSource = function () {
      const bufferSource = createBufferSource.call(this);
      const start = bufferSource.start;
      bufferSource.addEventListener('ended', () => { probe.active--; }, { once: true });
      bufferSource.start = (when?: number, offset?: number, duration?: number) => {
        probe.starts.push({ state: this.state, source: 'buffer' });
        probe.active++;
        probe.peak = Math.max(probe.peak, probe.active);
        try { return start.call(bufferSource, when, offset, duration); }
        catch (error) { probe.active--; probe.starts.pop(); throw error; }
      };
      return bufferSource;
    };
    // Observe native construction/playback without granting permission or replacing audio.
    window.AudioContext = new Proxy(Native, { construct(target, args) {
      const context = Reflect.construct(target, args) as AudioContext;
      probe.contexts.push(context);
      return context;
    } });
  });
}

async function nativeAudio(page: Page): Promise<AudioObservation> {
  let session = audioProbeSessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    audioProbeSessions.set(page, session);
  }
  // Playwright page/locator evaluation grants userGesture:true. Observation must
  // not unlock the very native autoplay restriction this acceptance measures.
  const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
    userGesture: false,
    returnByValue: true,
    expression: `(() => {
      const probe = window.__kdsAudioProbe;
      const status = Array.from(document.querySelectorAll('[role="status"]'))
        .map(node => node.textContent || '').find(text => text.includes('Sonido:')) || '';
      const target = document.querySelector('[data-testid="kitchen-audio-status"][data-audio-state="blocked"]') &&
        Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Activar sonido');
      const rect = target && target.getBoundingClientRect();
      const style = target && getComputedStyle(target);
      const visible = target && rect.width > 0 && rect.height > 0 &&
        rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        style.visibility === 'visible' && style.display !== 'none' && Number(style.opacity) > 0;
      return { created: probe.contexts.length, states: probe.contexts.map(context => context.state),
        resumes: probe.resumes, starts: probe.starts, peak: probe.peak,
        hasBeenActive: navigator.userActivation.hasBeenActive, status,
        setupTarget: visible ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null };
    })()`,
  });
  if (exceptionDetails) throw new Error('No-gesture native audio observation failed.');
  return result.value as AudioObservation;
}

async function expectStarts(page: Page, count: number) {
  await expect.poll(async () => (await nativeAudio(page)).starts.length, { timeout: 5000 }).toBe(count);
  expect((await nativeAudio(page)).starts.every(start => start.state === 'running')).toBe(true);
}

async function confirmedRefreshes(page: Page, count: number, starts: number) {
  for (let index = 0; index < count; index++) {
    await page.waitForResponse(isTvQueue, { timeout: updateTimeout });
    await expectStarts(page, starts);
  }
}

async function advanceKitchenContentTick(page: Page) {
  // A virtual clock jump past the snapshot expiry simulates a suspended kiosk.
  // Keep polling during these geometry checks, as an active display does.
  for (let elapsed = 0; elapsed < rotationInterval; elapsed += 4000) {
    const refresh = page.waitForResponse(isTvQueue, { timeout: updateTimeout });
    await page.clock.runFor(4000);
    await refresh;
    await page.clock.runFor(50);
  }
}

async function expectQueueContains(page: Page, id: string) {
  await page.waitForResponse(async response => isTvQueue(response) &&
    (await publicQueue(response)).some(order => order.id === publicId('order', id)), { timeout: updateTimeout });
}

test.describe('Kitchen TV and SERVIDA preserve the original operational ticket', () => {
  test.describe.configure({ mode: 'default', timeout: 150_000 });

  test.beforeEach(async ({ request, baseURL }, testInfo) => {
    expect(testInfo.project.name).toBe('desktop');
    expect(testInfo.config.workers).toBe(1);
    await assertIsolatedRuntime(request, baseURL);
  });

  test('public TV works on desktop and mobile without credentials and keeps private APIs protected', async ({ page, request }) => {
    await guardBrowser(page);
    const api = requiredEnv('EPHEMERAL_API_BASE_URL');
    await expect((await request.get(`${api}/orders/kitchen/queue?view=tv`)).status()).toBe(401);
    await expect((await request.get(`${api}/orders`)).status()).toBe(401);
    const reads: string[] = [];
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.pathname.startsWith('/api/')) reads.push(`${req.method()} ${url.pathname}${url.search}`);
    });
    expect(await page.context().cookies()).toEqual([]);
    for (const route of ['/TV', '/cocina', '/cocina/pantalla', '/cocina/vincular', '/cocina/operativa']) {
      const pending = page.waitForResponse(isTvQueue, { timeout: updateTimeout });
      await page.goto(route);
      const response = await pending;
      expect(new URL(page.url()).pathname).toBe('/cocina');
      expect(response.headers()['cache-control']).toBe('no-store');
      expect(response.headers()['x-robots-tag']).toBe('noindex, nofollow');
      expect(await response.request().headerValue('cookie')).toBeNull();
      expect(await response.request().headerValue('authorization')).toBeNull();
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
      await expect(page.getByTestId('kitchen-board-header')).toBeVisible();
      await expect(page.locator('main').locator('form, input, aside')).toHaveCount(0);
    }
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await expect(page.getByTestId('kitchen-board-header')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'),
        `cocina-access-${viewport.width}.png`), fullPage: true });
    }
    // The same URL restores an existing staff session when present. A guest
    // can make the anonymous refresh probe, but must not load the private queue.
    expect(reads.filter(read => read === 'GET /api/kitchen-display/snapshot').length).toBeGreaterThanOrEqual(5);
    expect(reads.filter(read => read === 'POST /api/auth/refresh').length).toBeLessThanOrEqual(5);
    expect(reads.filter(read => read !== 'GET /api/kitchen-display/snapshot' && read !== 'POST /api/auth/refresh')).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
    expect(browserFailures.get(page)).toEqual([]);
  });

  test('authenticated staff see the delivery name on the same canonical kitchen route', async ({ page }) => {
    await guardBrowser(page);
    const admin = await login(page, 'admin');
    const orders: Order[] = [];
    try {
      await clearIsolatedBacklog(admin);
      const customerName = 'Client fixture for authorized Kitchen';
      const order = await createOrder(admin, admin, 'DELIVERY', false, { customerName, notes: 'Sin sal', itemNotes: ['Sin cebolla'] });
      orders.push(order);
      const staffQueue = page.waitForResponse(response => isResponse(response, 'GET', '/orders/kitchen/queue') && response.status() === 200);
      await page.goto('/cocina');
      await staffQueue;
      const card = page.locator(`[data-testid="kitchen-ticket"][data-order-id="${order.id}"]`);
      await expect(card.getByTestId('kitchen-ticket-title')).toHaveText('Domicilio');
      await expect(card.getByTestId('kitchen-ticket-customer')).toHaveText(`Cliente: ${customerName}`);
      await expect(page).toHaveURL(/\/cocina$/);
    } finally {
      await serveFixtures(admin, orders);
      expect(browserFailures.get(page)).toEqual([]);
    }
  });

  test('waiter workspaces isolate saved orders, legitimate local drafts and empty free tables', async ({ page, browser, baseURL }) => {
    const adminContext = await browser.newContext({ baseURL });
    const adminPage = await adminContext.newPage();
    try {
      await guardBrowser(page);
      await guardBrowser(adminPage);
      const admin = await login(adminPage, 'admin');
      const waiter = await login(page, 'waiter', await createIsolatedWaiter(admin));
      const food = (await admin.get<Product[]>('/products/sellable')).find(product => product.code === 'HAMB-2X1');
      if (!food) throw new Error('The canonical preparation product is required.');
      const tables: Table[] = [];
      for (const suffix of ['A', 'B', 'C']) {
        const table = await admin.post<Table>('/tables', {
          label: `Isolation ${suffix} ${randomUUID().slice(0, 8)}`, area: 'E2E', capacity: 2, status: 'FREE',
        });
        await admin.post('/tables/waiter-assignments', { scope: 'TABLE', tableId: table.id, waiterId: waiter.userId });
        tables.push(table);
      }
      const [a, b, c] = tables as [Table, Table, Table];
      const created = await waiter.post<Order>('/orders', {
        type: 'DINE_IN', tableId: a.id, notes: 'Only table A.', items: [{ productId: food.id, quantity: 2 }],
      });
      for (const item of created.items) expect(item.product).not.toHaveProperty('costPrice');
      const original = await admin.get<Order>(`/orders/${created.id}`);
      const before = await financialSnapshot(admin);
      const tableButton = (table: Table) => page.getByTestId(`waiter-table-${table.label.toLowerCase().replace(/\s+/g, '-')}`);
      const line = () => page.getByText(food.name, { exact: true }).locator('..')
        .filter({ has: page.getByRole('button', { name: `Reducir ${food.name}`, exact: true }) });
      const notes = page.getByPlaceholder('Instrucciones especiales...');
      const save = page.getByTestId('waiter-save-order');
      const back = page.getByRole('button', { name: 'Volver a mesas', exact: true });
      await page.goto('/waiter');
      await tableButton(a).click();
      await expect(save).toHaveText('Actualizar comanda');
      await expect(line().getByText('2', { exact: true })).toBeVisible();
      await expect(notes).toHaveValue('Only table A.');
      await back.click();
      await expect(page).toHaveURL(/\/waiter$/);
      await tableButton(b).click();
      await expect(save).not.toHaveText('Actualizar comanda');
      await expect(line()).toHaveCount(0);
      await expect(notes).toHaveValue('');
      await page.getByTestId(`waiter-product-${food.id}`).click();
      await notes.fill('Only unsaved draft B.');
      await expect(line().getByText('1', { exact: true })).toBeVisible();
      await back.click();
      await tableButton(c).click();
      await expect(line()).toHaveCount(0);
      await expect(notes).toHaveValue('');
      await back.click();
      await tableButton(b).click();
      await expect(line().getByText('1', { exact: true })).toBeVisible();
      await expect(notes).toHaveValue('Only unsaved draft B.');
      await expect(page).toHaveURL(url => url.pathname === '/waiter' && url.searchParams.get('tableId') === b.id);
      await page.reload();
      await expect(line().getByText('1', { exact: true })).toBeVisible();
      await expect(notes).toHaveValue('Only unsaved draft B.');
      await back.click();
      await tableButton(a).click();
      await expect(line().getByText('2', { exact: true })).toBeVisible();
      await expect(notes).toHaveValue('Only table A.');
      await back.click();
      await tableButton(c).click();
      await expect(line()).toHaveCount(0);
      await expect(notes).toHaveValue('');
      expect((await admin.get<Table[]>('/tables')).find(table => table.id === b.id)?.status).toBe('FREE');
      expect((await admin.get<Table[]>('/tables')).find(table => table.id === c.id)?.status).toBe('FREE');
      expect(preservedOrder(await admin.get<Order>(`/orders/${original.id}`))).toEqual(preservedOrder(original));
      expect(await financialSnapshot(admin)).toEqual(before);
      expect(browserFailures.get(page)).toEqual([]);
      expect(browserFailures.get(adminPage)).toEqual([]);
    } finally {
      await adminContext.close();
    }
  });

  for (const scenario of [
    { type: 'DINE_IN', paid: false },
    { type: 'COUNTER', paid: false },
    { type: 'DELIVERY', paid: false },
    { type: 'TAKEAWAY', paid: false },
    { type: 'COUNTER', paid: true },
    { type: 'DINE_IN', paid: true },
    { type: 'TAKEAWAY', paid: true },
    { type: 'DELIVERY', paid: true },
  ] as const) {
    test(`${scenario.type} ${scenario.paid ? 'PAID' : 'unpaid'} is served from ${scenario.type === 'DINE_IN' ? '/waiter' : 'POS'} and leaves live TV without financial effects`, async ({ page, browser, baseURL }) => {
      await guardBrowser(page);
      // Distinct real accounts: concurrent logins of one user must not bypass refresh rotation.
      const tvContext = await browser.newContext({ baseURL });
      const tv = await tvContext.newPage();
      try {
        expect(tv.context()).not.toBe(page.context());
        await guardBrowser(tv);
        const admin = await login(tv, 'admin');
        const operator = scenario.type === 'DINE_IN'
          ? await login(page, 'waiter', await createIsolatedWaiter(admin))
          : await login(page, 'cashier');
        await clearIsolatedBacklog(admin);
        await openTv(tv);
        const navigations: string[] = [];
        const tvMutations: string[] = [];
        tv.on('framenavigated', frame => {
          if (frame === tv.mainFrame()) navigations.push(new URL(frame.url()).pathname);
        });
        tv.on('request', request => {
          if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
            tvMutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
          }
        });
        const created = await createOrder(operator, admin, scenario.type, scenario.paid);
        const card = await expectTvOrder(tv, created, operator);
        if (scenario.type === 'DINE_IN' && !scenario.paid) {
          await tv.screenshot({ path: path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'), 'kitchen-tv-isolated-acceptance.png'), fullPage: true });
        }
        let order = await admin.get<Order>(`/orders/${created.id}`);
        expect(order.servedAt).toBeNull();
        expect(order.status).toBe('OPEN');
        if (scenario.paid) {
          if (scenario.type === 'DELIVERY') expectCheckoutQuote(order);
          const ownership = {
            createdById: order.createdById, assignedWaiterId: order.assignedWaiterId, tableId: order.tableId,
          };
          const methods = await admin.get<Array<{ id: string; code: string }>>('/payment-methods');
          const cash = methods.find(method => method.code === 'cash');
          if (!cash) throw new Error('Seeded cash payment method is missing.');
          // Waiters own/serve DINE_IN tickets but do not have checkout permission.
          const checkoutActor = scenario.type === 'DINE_IN' ? admin : operator;
          const checkout = await checkoutActor.post<{ order: Order; sale: Sale }>(`/orders/${order.id}/checkout`, {
            expectedRevision: order.revision,
            payments: [{ paymentMethodId: cash.id, amount: Number(order.subtotal) }],
          });
          expect(checkout.order.id).toBe(created.id);
          expect(checkout.sale.orderTicketId).toBe(created.id);
          expect(checkout.sale.status).toBe('PAID');
          expect(Number(only(checkout.sale.payments).amount)).toBe(Number(order.subtotal));
          order = await admin.get<Order>(`/orders/${created.id}`);
          expect(order.status).toBe('PAID');
          expect(order.paidAt).toBeTruthy();
          expect(order.servedAt).toBeNull();
          expect(order).toMatchObject(ownership);
          expect(order.deliveryWorkflowStatus).toBe(created.deliveryWorkflowStatus);
          if (scenario.type === 'DINE_IN') {
            expect(order.assignedWaiterId).toBe(operator.userId);
            expect(order.createdById).toBe(operator.userId);
          }
          expect((await fullServiceQueue(admin)).some(entry => entry.id === order.id)).toBe(true);
          await expectTvOrder(tv, order, operator);
        }
        let served: Locator;
        if (scenario.type === 'DINE_IN') {
          if (scenario.paid) {
            await page.goto('/waiter');
            // Never select the paid table/cart: serve only from waiter home.
            await expect(page.getByTestId('waiter-save-order')).toHaveCount(0);
            await expect(page.getByPlaceholder('Instrucciones especiales...')).toHaveCount(0);
            const paidCard = paidServiceCard(page, order);
            await expect(paidCard).toHaveCount(1, { timeout: updateTimeout });
            await expect(paidCard).toContainText('Pagada');
            await expect(paidCard).toContainText(`2 ${only(order.items).product.name}`);
            const waiterOrder = (await operator.get<Order[]>('/orders/waiter-active')).find(entry => entry.id === order.id);
            expect(waiterOrder).toMatchObject({ id: order.id, status: 'PAID', assignedWaiterId: operator.userId });
            served = paidCard.getByRole('button', { name: 'SERVIDA', exact: true });
          } else {
            await page.goto(`/waiter?tableId=${encodeURIComponent(order.tableId!)}`);
            await expect(page.getByTestId('waiter-save-order')).toHaveText('Actualizar comanda');
            await expect(page.getByPlaceholder('Instrucciones especiales...')).toHaveValue(order.notes);
            served = page.getByTestId('waiter-save-order').locator('..').getByRole('button', { name: 'SERVIDA', exact: true });
          }
        } else {
          await page.goto('/pos');
          await expect(page.getByTestId('pos-page')).toBeVisible();
          if (scenario.paid) {
            await expect(page.getByRole('region', { name: 'Pagadas pendientes de servir', exact: true })).toHaveCount(0);
            const paidCard = page.getByTestId(`order-card-${order.number.toLowerCase()}`);
            await expect(paidCard).toBeVisible({ timeout: updateTimeout });
            // Integrated cards reuse the existing POS label, not the retired kitchen panel's label.
            const labels = { COUNTER: 'Directa', TAKEAWAY: 'Para llevar', DELIVERY: 'Domicilio' };
            await expect(paidCard).toContainText(labels[scenario.type]);
            await expect(paidCard).toContainText('Pagada');
            const selectedResponse = page.waitForResponse(response => isResponse(response, 'GET', `/orders/${order.id}`));
            await paidCard.click();
            const selected = await selectedResponse;
            expect(selected.status()).toBe(200);
            expect(await selected.json()).toMatchObject({ id: order.id, number: order.number, type: order.type, status: 'PAID', revision: order.revision });
            const details = page.getByTestId('pos-paid-order-details');
            const counterDisplay = order.type === 'COUNTER' || order.type === 'TAKEAWAY';
            await expect(details.getByRole('heading', { level: 2 })).toHaveText(counterDisplay ? 'Mostrador' : order.number);
            if (counterDisplay) await expect(details).not.toContainText(order.number);
            await expect(details).toContainText(`2 ${only(order.items).product.name}`);
            await expect(details).toContainText('Solo lectura');
            await expect(page.getByTestId('pos-delivery-save')).toHaveCount(0);
            // Paid orders are read-only. SERVIDA captures the automatic
            // operational notice; the retired manual request dialog must not return.
            await expect(details.locator('dialog')).toHaveCount(0);
            await expect(details.getByRole('button', { name: 'Solicitar aviso', exact: true, includeHidden: true })).toHaveCount(0);
            await expect(details.locator('input, textarea, select, [contenteditable]:not([contenteditable="false"])')).toHaveCount(0);
            served = details.getByRole('button', { name: 'SERVIDA', exact: true });
          } else {
            await page.getByTestId(`order-card-${order.number.toLowerCase()}`).click();
            await expect(page.getByTestId('pos-cart-qty-hamb-2x1')).toHaveText('2');
            const save = page.getByTestId('pos-delivery-save');
            await expect(save).toBeVisible();
            served = save.locator('..').getByRole('button', { name: 'SERVIDA', exact: true });
          }
        }
        const before = await financialSnapshot(admin);
        expect(before.orderIds).toContain(order.id);
        const queueBeforeServe = await tvQueue(admin);
        const beforeIds = queueBeforeServe.map(entry => entry.id);
        expect(beforeIds).toContain(order.id);
        const remainingIds = beforeIds.filter(id => id !== order.id);
        // Register before SERVIDA so the next confirmed public poll observes removal.
        const removedFromTv = tv.waitForResponse(async response => isTvQueue(response) &&
          !(await publicQueue(response)).some(entry => entry.id === publicId('order', order.id)), { timeout: updateTimeout });
        await clickServed(page, served, order, scenario.paid);
        expect((await publicQueue(await removedFromTv)).map(entry => entry.id),
          'Serving must retain every other pending ticket in FIFO order.').toEqual(remainingIds.map(id => publicId('order', id)));
        await expect(card).toHaveCount(0, { timeout: updateTimeout });
        // Keep the application warning check, excluding Next's global route announcer.
        await expect(tv.locator('main').getByRole('alert')).toHaveCount(0);
        if (scenario.paid) {
          if (scenario.type === 'DINE_IN') {
            await expect(paidServiceCard(page, order)).toHaveCount(0, { timeout: updateTimeout });
          } else {
            await expect(page.getByTestId(`order-card-${order.number.toLowerCase()}`)).toHaveCount(0, { timeout: updateTimeout });
            await expect(page.getByTestId('pos-paid-order-details')).toContainText('Servida');
          }
        }
        expect(navigations, 'TV must update from its own polling/stream, never navigation or reload.').toEqual([]);
        expect(tvMutations, 'The independent TV browser must remain read-only.').toEqual([]);
        expect((await tvQueue(admin)).map(entry => entry.id)).toEqual(remainingIds);
        const persisted = await admin.get<Order>(`/orders/${order.id}`);
        expect(persisted.status).toBe(scenario.paid ? 'PAID' : 'SERVED');
        expect(persisted.revision).toBe(order.revision + 1);
        expect(Number.isFinite(Date.parse(persisted.servedAt ?? ''))).toBe(true);
        expect(preservedOrder(persisted)).toEqual(preservedOrder(order));
        expect(await financialSnapshot(admin)).toEqual(before);
        // A second real read proves this was persisted, not just an optimistic UI removal.
        expect(await admin.get<Order>(`/orders/${order.id}`)).toMatchObject({
          id: order.id, status: persisted.status, revision: persisted.revision, servedAt: persisted.servedAt,
        });
      } finally {
        await tvContext.close();
        expect(browserFailures.get(page)).toEqual([]);
        expect(browserFailures.get(tv)).toEqual([]);
      }
    });
  }

  test('normal waiter update on the same served mixed table sends only new food to TV, preserves the full bill and sounds once per round', async ({ page, browser, baseURL }) => {
    await guardBrowser(page);
    const tvContext = await browser.newContext({ baseURL });
    const tv = await tvContext.newPage();
    const fixtures: Order[] = [];
    let admin: Session | undefined;
    const queuePattern = '**/kitchen-display/snapshot';
    let failedReads = 0;
    const abortQueue = async (route: import('@playwright/test').Route) => {
      failedReads++;
      await route.abort('connectionfailed');
    };
    try {
      await guardBrowser(tv);
      await instrumentNativeAudio(tv);
      admin = await login(tv, 'admin');
      const waiter = await login(page, 'waiter', await createIsolatedWaiter(admin));
      await clearIsolatedBacklog(admin);
      const financialBefore = await financialSnapshot(admin);
      const catalog = await admin.get<Product[]>('/products/sellable');
      const food = catalog.find(product => product.code === 'HAMB-2X1');
      const drink = catalog.find(product => product.code === 'CC-ORG-400');
      if (!food || !drink) throw new Error('The official seed must provide the canonical prepared burger and beverage.');
      expect(food).toMatchObject({ kind: 'PREPARED', category: { slug: 'hamburguesas' } });
      expect(drink).toMatchObject({ kind: 'DIRECT_STOCK', category: { slug: 'bebidas' } });
      const created = await createOrder(waiter, admin, 'DINE_IN', false, {
        notes: 'Preparar sin sal.', itemNotes: ['Sin cebolla.'],
      });
      fixtures.push(created);
      // Real waiter-authorized replacement, the same PUT route used by normal item editing.
      const mixed = await waiter.put<Order>(`/orders/${created.id}/items`, {
        expectedRevision: created.revision,
        items: [
          { productId: food.id, quantity: 2, unitPrice: Number(food.salePrice), notes: 'Sin cebolla.' },
          { productId: drink.id, quantity: 1, unitPrice: Number(drink.salePrice), notes: 'Bebida fria.' },
        ],
      });
      expect(mixed).toMatchObject({ id: created.id, tableId: created.tableId, revision: created.revision + 1 });
      for (const item of mixed.items) expect(item.product).not.toHaveProperty('costPrice');
      const foodLine = only(mixed.items.filter(item => item.productId === food.id));
      const drinkLine = only(mixed.items.filter(item => item.productId === drink.id));
      const expectFullBill = (order: Order, foodQuantity: number) => {
        expect(order.items).toHaveLength(2);
        for (const [original, quantity] of [[foodLine, foodQuantity], [drinkLine, 1]] as const) {
          const line = only(order.items.filter(item => item.productId === original.productId));
          expect(line).toMatchObject({ notes: original.notes, modifiersSnapshot: original.modifiersSnapshot });
          expect(Number(line.quantity)).toBe(quantity);
          expect(Number(line.unitPrice)).toBe(Number(original.unitPrice));
          expect(Number(line.totalPrice)).toBe(Number(original.unitPrice) * quantity);
        }
        expect(Number(order.subtotal)).toBe(Number(food.salePrice) * foodQuantity + Number(drink.salePrice));
        expect(Number(order.manualCharge)).toBe(0);
        expect(Number(order.discount)).toBe(0);
        expect(Number(order.deliveryFee)).toBe(0);
        expect(order).toMatchObject({
          id: created.id, number: created.number, tableId: created.tableId, type: 'DINE_IN',
          assignedWaiterId: waiter.userId, createdById: waiter.userId,
          cashSessionId: created.cashSessionId, notes: mixed.notes,
          customerName: mixed.customerName, customerPhone: mixed.customerPhone,
          paidAt: null, cancelledAt: null,
        });
      };
      expect(Number(foodLine.unitPrice)).toBe(Number(food.salePrice));
      expect(Number(drinkLine.unitPrice)).toBe(Number(drink.salePrice));
      expectFullBill(mixed, 2);
      // This younger ticket must lead when the older table opens its next round.
      const younger = await createOrder(admin, admin, 'COUNTER', false, { notes: 'Sin sal.', itemNotes: ['Salsa aparte.'] });
      fixtures.push(younger);
      const initialQueue = await tvQueue(admin);
      expect(initialQueue.map(order => order.id)).toEqual([mixed.id, younger.id]);
      const firstRound = initialQueue[0]!;
      expect(firstRound.kitchenRoundId).toBeTruthy();
      expect(Number(only(firstRound.items).quantity)).toBe(2);
      expect((await fullServiceQueue(admin)).find(order => order.id === mixed.id)?.items).toHaveLength(2);
      await openTv(tv);
      await expectFixedBoard(tv, initialQueue, 2);
      await expect(tvTicket(tv, mixed)).toContainText(`2 x ${food.name}`);
      await expect(tv.locator('body')).not.toContainText(drink.name);
      const sound = tv.getByRole('status').filter({ hasText: 'Sonido:' });
      await expect(sound).toContainText(/Sonido: (listo|requiere activacion)/, { timeout: 5000 });
      if ((await nativeAudio(tv)).states.includes('suspended')) {
        await tv.getByRole('button', { name: 'Activar sonido', exact: true }).click();
      }
      await expect(sound).toContainText('Sonido: listo');
      await confirmedRefreshes(tv, 1, 0);
      const tvMutations: string[] = [];
      const navigations: string[] = [];
      tv.on('request', request => {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) tvMutations.push(request.method());
      });
      tv.on('framenavigated', frame => { if (frame === tv.mainFrame()) navigations.push(frame.url()); });
      await page.goto(`/waiter?tableId=${encodeURIComponent(mixed.tableId!)}`);
      const save = page.getByTestId('waiter-save-order');
      await expect(save).toHaveText('Actualizar comanda');
      await expect(page.getByPlaceholder('Instrucciones especiales...')).toHaveValue(mixed.notes);
      const beforeServe = await admin.get<Order>(`/orders/${mixed.id}`);
      expectFullBill(beforeServe, 2);
      await clickServed(page, save.locator('..').getByRole('button', { name: 'SERVIDA', exact: true }), beforeServe, false);
      await expect(tvTicket(tv, mixed)).toHaveCount(0, { timeout: updateTimeout });
      const served = await admin.get<Order>(`/orders/${mixed.id}`);
      expect(served.status).toBe('SERVED');
      expect(Number.isFinite(Date.parse(served.servedAt ?? ''))).toBe(true);
      expect(preservedOrder(served)).toEqual(preservedOrder(beforeServe));
      // Reopen the ordinary table composer, not the separate additions action.
      await page.goto(`/waiter?tableId=${encodeURIComponent(mixed.tableId!)}`);
      await expect(save).toHaveText('Actualizar comanda');
      const waiterLine = (product: Product) => page.getByText(product.name, { exact: true }).locator('..')
        .filter({ has: page.getByRole('button', { name: `Reducir ${product.name}`, exact: true }) });
      await expect(waiterLine(food)).toHaveCount(1);
      await expect(waiterLine(food).getByText('2', { exact: true })).toBeVisible();
      await expect(waiterLine(drink).getByText('1', { exact: true })).toBeVisible();
      await waiterLine(food).getByRole('button', { name: `Aumentar ${food.name}`, exact: true }).click();
      await expect(waiterLine(food).getByText('3', { exact: true })).toBeVisible();
      const mutations: string[] = [];
      const observe = (request: Request) => {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) {
          mutations.push(`${request.method()} ${new URL(request.url()).pathname.replace(/^\/api(?=\/)/, '')}`);
        }
      };
      page.on('request', observe);
      try {
        const pending = page.waitForResponse(response => isResponse(response, 'POST', '/orders/waiter-sync'));
        await save.click();
        const response = await pending;
        expect(response.status()).toBe(201);
        const body = response.request().postDataJSON();
        expect(body).toMatchObject({ orderId: mixed.id, tableId: mixed.tableId, expectedRevision: served.revision });
        expect(body.items).toHaveLength(2);
        expect(body.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ productId: food.id, quantity: 3, unitPrice: Number(foodLine.unitPrice) }),
          expect.objectContaining({ productId: drink.id, quantity: 1, unitPrice: Number(drinkLine.unitPrice) }),
        ]));
        expect(await response.json()).toMatchObject({ id: mixed.id, number: mixed.number, revision: served.revision + 1 });
        expect(mutations).toEqual(['POST /orders/waiter-sync']);
      } finally {
        page.off('request', observe);
      }
      const updated = await admin.get<Order>(`/orders/${mixed.id}`);
      expect(updated).toMatchObject({ status: 'OPEN', servedAt: null, revision: served.revision + 1 });
      expectFullBill(updated, 3);
      const queue = await tvQueue(admin);
      expect(queue.map(order => order.id)).toEqual([younger.id, mixed.id]);
      const round = queue[1]!;
      expect(round.kitchenRoundId).toBeTruthy();
      expect(round.kitchenRoundId).not.toBe(firstRound.kitchenRoundId);
      expect(round.openedAt).toBe(firstRound.openedAt);
      expect(Date.parse(round.kitchenPendingSince!)).toBeGreaterThanOrEqual(Date.parse(served.servedAt!));
      expect(round).toMatchObject({ id: mixed.id, number: mixed.number,
        table: { label: mixed.table?.label }, revision: updated.revision });
      const pendingFood = only(round.items);
      expect(pendingFood).toMatchObject({ productId: food.id, notes: foodLine.notes });
      expect(Number(pendingFood.quantity)).toBe(1);
      for (const key of ['customerName', 'customerPhone', 'deliveryReference', 'deliveryCustomer', 'subtotal',
        'cashSessionId', 'sale', 'payments', 'orderCheckout', 'paymentIntents', 'kitchenServedSnapshot']) {
        expect(round).not.toHaveProperty(key);
      }
      expect(pendingFood).not.toHaveProperty('unitPrice');
      expect(pendingFood).not.toHaveProperty('totalPrice');
      expect(Object.keys(pendingFood.product).sort()).toEqual(['category', 'code', 'name']);
      expect(pendingFood.product.category).toEqual({ slug: food.category.slug });
      await expectFixedBoard(tv, queue, 2);
      await expect(tvTicket(tv, mixed)).toContainText(`1 x ${food.name}`);
      await expect(tvTicket(tv, mixed)).not.toContainText(`3 x ${food.name}`);
      await expect(tv.locator('body')).not.toContainText(drink.name);
      await expect(tv.locator('body')).not.toContainText('Bebida fria.');
      for (const value of [mixed.customerName, mixed.customerPhone]) {
        if (value) await expect(tv.locator('body')).not.toContainText(value);
      }
      await expectStarts(tv, 1); // Same order ID, but a genuinely new pending round.
      await confirmedRefreshes(tv, 2, 1);
      await tv.route(queuePattern, abortQueue);
      await expect(tv.locator('main').getByRole('alert')).toContainText('No se pudo confirmar la cola', { timeout: updateTimeout });
      expect(failedReads).toBeGreaterThan(0);
      await expectStarts(tv, 1);
      await tv.unroute(queuePattern, abortQueue);
      await expectQueueContains(tv, mixed.id);
      await expect(tv.locator('main').getByRole('alert')).toHaveCount(0);
      await confirmedRefreshes(tv, 2, 1); // Recovery and duplicate snapshots cannot replay this round.
      expect((await tvQueue(admin)).find(order => order.id === mixed.id)?.kitchenRoundId).toBe(round.kitchenRoundId);
      const full = only((await fullServiceQueue(admin)).filter(order => order.id === mixed.id));
      expect(full.items).toHaveLength(2);
      expect(Number(only(full.items.filter(item => item.productId === food.id)).quantity)).toBe(3);
      expect(Number(only(full.items.filter(item => item.productId === drink.id)).quantity)).toBe(1);
      await page.goto(`/waiter?tableId=${encodeURIComponent(mixed.tableId!)}`);
      await expect(save).toHaveText('Actualizar comanda');
      await expect(waiterLine(food).getByText('3', { exact: true })).toBeVisible();
      await expect(waiterLine(drink).getByText('1', { exact: true })).toBeVisible();
      const posContext = await browser.newContext({ baseURL });
      const pos = await posContext.newPage();
      try {
        await guardBrowser(pos);
        await login(pos, 'admin');
        await pos.goto('/pos');
        await expect(pos.getByTestId('pos-page')).toBeVisible();
        await pos.getByTestId(`order-card-${mixed.number.toLowerCase()}`).click();
        await expect(pos.getByTestId('pos-cart-qty-hamb-2x1')).toHaveText('3');
        await expect(pos.getByTestId('pos-cart-qty-cc-org-400')).toHaveText('1');
        for (const product of [food, drink]) {
          await expect(pos.getByRole('textbox', { name: `Precio de ${product.name}`, exact: true }))
            .toHaveValue(new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 }).format(Number(product.salePrice)));
        }
        expect(browserFailures.get(pos)).toEqual([]);
      } finally {
        await posContext.close();
      }
      const after = await financialSnapshot(admin);
      expect({ ...after, orderIds: financialBefore.orderIds }).toEqual(financialBefore);
      expect(after.orderIds).toEqual([...financialBefore.orderIds, mixed.id, younger.id].sort());
      expectFullBill(await admin.get<Order>(`/orders/${mixed.id}`), 3);
      expect(tvMutations).toEqual([]);
      expect(navigations).toEqual([]);
    } finally {
      await tv.unroute(queuePattern, abortQueue);
      if (admin) {
        const pending = await fullServiceQueue(admin);
        await serveFixtures(admin, fixtures.filter(order => pending.some(entry => entry.id === order.id)));
      }
      await tvContext.close();
      expect(browserFailures.get(page)).toEqual([]);
      expect(browserFailures.get(tv)).toEqual([]);
    }
  });

  for (const viewport of [
    { width: 1280, height: 720, reducedMotion: false },
    { width: 1920, height: 1080, reducedMotion: false },
    { width: 3840, height: 2160, reducedMotion: false },
    { width: 1920, height: 1080, reducedMotion: true },
  ]) {
    test(viewport.height + 'p' + (viewport.reducedMotion ? ' reduced-motion' : '') +
      ': equal FIFO cards grow for two, fill rows up to capacity and admit overflow only on SERVIDA', async ({ page, browser, baseURL }) => {
      const size = { width: viewport.width, height: viewport.height };
      await page.setViewportSize(size);
      await guardBrowser(page);
      const admin = await login(page, 'admin');
      await clearIsolatedBacklog(admin);
      // The anonymous TV must not remove the authenticated POS session.
      const tvContext = await browser.newContext({ baseURL });
      const tv = await tvContext.newPage();
      await tv.setViewportSize(size);
      await tv.emulateMedia({ reducedMotion: viewport.reducedMotion ? 'reduce' : 'no-preference' });
      await guardBrowser(tv);
      const fixtures: Order[] = [];
      let servedId: string | undefined;
      const evidence = 'kds-' + viewport.width + 'x' + viewport.height + (viewport.reducedMotion ? '-reduced-motion' : '');
      const capture = (label: string) => tv.screenshot({ fullPage: false,
        path: path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'), evidence + '-' + label + '.png') });
      const add = async () => fixtures.push(await createOrder(admin, admin, 'COUNTER', false, {
        customerName: 'Cliente de prueba', notes: 'Cocinar sin sal.', itemNotes: ['Salsa aparte.'],
      }));
      try {
        await add();
        await add();
        await tv.clock.install();
        await openTv(tv);
        await tv.evaluate(() => document.fonts.ready);
        const two = await expectFixedBoard(tv, await tvQueue(admin), 2);
        expect(two.columns).toBe(2);
        expect(two.rows).toBe(1);
        await capture('two-cards');
        for (let index = 2; index < 12; index++) await add();
        const queue = await tvQueue(admin);
        expect(queue.map(order => order.id)).toEqual(fixtures.map(order => order.id));
        const dense = await expectFixedBoard(tv, queue);
        // On a 720px-high display, preserve minimum 32px headings and readable
        // untruncated notes instead of forcing an undersized second row.
        if (viewport.height >= 1080) expect(dense.rows).toBeGreaterThan(1);
        else expect(dense.rows).toBe(1);
        if (viewport.height === 720) {
          // Readability limits cap the board at two full-size tickets in 720p.
          // Additional orders must wait FIFO, never shrink or clip those cards.
          expect(dense.capacity).toBe(two.capacity);
          expect(dense.tickets[0]!.bounds).toEqual(two.tickets[0]!.bounds);
        } else {
          expect(two.tickets[0]!.bounds.width * two.tickets[0]!.bounds.height)
            .toBeGreaterThan(dense.tickets[0]!.bounds.width * dense.tickets[0]!.bounds.height * 2);
        }
        await capture('twelve-orders');
        await add();
        await add();
        const overflowQueue = await tvQueue(admin);
        expect(overflowQueue).toHaveLength(14);
        const overflow = await expectFixedBoard(tv, overflowQueue, dense.capacity);
        expect([overflow.columns, overflow.rows]).toEqual([dense.columns, dense.rows]);
        expect(overflow.tickets.map(ticket => ticket.bounds)).toEqual(dense.tickets.map(ticket => ticket.bounds));
        for (const waiting of overflowQueue.slice(dense.capacity)) await expect(tvTicket(tv, waiting)).toHaveCount(0);
        await capture('overflow');
        const before = await financialSnapshot(admin);
        const navigations: string[] = [];
        const mutations: string[] = [];
        tv.on('framenavigated', frame => { if (frame === tv.mainFrame()) navigations.push(frame.url()); });
        tv.on('request', request => {
          if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) mutations.push(request.method());
        });
        // Observe real native animations and fixed DOM identities, never replace Element.animate.
        const boardHandle = await tv.getByTestId('kitchen-page').elementHandle();
        const nextHeader = await tvTicket(tv, overflowQueue[1]!).getByTestId('kitchen-ticket-header').elementHandle();
        const nextBadge = await tvTicket(tv, overflowQueue[1]!).getByText('SIGUIENTE', { exact: true }).elementHandle();
        const animations = await tv.evaluateHandle(() => {
          const board = document.querySelector('[data-testid="kitchen-page"]')!;
          const observed: number[] = [];
          const observer = new MutationObserver(() => {
            for (const animation of board.getAnimations({ subtree: true })) {
              if (animation.effect instanceof KeyframeEffect &&
                animation.effect.target instanceof HTMLElement &&
                animation.effect.target.dataset.testid === 'kitchen-ticket') {
                observed.push(Number(animation.effect.getTiming().duration));
              }
            }
          });
          observer.observe(board, { childList: true, subtree: true, attributes: true });
          return { observed, observer };
        });
        try {
          // Real polling and two real 12-second content ticks cannot rotate the queue.
          await tv.clock.pauseAt(await tv.evaluate(() => Date.now() + 1000));
          for (let tick = 0; tick < 2; tick++) {
            await advanceKitchenContentTick(tv);
            const stable = await expectFixedBoard(tv, overflowQueue, dense.capacity);
            expect(stable.tickets.map(ticket => ticket.bounds)).toEqual(overflow.tickets.map(ticket => ticket.bounds));
            expect(await boardHandle!.evaluate(node => node.isConnected)).toBe(true);
          }
          expect(await animations.evaluate(probe => probe.observed), 'Polling/content must not restart movement.').toEqual([]);
          await tv.clock.resume();
          const original = await admin.get<Order>('/orders/' + overflowQueue[0]!.id);
          await page.goto('/pos');
          await expect(page.getByTestId('pos-page')).toBeVisible();
          await page.getByTestId('order-card-' + original.number.toLowerCase()).click();
          const served = page.getByTestId('pos-delivery-save').locator('..').getByRole('button', { name: 'SERVIDA', exact: true });
          const removal = tv.waitForResponse(async response => isTvQueue(response) &&
            !(await publicQueue(response)).some(order => order.id === publicId('order', original.id)), { timeout: updateTimeout });
          await clickServed(page, served, original, false);
          servedId = original.id;
          const snapshot = await publicQueue(await removal);
          expect(snapshot.map(order => order.id)).toEqual(overflowQueue.slice(1).map(order => publicId('order', order.id)));
          const compacted = await expectFixedBoard(tv, overflowQueue.slice(1), dense.capacity);
          expect(compacted.waiting).toBe(overflow.waiting - 1);
          await expect(tvTicket(tv, original)).toHaveCount(0);
          await expect(tvTicket(tv, overflowQueue[dense.capacity]!)).toBeInViewport({ ratio: 1 });
          await expect(tvTicket(tv, overflowQueue[dense.capacity + 1]!)).toHaveCount(0);
          expect(await boardHandle!.evaluate(node => node.isConnected)).toBe(true);
          expect(await nextHeader!.evaluate(node => node.isConnected &&
            node.closest('[data-order-id]')?.getAttribute('data-order-id'))).toBe(publicId('order', overflowQueue[1]!.id));
          expect(await nextBadge!.evaluate(node => node.isConnected && node.textContent)).toBe('L\u00cdDER');
          // The former second card becomes first, and the next row flows into the preceding row.
          expect(compacted.tickets[0]!.id).toBe(overflow.tickets[1]!.id);
          expect(compacted.tickets[0]!.bounds).toEqual(overflow.tickets[0]!.bounds);
          expect(compacted.tickets[0]!.bounds.x).toBeLessThan(overflow.tickets[1]!.bounds.x);
          const lastAdmitted = compacted.tickets[dense.columns - 1]!;
          expect(lastAdmitted.id).toBe(publicId('order', overflowQueue[dense.columns]!.id));
          if (dense.rows > 1) {
            // A genuine second row crosses upward into the vacated row-one slot.
            expect(lastAdmitted.bounds.y).toBeLessThan(overflow.tickets[dense.columns]!.bounds.y);
          } else {
            // 720p has exactly one readable row: the first waiting order enters
            // its final column, with no fictional second-row ticket to inspect.
            expect(dense.capacity).toBe(dense.columns);
            expect(compacted.rows).toBe(1);
            expect(lastAdmitted.bounds).toEqual(overflow.tickets[dense.columns - 1]!.bounds);
          }
          const durations = await animations.evaluate(probe => probe.observed);
          if (viewport.reducedMotion) expect(durations, 'Reduced motion must still compact, without native movement.').toEqual([]);
          else {
            expect(durations.length, 'Queue identity changes must produce observable native movement.').toBeGreaterThan(0);
            expect(durations.every(duration => duration === 260)).toBe(true);
          }
          const persisted = await admin.get<Order>('/orders/' + original.id);
          expect(persisted).toMatchObject({ id: original.id, status: 'SERVED', revision: original.revision + 1 });
          expect(Number.isFinite(Date.parse(persisted.servedAt ?? ''))).toBe(true);
          expect(preservedOrder(persisted)).toEqual(preservedOrder(original));
          expect(await financialSnapshot(admin)).toEqual(before);
          expect((await tvQueue(admin)).map(order => publicId('order', order.id))).toEqual(snapshot.map(order => order.id));
          expect(navigations).toEqual([]);
          expect(mutations).toEqual([]);
          await expect(tv.locator('main').getByRole('alert')).toHaveCount(0);
          await capture('compacted');
        } finally {
          await animations.evaluate(probe => probe.observer.disconnect());
          await animations.dispose();
          await tv.clock.resume();
        }
      } finally {
        await tvContext.close();
        await serveFixtures(admin, fixtures.filter(order => order.id !== servedId));
        expect(browserFailures.get(tv)).toEqual([]);
        expect(browserFailures.get(page)).toEqual([]);
      }
    });
  }

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 3840, height: 2160 },
  ]) {
    test(viewport.height + 'p: complete tickets retain exact notes and fixed FIFO identity without internal pages', async ({ page }) => {
      await page.setViewportSize(viewport);
      await guardBrowser(page);
      const admin = await login(page, 'admin');
      await clearIsolatedBacklog(admin);
      const fixtures: Order[] = [];
      try {
        const instruction = [
          'sin cebolla y queso y ajo y lechuga y tomate y mantequilla y pepinillos y tocineta',
          'sin cebolla caramelizada y queso cheddar y salsa de ajo y champiñones y guacamole',
          'con aguacate y cebolla cruda y salsa de tomate y pepinillos y mantequilla y pimienta',
          'con salsa bbq y lechuga y tomate y mostaza y tocineta y mayonesa y champiñones',
        ];
        const safeOrderNote = instruction.join(' · ');
        const long = await createOrder(admin, admin, 'TAKEAWAY', false, {
          customerName: 'Cliente de prueba con un nombre compuesto y varios apellidos excepcionalmente largos para comprobar la lectura',
          notes: `${instruction.join('; ')}; dirección confidencial`,
          itemNotes: Array.from({ length: 3 }, (_, index) => [...instruction.slice(index), ...instruction.slice(0, index)].join('; ')),
        });
        fixtures.push(long);
        for (let index = 1; index < 13; index++) fixtures.push(await createOrder(admin, admin, 'COUNTER', false, {
          notes: 'Cocinar sin sal.', itemNotes: ['Salsa aparte.'],
        }));
        const queue = await tvQueue(admin);
        expect(queue.map(order => order.id)).toEqual(fixtures.map(order => order.id));
        for (const fixture of fixtures) expect(await admin.get<Order>('/orders/' + fixture.id)).toEqual(fixture);
        const before = await financialSnapshot(admin);
        await page.clock.install();
        await openTv(page);
        await page.evaluate(() => document.fonts.ready);
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
        const initial = await expectFixedBoard(page, queue);
        expect(initial.capacity).toBeLessThan(12);
        const card = tvTicket(page, long);
        await expect(card).toHaveCount(1);
        await expect(card).not.toHaveAttribute('data-parts');
        const headers = await page.getByTestId('kitchen-page').getByTestId('kitchen-ticket-header').elementHandles();
        const board = await page.getByTestId('kitchen-page').elementHandle();
        const sources = new Map<string, Map<number, string>>();
        // There is no manual control or global page counter in this acceptance.
        // All source text stays mounted through refreshes and reading time.
        {
          const current = await expectFixedBoard(page, queue, initial.capacity);
          expect(current.tickets.map(ticket => ticket.bounds)).toEqual(initial.tickets.map(ticket => ticket.bounds));
          expect(current.tickets.map(ticket => ticket.header)).toEqual(initial.tickets.map(ticket => ticket.header));
          expect(await board!.evaluate(node => node.isConnected)).toBe(true);
          for (const header of headers) expect(await header.evaluate(node => node instanceof HTMLElement &&
            node.isConnected && node.getBoundingClientRect().height > 0)).toBe(true);
          const ticket = current.tickets[0]!;
          expect(ticket.id).toBe(publicId('order', long.id));
          expect(ticket.title).toBe('Para llevar');
          const customer = card.getByTestId('kitchen-ticket-customer');
          await expect(customer).toHaveCount(1);
          await expect(customer).toHaveText(`Cliente: ${long.customerName!}`);
          await expect(customer).toBeVisible();
          await expect(card).not.toContainText('dirección confidencial');
          const customerBounds = await customer.boundingBox();
          const serviceBounds = await card.getByText('Para empacar', { exact: true }).boundingBox();
          expect(customerBounds).not.toBeNull();
          expect(serviceBounds).not.toBeNull();
          expect(customerBounds!.y).toBeGreaterThanOrEqual(serviceBounds!.y + serviceBounds!.height - 1);
          await expect(card.getByRole('article')).toHaveAccessibleName('Comanda Para llevar, turno 1');
          await expect(card.getByTestId('kitchen-ticket-header')).not.toContainText(/Referencia|CMD-/);
          expect(ticket.context).toEqual([]);
          for (const block of ticket.blocks) {
            expect(Number.isInteger(block.offset) && block.offset >= 0).toBe(true);
            const chunks = sources.get(block.source) ?? new Map<number, string>();
            expect(chunks.has(block.offset), 'No source range may repeat in one internal cycle.').toBe(false);
            chunks.set(block.offset, block.text);
            sources.set(block.source, chunks);
          }
          await page.screenshot({ fullPage: false, path: path.join(requiredEnv('EPHEMERAL_EVIDENCE_DIR'),
            'kds-' + viewport.width + 'x' + viewport.height + '-complete-ticket.png') });
          await advanceKitchenContentTick(page);
        }
        await expect(card).not.toHaveAttribute('data-part');
        const expected = new Map<string, string>([[publicId('order', long.id) + ':note', 'Nota de comanda: ' + safeOrderNote + ' · Consultar indicaciones en el POS']]);
        for (const item of long.items) {
          expected.set(publicId('item', item.id) + ':item', '2 x ' + item.product.name);
          expected.set(publicId('item', item.id) + ':note', 'Nota de producto: ' + item.notes!.replaceAll('; ', ' · '));
        }
        expect([...sources.keys()].sort()).toEqual([...expected.keys()].sort());
        for (const [source, text] of expected) {
          const chunks = [...sources.get(source)!.entries()].sort(([a], [b]) => a - b);
          let offset = 0;
          for (const [start, chunk] of chunks) {
            expect(start, 'Internal continuation must not omit/duplicate even whitespace or newlines.').toBe(offset);
            offset += chunk.length;
          }
          expect(chunks.map(([, chunk]) => chunk).join('')).toBe(text);
        }
        const wrapped = await expectFixedBoard(page, queue, initial.capacity);
        expect(wrapped.tickets.map(ticket => ticket.bounds)).toEqual(initial.tickets.map(ticket => ticket.bounds));
        await expect(tvTicket(page, fixtures[12]!)).toHaveCount(0);
        expect((await tvQueue(admin)).map(order => order.id)).toEqual(queue.map(order => order.id));
        expect(await financialSnapshot(admin)).toEqual(before);
        for (const fixture of fixtures) expect(await admin.get<Order>('/orders/' + fixture.id)).toEqual(fixture);
      } finally {
        await page.clock.resume();
        await serveFixtures(admin, fixtures);
        expect(browserFailures.get(page)).toEqual([]);
      }
    });
  }

  test('native WebAudio stays truthful when autoplay is blocked and recovers through the audio button', async ({ browser, baseURL }) => {
    // Restrictive policy, never --autoplay-policy=no-user-gesture-required.
    const restricted = await browser.browserType().launch({ args: ['--autoplay-policy=document-user-activation-required'] });
    const context = await restricted.newContext({ baseURL });
    // Snapshot tracing itself evaluates the document with userGesture:true.
    // Restart without DOM snapshots only for this native permission probe;
    // preserve trace collection/teardown and all other contexts' full traces.
    // CDP observations below grant no gesture.
    await context.tracing.stop();
    await context.tracing.start({ snapshots: false, screenshots: true, sources: true });
    const operatorPage = await context.newPage();
    let tv: Page | undefined;
    let admin: Session | undefined;
    const fixtures: Order[] = [];
    try {
      await guardBrowser(operatorPage);
      await instrumentNativeAudio(operatorPage);
      admin = await login(operatorPage, 'admin');
      await clearIsolatedBacklog(admin);
      await operatorPage.goto('/pos');
      await expect(operatorPage.getByTestId('pos-page')).toBeVisible();
      expect((await nativeAudio(operatorPage)).created).toBe(0);
      fixtures.push(await createOrder(admin, admin, 'COUNTER', false));
      // Exercise the guest board while retaining the setup client's bearer token.
      await prepareGuestKitchen(operatorPage);
      tv = await context.newPage();
      await guardBrowser(tv);
      await instrumentNativeAudio(tv);
      const firstQueue = tv.waitForResponse(isTvQueue, { timeout: updateTimeout });
      await tv.goto('/cocina');
      await firstQueue;
      // No locator assertion or page.evaluate on this document before setup.
      await expect.poll(async () => (await nativeAudio(tv!)).status, { timeout: 5000 })
        .toContain('Sonido: requiere activacion');
      const blocked = await nativeAudio(tv);
      expect(blocked.hasBeenActive).toBe(false);
      expect(blocked.created).toBeGreaterThan(0);
      expect(blocked.states).toContain('suspended');
      await expectStarts(tv, 0);
      fixtures.push(await createOrder(admin, admin, 'COUNTER', false));
      await expectQueueContains(tv, fixtures[1]!.id);
      await confirmedRefreshes(tv, 1, 0);
      const beforeSetup = await nativeAudio(tv);
      expect(beforeSetup.hasBeenActive).toBe(false);
      expect(beforeSetup.status).toContain('Sonido: requiere activacion');
      expect(beforeSetup.setupTarget).not.toBeNull();
      if (!beforeSetup.setupTarget) throw new Error('The audio activation button must remain visible.');
      // Trusted input on the real audio activation button.
      // This is a restrictive-policy recovery test, not proof of no-gesture autoplay.
      await tv.mouse.click(beforeSetup.setupTarget.x, beforeSetup.setupTarget.y);
      await expect.poll(async () => (await nativeAudio(tv!)).status).toContain('Sonido: listo');
      expect((await nativeAudio(tv)).hasBeenActive).toBe(true);
      expect((await nativeAudio(tv)).setupTarget).toBeNull();
      expect((await nativeAudio(tv)).resumes.some(resume => resume.active)).toBe(true);
      await confirmedRefreshes(tv, 2, 0); // Setup cannot replay the initial/blocked backlog.
      const before = await financialSnapshot(admin);
      const arrival = await createOrder(admin, admin, 'COUNTER', false);
      fixtures.push(arrival);
      await expectQueueContains(tv, arrival.id);
      await expectStarts(tv, 1);
      const transition = await admin.post<{ status: string; revision: number }>(`/orders/${arrival.id}/kitchen-transition`, {
        action: 'START_PREPARATION', expectedRevision: arrival.revision,
      });
      expect(transition).toMatchObject({ status: 'IN_PREPARATION', revision: arrival.revision + 1 });
      await confirmedRefreshes(tv, 2, 1); // Same ID through repeated real snapshots.
      const burst = await Promise.all((['COUNTER', 'TAKEAWAY'] as const).map(type =>
        createOrder(admin!, admin!, type, false).then(order => { fixtures.push(order); return order; })));
      await expectQueueContains(tv, burst[1]!.id);
      await expectStarts(tv, 3);
      await confirmedRefreshes(tv, 2, 3);
      expect((await nativeAudio(tv)).peak, 'Burst arrivals must play serially, not overlap.').toBe(1);
      const after = await financialSnapshot(admin);
      expect({ ...after, orderIds: before.orderIds }).toEqual(before);
      expect(after.orderIds).toEqual([...before.orderIds, arrival.id, ...burst.map(order => order.id)].sort());
      // Restore a real staff session before checking audio outside the guest board.
      await prepareGuestKitchen(tv);
      await login(tv, 'admin');
      await tv.goto('/pos');
      await expect(tv.getByTestId('pos-page')).toBeVisible();
      expect((await nativeAudio(tv)).created).toBe(0);
    } finally {
      if (admin) await serveFixtures(admin, fixtures);
      if (tv) expect(browserFailures.get(tv)).toEqual([]);
      expect(browserFailures.get(operatorPage)).toEqual([]);
      await context.close();
      await restricted.close();
    }
  });

  test('configured kitchen browser starts native audio without a click or setup control', async ({ browser, baseURL }) => {
    const configured = await browser.browserType().launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    const context = await configured.newContext({ baseURL });
    await context.tracing.stop();
    await context.tracing.start({ snapshots: false, screenshots: true, sources: true });
    const operatorPage = await context.newPage();
    const kitchen = await context.newPage();
    const fixtures: Order[] = [];
    let admin: Session | undefined;
    try {
      await guardBrowser(operatorPage);
      await guardBrowser(kitchen);
      admin = await login(operatorPage, 'admin');
      await clearIsolatedBacklog(admin);
      await instrumentNativeAudio(kitchen);
      await prepareGuestKitchen(operatorPage);
      const firstRead = kitchen.waitForResponse(isTvQueue);
      await kitchen.goto('/cocina');
      await firstRead;
      await expect.poll(async () => (await nativeAudio(kitchen)).status).toContain('Sonido: listo');
      const automatic = await nativeAudio(kitchen);
      expect(automatic.hasBeenActive).toBe(false);
      expect(automatic.states).toContain('running');
      expect(automatic.setupTarget).toBeNull();
      expect(automatic.starts).toHaveLength(0);
      fixtures.push(await createOrder(admin, admin, 'COUNTER', false));
      await expectStarts(kitchen, 1);
      await confirmedRefreshes(kitchen, 2, 1);
      expect((await nativeAudio(kitchen)).hasBeenActive).toBe(false);
      await expect(kitchen.getByRole('button', { name: 'Activar sonido', exact: true })).toHaveCount(0);
    } finally {
      if (admin) await serveFixtures(admin, fixtures);
      expect(browserFailures.get(kitchen)).toEqual([]);
      expect(browserFailures.get(operatorPage)).toEqual([]);
      await context.close();
      await configured.close();
    }
  });

  test('failed public polls recover automatically without historical audio replay', async ({ page }) => {
    await guardBrowser(page);
    await instrumentNativeAudio(page);
    const admin = await login(page, 'admin');
    await clearIsolatedBacklog(admin);
    const fixtures: Order[] = [];
    const queuePattern = '**/kitchen-display/snapshot';
    let failedReads = 0;
    const abortQueue = async (route: import('@playwright/test').Route) => {
      failedReads++;
      await route.abort('connectionfailed');
    };
    try {
      fixtures.push(await createOrder(admin, admin, 'COUNTER', false));
      await prepareGuestKitchen(page);
      await page.route(queuePattern, abortQueue);
      await page.goto('/cocina');
      await expect(page.locator('main').getByRole('alert')).toContainText('No se pudo confirmar la cola', { timeout: updateTimeout });
      expect(failedReads).toBeGreaterThan(0);
      await expect(page.getByTestId('kitchen-page')).toHaveCount(0);
      const status = page.getByRole('status').filter({ hasText: 'Sonido:' });
      fixtures.push(await createOrder(admin, admin, 'TAKEAWAY', false));
      await page.unroute(queuePattern, abortQueue);
      await expectQueueContains(page, fixtures[1]!.id);
      await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
      await expect(status).toContainText(/Sonido: (listo|requiere activacion)/, { timeout: 5000 });
      if ((await nativeAudio(page)).states.includes('suspended')) {
        await page.getByRole('button', { name: 'Activar sonido', exact: true }).click();
      }
      await expect(status).toContainText('Sonido: listo');
      await expect(status).toContainText('Conexión: consulta automática cada 4 s');
      await confirmedRefreshes(page, 2, 0);
      const arrival = await createOrder(admin, admin, 'COUNTER', false);
      fixtures.push(arrival);
      await expectQueueContains(page, arrival.id);
      await expectStarts(page, 1);
      await page.route(queuePattern, abortQueue);
      await expect(page.locator('main').getByRole('alert')).toContainText('No se pudo confirmar la cola', { timeout: updateTimeout });
      const duringGap = await createOrder(admin, admin, 'COUNTER', false);
      fixtures.push(duringGap);
      await expectStarts(page, 1);
      await page.unroute(queuePattern, abortQueue);
      await expectQueueContains(page, duringGap.id);
      await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
      await confirmedRefreshes(page, 2, 1); // Recovery cannot sound the unseen backlog.
      const fresh = await createOrder(admin, admin, 'TAKEAWAY', false);
      fixtures.push(fresh);
      await expectQueueContains(page, fresh.id);
      await expectStarts(page, 2);
      await confirmedRefreshes(page, 2, 2);
      const pending = await tvQueue(admin);
      const beforeAdmission = await expectFixedBoard(page, pending);
      const freshPosition = pending.findIndex(entry => entry.id === fresh.id);
      expect(freshPosition).toBeGreaterThanOrEqual(0);
      if (freshPosition >= beforeAdmission.capacity) {
        // A newly polled order may sound while its order is still outside the
        // fixed FIFO visual window. Do not fake rotation or relax the audio check.
        await expect(tvTicket(page, fresh)).toHaveCount(0);
        const preceding = pending.slice(0, freshPosition - beforeAdmission.capacity + 1);
        expect(preceding.every(entry => fixtures.some(item => item.id === entry.id))).toBe(true);
        await serveFixtures(admin, fixtures.filter(item => preceding.some(entry => entry.id === item.id)));
        const admitted = await tvQueue(admin);
        await expectFixedBoard(page, admitted);
      }
      await expect(tvTicket(page, fresh).first()).toBeInViewport({ ratio: 1, timeout: await visibleCycleTimeout(page) });
      await expectStarts(page, 2); // SERVIDA must not replay an arrival chime.
    } finally {
      await page.unroute(queuePattern, abortQueue);
      // FIFO admission may already have served synthetic predecessors. Only
      // retire still-pending fixtures; never repeat MARK_SERVED on a terminal ID.
      const remaining = await fullServiceQueue(admin);
      await serveFixtures(admin, fixtures.filter(item => remaining.some(entry => entry.id === item.id)));
      expect(browserFailures.get(page)).toEqual([]);
    }
  });
});
