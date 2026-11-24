/* Real browser + real isolated DB. Never use owner data or external providers. */
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const root = resolve(__dirname, '../..');
const database = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '55469');
assert.equal(database.pathname, '/pos_global_adjustment_modules_test');
assert.match(process.env.MODULE_REVIEW_WEB_IMAGE ?? '', /^2x1-local-web:module-coherence-/);
const docker = (...args) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' });
assert.equal(docker('inspect', '--format', '{{index .Config.Labels "codex.scope"}}', '2x1-six-module-tests-20261116').trim(), 'six-module-20261116');
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: database.href,
  JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'), ADMIN_PASSWORD: randomBytes(24).toString('hex'),
  CORS_ORIGIN: 'http://127.0.0.1:3337', APP_URL: 'http://127.0.0.1:3337',
  WHATSAPP_PROVIDER: 'none', WHATSAPP_MODE: 'disabled', WHATSAPP_QR_ALLOW_REAL_SEND: 'false',
  SOFIA_PRODUCTION_ENABLED: 'false', SOFIA_AUTO_REPLY_ENABLED: 'false', SOFIA_AUTO_SAFE_ENABLED: 'false',
  PHASE5_PAYMENT_ORCHESTRATION_ENABLED: 'false', TS_NODE_PROJECT: resolve(root, 'apps/api/tsconfig.json'),
  TS_NODE_TRANSPILE_ONLY: 'true',
});
delete process.env.BOLD_API_KEY;
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
apiRequire('ts-node/register');
apiRequire('@nestjs/common').Logger.overrideLogger(false);
const { createTestApp, closeTestApp } = require(resolve(root, 'apps/api/src/tests/helpers/test-app.ts'));
const { resetDatabase, seedTestData } = require(resolve(root, 'apps/api/src/tests/helpers/test-data.ts'));
const { chromium, expect } = require('@playwright/test');
const output = resolve(root, 'test-results/pos-module-review');
const name = '2x1-six-modules-browser-web';
const listeners = execFileSync('ss', ['-H', '-ltn', '( sport = :3000 or sport = :3337 )'], { encoding: 'utf8' });
assert.equal(listeners.trim(), '', 'Browser review ports must be free; do not reuse another process.');

// Fixture setup truncates only this disposable DB, but must not race a Jest suite.
const processes = execFileSync('ps', ['-eo', 'comm,args'], { encoding: 'utf8' });
assert.equal(processes.split('\n').some(line => /^node\s/.test(line) &&
  /(?:jest\.js|jest\/bin\/jest)/.test(line)), false, 'Finish serial Jest integration suites before browser fixture setup.');

async function main() {
  let app;
  let browser;
  let containerCreated = false;
  const errors = [];
  const results = [];
  mkdirSync(output, { recursive: true });
  try {
    const context = await createTestApp();
    app = context.app;
    const prisma = context.prisma;
    const [identity] = await prisma.$queryRawUnsafe('SELECT current_database() AS name');
    assert.equal(identity.name, 'pos_global_adjustment_modules_test');
    await resetDatabase(prisma);
    const seed = await seedTestData(prisma);
    const reservedTable = await prisma.diningTable.create({ data: { label: 'Reserva prueba aislada',
      status: 'RESERVED', isActive: true, capacity: 4 } });
    const session = await prisma.cashSession.create({ data: { openedById: seed.adminUser.id, openingAmount: 100000 } });
    const combo = await prisma.product.create({ data: { name: 'Combo 1', code: 'COMBO-1',
      kind: 'DIRECT_STOCK', categoryId: seed.burger.categoryId, unitId: seed.soda.unitId,
      salePrice: 24000, costPrice: 0, trackStock: true, currentStock: 10 } });
    const { SalesService } = require(resolve(root, 'apps/api/src/modules/sales/sales.service.ts'));
    await app.get(SalesService).create({ channel: 'MOSTRADOR', items: [{ productId: combo.id, quantity: 2 }],
      payments: [{ paymentMethodId: seed.paymentCash.id, amount: 48000 }] }, seed.adminUser.id, 'admin');
    await prisma.expense.create({ data: { concept: 'Carne', classification: 'Carne', amount: 80000,
      spentAt: new Date(), cashSessionId: session.id, createdById: seed.adminUser.id,
      paymentMethodId: seed.paymentCash.id, description: 'Registro de prueba aislada' } });
    await prisma.orderTicket.create({ data: { number: 'REVIEW-DELIVERY-1', type: 'DELIVERY',
      cashSessionId: session.id, createdById: seed.adminUser.id, customerName: 'Cliente de prueba aislada',
      customerPhone: '3000000000', deliveryReference: 'Direccion de prueba aislada',
      deliveryFee: 5000, subtotal: Number(seed.burger.salePrice) + 5000,
      deliveryWorkflowStatus: 'PENDING_ASSIGNMENT', notes: 'Nota de prueba operativa',
      items: { create: [{ productId: seed.burger.id, quantity: 1, unitPrice: seed.burger.salePrice,
        totalPrice: seed.burger.salePrice, notes: 'Sin cebolla' }] } } });
    await prisma.orderTicket.create({ data: { number: 'REVIEW-DELIVERED-1', type: 'DELIVERY', status: 'SERVED',
      cashSessionId: session.id, createdById: seed.adminUser.id, assignedRiderId: seed.deliveryUser.id,
      deliveryWorkflowStatus: 'DELIVERED', deliveryDeliveredAt: new Date(), servedAt: new Date(),
      deliveryFee: 7000, subtotal: 7000 } });
    for (let index = 2; index <= 7; index++) {
      await prisma.orderTicket.create({ data: { number: `REVIEW-DELIVERY-${index}`, type: 'DELIVERY',
        cashSessionId: session.id, createdById: seed.adminUser.id, customerName: `Prueba aislada ${index}`,
        deliveryReference: `Direccion de prueba ${index}`, deliveryFee: 5000,
        subtotal: Number(seed.burger.salePrice) + 5000, deliveryWorkflowStatus: 'PENDING_ASSIGNMENT',
        items: { create: [{ productId: seed.burger.id, quantity: 1, unitPrice: seed.burger.salePrice,
          totalPrice: seed.burger.salePrice }] } } });
    }
    const additions = await prisma.category.upsert({ where: { slug: 'adiciones' },
      create: { slug: 'adiciones', name: 'Adiciones' }, update: {} });
    const fries = await prisma.product.create({ data: { name: 'porción de papitas ', code: 'porción de papitas ',
      kind: 'DIRECT_STOCK', categoryId: additions.id, unitId: seed.soda.unitId,
      salePrice: 1000, costPrice: 0, trackStock: true, currentStock: 10 } });
    const juiceCategory = await prisma.category.create({ data: { name: 'Jugos naturales', slug: 'jugos-review' } });
    const juices = [];
    for (let index = 1; index <= 12; index++) {
      juices.push(await prisma.product.create({ data: { name: `Jugo de prueba aislada ${index}`,
        code: `REVIEW-JUICE-${index}`, kind: 'DIRECT_STOCK', categoryId: juiceCategory.id,
        unitId: seed.soda.unitId, salePrice: 3000, costPrice: 0, trackStock: false, currentStock: 0 } }));
    }
    // Exercise the canonical create path: direct DB inserts have no verified kitchen baseline.
    const request = apiRequire('supertest');
    const setupLogin = await request(app.getHttpServer()).post('/auth/login')
      .send({ email: seed.adminUser.email, password: seed.adminPassword });
    assert.equal(setupLogin.status, 201);
    const createdFries = await request(app.getHttpServer()).post('/orders')
      .set('Authorization', `Bearer ${setupLogin.body.accessToken}`)
      .send({ type: 'COUNTER', items: [{ productId: fries.id, quantity: 2, unitPrice: 1000, notes: 'Poca sal' }] });
    assert.equal(createdFries.status, 201);
    const friesOrder = await prisma.orderTicket.findUniqueOrThrow({ where: { id: createdFries.body.id } });
    const pickup = await request(app.getHttpServer()).post('/orders')
      .set('Authorization', `Bearer ${setupLogin.body.accessToken}`)
      .send({ type: 'TAKEAWAY', customerName: 'Cliente recogida prueba', customerPhone: '3000000000',
        items: [{ productId: seed.soda.id, quantity: 1 }] });
    assert.equal(pickup.status, 201);
    const paidPickup = await request(app.getHttpServer()).post(`/orders/${pickup.body.id}/checkout`)
      .set('Authorization', `Bearer ${setupLogin.body.accessToken}`)
      .send({ expectedRevision: pickup.body.revision,
        payments: [{ paymentMethodId: seed.paymentCash.id, amount: Number(seed.soda.salePrice) }] });
    assert.equal(paidPickup.status, 201);
    await app.listen(3000, '127.0.0.1');
    docker('run', '-d', '--rm', '--name', name, '--label', 'codex.scope=six-module-browser-20261116',
      '--network', 'host', '--add-host', 'api:127.0.0.1', '-e', 'HOSTNAME=127.0.0.1', '-e', 'PORT=3337',
      '-e', 'INTERNAL_API_URL=http://api:3000', process.env.MODULE_REVIEW_WEB_IMAGE);
    containerCreated = true;
    for (let attempt = 0; attempt < 60; attempt++) {
      try { if ((await fetch('http://127.0.0.1:3337/login')).ok) break; } catch { /* booting */ }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 500) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`);
    });
    await page.goto('http://127.0.0.1:3337/login');
    await page.getByTestId('login-email').fill(seed.adminUser.email);
    await page.getByTestId('login-password').fill(seed.adminPassword);
    const loginResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST');
    await page.getByTestId('login-submit').click();
    const adminToken = (await (await loginResponse).json()).accessToken;
    await page.waitForURL('**/dashboard');
    await page.getByTestId('topbar-items-sold').waitFor();
    assert.match(await page.getByTestId('topbar-items-sold').innerText(), /3\s+unidades/);
    const comboCounter = page.locator('span').filter({ has: page.locator('span', { hasText: /^Combo 1$/ }) }).filter({ hasText: /2/ });
    assert.ok(await comboCounter.count() > 0, 'Combo 1 header uses the real persisted sale');
    results.push({ flow: 'Combo 1 persisted sale to operational header', status: 'PASS' });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      for (const route of ['pos', 'tables', 'expenses', 'recipes', 'deliveries']) {
        await page.goto(`http://127.0.0.1:3337/${route}`);
        await page.waitForTimeout(1500);
        assert.equal(new URL(page.url()).pathname, `/${route}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(overflow, false, `${route} horizontal page overflow at ${width}`);
        if (width === 390) {
          const region = await page.getByRole('region', { name: 'Resumen de ventas de la jornada' }).boundingBox();
          const date = await page.locator('p.capitalize').boundingBox();
          assert.ok(region && date && region.y >= date.y + date.height, 'Mobile date and counters must not overlap');
        }
        if (route === 'deliveries' && width === 1440) {
          const firstCard = await page.getByTestId('deliveries-queue-item').first().boundingBox();
          assert.ok(firstCard && firstCard.y < 800, 'Desktop deliveries must expose operational cards in the first viewport');
        }
        await page.screenshot({ path: resolve(output, `${route}-${width}.png`), fullPage: true });
        results.push({ route, width, status: 'PASS' });
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`http://127.0.0.1:3337/pos?orderId=${friesOrder.id}`);
    const status = page.getByTestId('pos-operational-status');
    await status.getByText('Abierta', { exact: true }).waitFor();
    assert.match(await status.getAttribute('class'), /bg-red-50/);
    assert.equal(await status.evaluate(node => node.tagName), 'DIV');
    const selectedCard = page.getByTestId(`order-card-${friesOrder.number.toLowerCase()}`);
    await selectedCard.waitFor();
    assert.equal((await selectedCard.innerText()).includes(friesOrder.number), false);
    await page.screenshot({ path: resolve(output, 'pos-clean-label-status-1440.png'), fullPage: true });
    results.push({ flow: 'POS preserves ticket selection with type chip only and non-interactive red status', status: 'PASS' });
    const orderSearch = page.getByTestId('pos-order-search');
    await orderSearch.fill('recogida');
    const pickupCard = page.getByTestId(`order-card-${pickup.body.number.toLowerCase()}`);
    await pickupCard.waitFor();
    await expect(page.locator('[data-testid^="order-card-"]')).toHaveCount(1);
    assert.match(await pickupCard.innerText(), /Cliente: Cliente recogida prueba/);
    assert.match(await pickupCard.innerText(), /Responsable:/);
    await orderSearch.fill(pickup.body.number);
    await expect(page.locator('[data-testid^="order-card-"]')).toHaveCount(1);
    const financialBeforeNotification = { sales: await prisma.sale.count(), payments: await prisma.salePayment.count(),
      cash: await prisma.cashMovement.count(), outbound: await prisma.whatsappOutboundMessage.count() };
    await pickupCard.locator('..').getByTestId('pos-customer-notification-open').click();
    const notice = page.getByRole('dialog', { name: 'Aviso al cliente' });
    await notice.getByText('Envío bloqueado', { exact: true }).waitFor();
    await notice.getByText('2X1 Burger Co.', { exact: true }).waitFor();
    await page.screenshot({ path: resolve(output, 'pos-pickup-notification-blocked-1440.png'), fullPage: true });
    await notice.getByRole('checkbox').check();
    const noticeRequest = page.waitForResponse(response => response.url().endsWith(`/api/orders/${pickup.body.id}/customer-notifications`)
      && response.request().method() === 'POST');
    await notice.getByRole('button', { name: 'Solicitar aviso', exact: true }).click();
    const noticeResponse = await noticeRequest;
    assert.equal(noticeResponse.status(), 200);
    const noticeResult = await noticeResponse.json();
    assert.equal(noticeResult.sent, false);
    assert.equal(noticeResult.status, 'BLOCKED');
    const intent = await prisma.notificationIntent.findUniqueOrThrow({ where: { id: noticeResult.notificationIntentId } });
    assert.equal(intent.status, 'SUPPRESSED');
    assert.deepEqual({ sales: await prisma.sale.count(), payments: await prisma.salePayment.count(),
      cash: await prisma.cashMovement.count(), outbound: await prisma.whatsappOutboundMessage.count() }, financialBeforeNotification);
    await notice.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await orderSearch.fill('');
    results.push({ flow: 'POS searches paid unserved customer/number and records only suppressed audited notification with no financial/send side effect', status: 'PASS' });
    await page.goto('http://127.0.0.1:3337/expenses');
    await page.getByTestId('expense-concept').fill('Prueba navegador COP');
    await page.getByTestId('expense-classification').fill('Nómina');
    await page.getByTestId('expense-amount').fill('80.000');
    await page.getByTestId('expense-payment-method-select').selectOption(seed.paymentCash.id);
    assert.match(await page.getByTestId('expense-amount-preview').innerText(), /80[.,]000/);
    const created = page.waitForResponse(response => response.url().endsWith('/api/expenses') && response.request().method() === 'POST');
    await page.getByTestId('expense-submit').click();
    const response = await created;
    assert.equal(response.status(), 201);
    const payload = await response.json();
    assert.equal(Number(payload.amount), 80000);
    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: payload.id } });
    assert.equal(Number(stored.amount), 80000);
    results.push({ flow: 'COP browser input to real PostgreSQL', status: 'PASS' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('http://127.0.0.1:3337/deliveries');
    await page.getByRole('button', { name: /REVIEW-DELIVERY-1/ }).click();
    await page.getByText('Direccion de prueba aislada', { exact: true }).last().waitFor();
    assert.ok((await page.locator('body').innerText()).includes('Sin cebolla'));
    await page.screenshot({ path: resolve(output, 'delivery-detail-1440.png'), fullPage: true });
    results.push({ flow: 'Canonical delivery detail and preparation instructions', status: 'PASS' });
    await page.goto('http://127.0.0.1:3337/pos');
    await page.getByTestId('pos-order-search').fill('Cliente de prueba aislada');
    const deliveryCard = page.getByTestId('order-card-review-delivery-1');
    await deliveryCard.waitFor();
    await deliveryCard.locator('..').getByTestId('pos-customer-notification-open').click();
    await notice.getByText('Envío bloqueado', { exact: true }).waitFor();
    assert.equal(await notice.getByText(/va en camino/i).count(), 0);
    assert.equal(await notice.getByRole('button', { name: 'Solicitar aviso', exact: true }).isDisabled(), true);
    await notice.getByRole('button', { name: 'Cerrar', exact: true }).click();
    const deliveryFixture = await prisma.orderTicket.findUniqueOrThrow({ where: { number: 'REVIEW-DELIVERY-1' } });
    await prisma.orderTicket.update({ where: { id: deliveryFixture.id }, data: { deliveryWorkflowStatus: 'IN_TRANSIT',
      assignedRiderId: seed.deliveryUser.id, deliveryDispatchedAt: new Date(), deliveryWorkflowVersion: 1,
      revision: { increment: 1 } } });
    const dispatchEvidence = await prisma.deliveryWorkflowEvent.create({ data: { orderTicketId: deliveryFixture.id,
      version: 1, idempotencyKey: 'isolated-browser-dispatch', fromStatus: 'ASSIGNED', toStatus: 'IN_TRANSIT',
      actorId: seed.adminUser.id, reasonCode: 'ISOLATED_BROWSER_TEST' } });
    await page.reload();
    await page.getByTestId('pos-order-search').fill('Cliente de prueba aislada');
    await deliveryCard.waitFor();
    await deliveryCard.locator('..').getByTestId('pos-customer-notification-open').click();
    await notice.getByText(/va en camino/i).waitFor();
    await page.screenshot({ path: resolve(output, 'pos-delivery-notification-blocked-1440.png'), fullPage: true });
    await notice.getByRole('checkbox').check();
    const dispatchNotice = page.waitForResponse(response => response.url().endsWith(`/api/orders/${deliveryFixture.id}/customer-notifications`)
      && response.request().method() === 'POST');
    await notice.getByRole('button', { name: 'Solicitar aviso', exact: true }).click();
    const dispatchResponse = await dispatchNotice;
    assert.equal(dispatchResponse.status(), 200);
    const dispatchResult = await dispatchResponse.json();
    assert.equal(dispatchResult.sent, false);
    const dispatchIntent = await prisma.notificationIntent.findUniqueOrThrow({ where: { id: dispatchResult.notificationIntentId } });
    assert.equal(dispatchIntent.status, 'SUPPRESSED');
    assert.equal(dispatchIntent.aggregateType, 'DELIVERY_WORKFLOW_EVENT');
    assert.equal(dispatchIntent.sourceEventId, dispatchEvidence.id);
    assert.equal(await prisma.whatsappOutboundMessage.count(), financialBeforeNotification.outbound);
    await notice.getByRole('button', { name: 'Cerrar', exact: true }).click();
    results.push({ flow: 'Delivery notice refuses unverified dispatch, then derives its preview and suppressed intent from the persisted IN_TRANSIT event', status: 'PASS' });
    const waiterContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const waiter = await waiterContext.newPage();
    waiter.on('pageerror', error => errors.push(error.message));
    await waiter.goto('http://127.0.0.1:3337/waiter/login');
    await waiter.getByTestId('waiter-login-name').fill(seed.waiterAccessName);
    await waiter.getByTestId('waiter-login-code').fill(seed.waiterAccessCode);
    const waiterLoginResponse = waiter.waitForResponse(response => response.url().endsWith('/api/auth/waiter-login') && response.request().method() === 'POST');
    await waiter.getByTestId('waiter-login-submit').click();
    const waiterToken = (await (await waiterLoginResponse).json()).accessToken;
    await waiter.waitForURL('**/waiter');
    assert.equal(await waiter.getByTestId('waiter-table-reserva-prueba-aislada').count(), 0);
    const reservedRequest = await waiter.request.post('http://127.0.0.1:3337/api/orders', {
      headers: { Authorization: `Bearer ${waiterToken}` }, data: { type: 'DINE_IN', tableId: reservedTable.id,
        items: [{ productId: fries.id, quantity: 1 }] },
    });
    assert.equal(reservedRequest.status(), 409);
    assert.equal((await reservedRequest.json()).code, 'TABLE_RESERVED');
    assert.equal(await prisma.orderTicket.count({ where: { tableId: reservedTable.id } }), 0);
    const privateContext = await waiter.request.get('http://127.0.0.1:3337/api/orders/pos-pending-service', {
      headers: { Authorization: `Bearer ${waiterToken}` },
    });
    assert.equal(privateContext.status(), 403);
    const deniedNotice = await waiter.request.get(`http://127.0.0.1:3337/api/orders/${pickup.body.id}/customer-notification-readiness`, {
      headers: { Authorization: `Bearer ${waiterToken}` },
    });
    assert.equal(deniedNotice.status(), 403);
    await waiter.goto(`http://127.0.0.1:3337/waiter?tableId=${reservedTable.id}`);
    await expect(waiter.getByTestId('waiter-save-order')).toHaveCount(0);
    results.push({ flow: 'Reserved table hidden, server rejects new assignment, stale deep-link blocked, privileged POS/notification endpoints deny waiter', status: 'PASS' });
    await waiter.goto('http://127.0.0.1:3337/waiter');
    await waiter.getByTestId('waiter-table-mesa-1').click();
    for (const product of [combo, fries, ...juices]) {
      await waiter.getByTestId(`waiter-product-${product.id}`).waitFor({ state: 'attached' });
      assert.equal(await waiter.getByTestId(`waiter-product-${product.id}`).isEnabled(), true);
    }
    assert.equal(await waiter.getByTestId('waiter-catalog-refresh').count(), 0);
    assert.equal(await waiter.getByTestId('waiter-catalog-show-all').count(), 0);
    const search = waiter.getByTestId('waiter-product-search');
    await search.fill('PORCION');
    await waiter.getByTestId(`waiter-product-${fries.id}`).waitFor();
    await expect(waiter.locator('[data-testid^="waiter-product-"]:not(input)')).toHaveCount(1);
    await search.fill('COMBO-1');
    await waiter.getByTestId(`waiter-product-${combo.id}`).waitFor();
    await expect(waiter.locator('[data-testid^="waiter-product-"]:not(input)')).toHaveCount(1);
    await search.fill('');
    await waiter.bringToFront();
    const newJuice = await prisma.product.create({ data: { name: 'Jugo nuevo prueba aislada',
      code: 'REVIEW-JUICE-NEW', kind: 'DIRECT_STOCK', categoryId: juiceCategory.id,
      unitId: seed.soda.unitId, salePrice: 3000, costPrice: 0, trackStock: false, currentStock: 0 } });
    await waiter.getByTestId(`waiter-product-${newJuice.id}`).waitFor({ state: 'attached', timeout: 45000 });
    results.push({ flow: 'Waiter search by name/code and automatic new-product refresh without reload or refresh buttons', status: 'PASS' });
    await waiter.getByRole('button', { name: 'Jugos naturales', exact: true }).click();
    await expect(waiter.locator('[data-testid^="waiter-product-"]:not(input)')).toHaveCount(13);
    await waiter.getByTestId(`waiter-product-${juices[11].id}`).click();
    await waiter.getByRole('button', { name: 'Adiciones', exact: true }).click();
    await waiter.getByTestId(`waiter-product-${fries.id}`).click();
    await waiter.screenshot({ path: resolve(output, 'waiter-complete-catalog-390.png'), fullPage: true });
    await waiterContext.close();
    results.push({ flow: 'Authenticated waiter sees full catalog beyond 10 products, dynamic categories and sellable untracked-stock products', status: 'PASS' });
    await page.goto('http://127.0.0.1:3337/recipes');
    await page.locator('select').first().selectOption(seed.burger.id);
    await page.getByRole('button', { name: 'Eliminar receta', exact: true }).click();
    const archived = page.waitForResponse(response => response.url().endsWith(`/api/recipes/${seed.burger.id}`) && response.request().method() === 'DELETE');
    await page.getByRole('button', { name: 'Sí, archivar receta', exact: true }).click();
    assert.equal((await archived).status(), 200);
    assert.equal((await prisma.recipe.findUniqueOrThrow({ where: { productId: seed.burger.id } })).isActive, false);
    await page.getByRole('button', { name: 'Guardar y reactivar', exact: true }).waitFor();
    await page.screenshot({ path: resolve(output, 'recipe-archived-1440.png'), fullPage: true });
    results.push({ flow: 'Confirmed archive to preserved inactive recipe and reactivation action', status: 'PASS' });
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('http://127.0.0.1:3337/cocina');
    await page.getByText(/papitas/i).first().waitFor();
    assert.match(await page.locator('body').innerText(), /poca sal/i);
    await page.screenshot({ path: resolve(output, 'kitchen-fries-1920.png'), fullPage: true });
    const financialBeforeServing = { sales: await prisma.sale.count(), payments: await prisma.salePayment.count(),
      cash: await prisma.cashMovement.count(), stock: Number((await prisma.product.findUniqueOrThrow({ where: { id: fries.id } })).currentStock) };
    const served = await page.request.post(`http://127.0.0.1:3337/api/orders/${friesOrder.id}/kitchen-transition`, {
      headers: { Authorization: `Bearer ${adminToken}` }, data: { action: 'MARK_SERVED', expectedRevision: 0 },
    });
    assert.equal(served.status(), 201);
    await page.getByText(/papitas/i).waitFor({ state: 'hidden' });
    assert.equal(await prisma.orderTicket.count({ where: { id: friesOrder.id } }), 1);
    assert.equal((await prisma.orderTicket.findUniqueOrThrow({ where: { id: friesOrder.id } })).servedAt === null, false);
    assert.deepEqual({ sales: await prisma.sale.count(), payments: await prisma.salePayment.count(),
      cash: await prisma.cashMovement.count(), stock: Number((await prisma.product.findUniqueOrThrow({ where: { id: fries.id } })).currentStock) }, financialBeforeServing);
    results.push({ flow: 'Fries/adiciones visible in live KDS, served without payment, original ticket retained', status: 'PASS' });
    await page.goto(`http://127.0.0.1:3337/pos?orderId=${friesOrder.id}`);
    await page.getByTestId('pos-operational-status').getByText('Servida', { exact: true }).waitFor();
    assert.match(await page.getByTestId('pos-operational-status').getAttribute('class'), /bg-emerald-50/);
    results.push({ flow: 'Unpaid served ticket keeps green operational indicator without changing finances', status: 'PASS' });
    const riderContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const rider = await riderContext.newPage();
    rider.on('pageerror', error => errors.push(error.message));
    await rider.goto('http://127.0.0.1:3337/delivery/login');
    await rider.getByTestId('delivery-login-name').fill(seed.deliveryAccessName);
    await rider.getByTestId('delivery-login-code').fill(seed.deliveryAccessCode);
    await rider.getByTestId('delivery-login-submit').click();
    await rider.waitForURL('**/delivery');
    await rider.getByRole('button', { name: 'Realizadas', exact: true }).click();
    await rider.getByText('REVIEW-DELIVERED-1', { exact: false }).first().waitFor();
    assert.ok((await rider.locator('body').innerText()).includes('7.000'));
    await rider.screenshot({ path: resolve(output, 'rider-history-390.png'), fullPage: true });
    await riderContext.close();
    results.push({ flow: 'Rider authentication and real own delivered-fee history', status: 'PASS' });
    assert.deepEqual(errors, []);
    const summary = { environment: 'isolated test fixtures, not owner business data', results,
      pageErrors: errors, productionAccessed: false, externalSideEffects: false };
    writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary));
  } catch (error) {
    if (browser) {
      const pages = browser.contexts().flatMap(context => context.pages());
      for (let index = 0; index < pages.length; index++) {
        await pages[index].screenshot({ path: resolve(output, `failure-${index}.png`), fullPage: true }).catch(() => {});
      }
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    if (containerCreated) docker('rm', '-f', name);
    await closeTestApp(app);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
