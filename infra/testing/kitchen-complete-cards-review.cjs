/* Local integration review only: disposable tmpfs database, real API/Web, no providers. */
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const root = resolve(__dirname, '../..');
const db = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.port, '55470');
assert.equal(db.pathname, '/pos_global_adjustment_kitchen_complete_test');
assert.equal(process.env.KITCHEN_REVIEW_WEB_IMAGE, '2x1-local-web:kitchen-complete-20261120');
const docker = (...args) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' });
assert.equal(docker('inspect', '--format', '{{index .Config.Labels "codex.scope"}}', '2x1-kitchen-complete-tests-20261120').trim(), 'kitchen-complete-20261120');
assert.equal(execFileSync('ss', ['-H', '-ltn', 'src 127.0.0.2 and sport = :3000'], { encoding: 'utf8' }).trim(), '');
assert.equal(execFileSync('ss', ['-H', '-ltn', 'sport = :3338'], { encoding: 'utf8' }).trim(), '');
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: db.href, JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'), ADMIN_PASSWORD: randomBytes(24).toString('hex'),
  CRM_IDENTITY_HASH_SECRET: randomBytes(32).toString('hex'),
  CORS_ORIGIN: 'http://127.0.0.1:3338', APP_URL: 'http://127.0.0.1:3338', COOKIE_SECURE: 'false', COOKIE_SAME_SITE: 'lax',
  WHATSAPP_PROVIDER: 'none', WHATSAPP_MODE: 'disabled', WHATSAPP_QR_ENABLED: 'false', WHATSAPP_INTERNAL_ENABLED: 'false',
  WHATSAPP_QR_DISCOVERY_MODE: 'false', WHATSAPP_QR_ALLOW_REAL_SEND: 'false', WHATSAPP_QR_ALLOW_RECEIVE: 'false',
  SOFIA_PRODUCTION_ENABLED: 'false', SOFIA_AUTO_REPLY_ENABLED: 'false', SOFIA_AUTO_SAFE_ENABLED: 'false',
  SOFIA_AI_PROVIDER: 'rules', SOFIA_AI_MODE: 'disabled', DEEPSEEK_ENABLED: 'false',
  PHASE5_ORDER_CREATION_ENABLED: 'false', PHASE5_PAYMENT_ORCHESTRATION_ENABLED: 'false', PHASE5_KITCHEN_ENABLED: 'false',
  PHASE5_TEST_OPERATIONAL_ENABLED: 'false', PAYMENT_WEBHOOK_RECOVERY_WORKER_ENABLED: 'false', NOTIFICATION_OUTBOX_WORKER_ENABLED: 'false',
  DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'false', HERMES_BASE_URL: 'http://127.0.0.1:9', BOLD_BASE_URL: 'http://127.0.0.1:9', DEEPSEEK_BASE_URL: 'http://127.0.0.1:9',
  BOLD_API_KEY: '', BOLD_WEBHOOK_SECRET: '', DEEPSEEK_API_KEY: '', HERMES_API_TOKEN: '', HERMES_WEBHOOK_SECRET: '', GOOGLE_MAPS_API_KEY: '', OPENROUTESERVICE_API_KEY: '',
  TS_NODE_PROJECT: resolve(root, 'apps/api/tsconfig.json'), TS_NODE_TRANSPILE_ONLY: 'true',
});
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
apiRequire('ts-node/register');
apiRequire('@nestjs/common').Logger.overrideLogger(false);
const { createTestApp, closeTestApp } = require(resolve(root, 'apps/api/src/tests/helpers/test-app.ts'));
const { seedTestData } = require(resolve(root, 'apps/api/src/tests/helpers/test-data.ts'));
const { chromium, expect } = require('@playwright/test');
const output = resolve(root, 'test-results/kitchen-complete-20261120');
mkdirSync(output, { recursive: true });
const webName = '2x1-kitchen-complete-browser-web';
async function main() {
  let app, browser, page, webStarted = false;
  const errors = [], results = [];
  try {
    const context = await createTestApp(); app = context.app;
    const prisma = context.prisma;
    const [identity] = await prisma.$queryRawUnsafe('SELECT current_database() AS name');
    assert.equal(identity.name, 'pos_global_adjustment_kitchen_complete_test');
    assert.equal(await prisma.user.count(), 0, 'Requires fresh disposable DB; no reset/truncate.');
    const seed = await seedTestData(prisma);
    const cash = await prisma.cashSession.create({ data: { openedById: seed.adminUser.id, openingAmount: 0 } });
    const fixtures = [];
    for (const [index, type] of ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'COUNTER'].entries()) {
      fixtures.push(await prisma.orderTicket.create({ data: { number: `KDS-LOCAL-${index}`, type, cashSessionId: cash.id, createdById: seed.adminUser.id,
        tableId: type === 'DINE_IN' ? seed.tableOne.id : undefined, assignedWaiterId: type === 'DINE_IN' ? seed.waiterUser.id : undefined,
        notes: `Nota completa ${index}: ` + 'Salsas aparte. Verificar cocción. '.repeat(12), subtotal: 20000,
        kitchenServedSnapshot: { version: 1, items: [] },
        openedAt: new Date(Date.now() - (4 - index) * 60000),
        items: { create: [{ productId: seed.burger.id, quantity: 2, unitPrice: 10000, totalPrice: 20000, notes: 'Sin cebolla' }] },
      } }));
    }
    const financial = async () => ({ sales: await prisma.sale.count(), payments: await prisma.salePayment.count(), movements: await prisma.cashMovement.count(),
      stock: await prisma.product.findMany({ select: { id: true, currentStock: true }, orderBy: { id: 'asc' } }) });
    const before = await financial();
    await app.listen(3000, '127.0.0.2');
    const auth = await fetch('http://127.0.0.2:3000/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: seed.adminUser.email, password: seed.adminPassword }) });
    assert.equal(auth.status, 201); const token = (await auth.json()).accessToken;
    const request = async (path, body) => {
      const response = await fetch(`http://127.0.0.2:3000${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      assert.ok(response.ok, `HTTP ${response.status} at ${path}`); return response.json();
    };
    const queue = await request('/orders/kitchen/queue?view=tv&snapshot=complete');
    assert.equal(queue.total, 4);
    docker('run', '-d', '--rm', '--name', webName, '--label', 'codex.scope=kitchen-complete-20261120', '--network', 'host', '--add-host', 'api:127.0.0.2',
      '-e', 'HOSTNAME=127.0.0.1', '-e', 'PORT=3338', '-e', 'INTERNAL_API_URL=http://api:3000', process.env.KITCHEN_REVIEW_WEB_IMAGE); webStarted = true;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch('http://127.0.0.1:3338/login')).ok) break; } catch { /* startup */ }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    browser = await chromium.launch({ headless: true }); page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 500) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`); });
    await page.goto('http://127.0.0.1:3338/cocina');
    await expect(page.getByTestId('kitchen-login-shell')).toBeVisible();
    await page.goto('http://127.0.0.1:3338/login');
    await page.getByTestId('login-email').fill(seed.adminUser.email); await page.getByTestId('login-password').fill(seed.adminPassword);
    await page.getByTestId('login-submit').click(); await page.waitForURL('**/dashboard');
    await page.goto('http://127.0.0.1:3338/cocina');
    for (const [width, height] of [[1920, 1080], [3840, 2160]]) {
      await page.setViewportSize({ width, height });
      const board = page.getByTestId('kitchen-page'); await expect(board).toBeVisible();
      await expect(board.locator('[data-order-id]').first()).toHaveAttribute('data-order-id', fixtures[0].id);
      assert.equal(await board.locator('[data-part], [data-parts]').count(), 0);
      const cards = await board.locator('[data-order-id]').evaluateAll(nodes => nodes.map(node => {
        const content = node.querySelector('[data-testid="kitchen-ticket-content"]');
        return { id: node.dataset.orderId, clipped: content.scrollHeight > content.clientHeight + 1, note: node.querySelector('[data-kind="note"]')?.textContent,
          orderNote: node.querySelector(`[data-source-id="${node.dataset.orderId}:note"]`)?.textContent };
      }));
      assert.ok(cards.every((card, index) => card.id === fixtures[index].id && !card.clipped));
      for (const card of cards) {
        assert.ok(card.note.includes('Sin cebolla'));
        assert.equal(card.orderNote, `Nota de comanda: ${queue.items.find(order => order.id === card.id).notes}`);
      }
      await page.screenshot({ path: resolve(output, `kitchen-${width}.png`), fullPage: true });
      results.push({ check: `authenticated whole FIFO cards ${width}x${height}`, status: 'PASS' });
    }
    const first = fixtures[0];
    await request(`/orders/${first.id}/kitchen-transition`, { action: 'MARK_SERVED', expectedRevision: first.revision });
    await expect(page.locator(`[data-testid="kitchen-ticket"][data-order-id="${first.id}"]`)).toHaveCount(0, { timeout: 20000 });
    const retained = await request(`/orders/${first.id}`); assert.ok(retained.servedAt); assert.equal(retained.items.length, 1);
    assert.equal(String(retained.items[0].unitPrice), '10000');
    assert.deepEqual(await financial(), before);
    results.push({ check: 'unpaid SERVIDA removes TV card, retains original order and financial/stock state', status: 'PASS' });
    // A new order must not leapfrog the existing FIFO window when large notes reduce density.
    for (const fixture of fixtures.slice(1)) {
      const current = await request(`/orders/${fixture.id}`);
      await request(`/orders/${fixture.id}/kitchen-transition`, { action: 'MARK_SERVED', expectedRevision: current.revision });
    }
    await expect(page.getByTestId('kitchen-ticket')).toHaveCount(0, { timeout: 20000 });
    const fresh = await request('/orders', { type: 'COUNTER', notes: 'Nueva comanda de prueba aislada', items: [{ productId: seed.burger.id, quantity: 1, notes: 'Sin salsa' }] });
    const refreshed = await request('/orders/kitchen/queue?view=tv&snapshot=complete');
    assert.ok(refreshed.items.some(order => order.id === fresh.id));
    await expect(page.getByTestId('kitchen-page')).toHaveAttribute('data-waiting', '0', { timeout: 20000 });
    await expect(page.locator(`[data-testid="kitchen-ticket"][data-order-id="${fresh.id}"]`)).toBeVisible({ timeout: 20000 });
    results.push({ check: 'real POST /orders arrival appears without manual reload', status: 'PASS' });
    assert.deepEqual(errors, []);
    writeFileSync(resolve(output, 'report.json'), JSON.stringify({ results, browserErrors: errors, ownerDatabaseTouched: false, productionTouched: false, providersDisabled: true }, null, 2));
    console.log(JSON.stringify({ status: 'PASS', checks: results.length, output }));
  } catch (error) {
    if (page) await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true });
    throw error;
  } finally {
    await browser?.close();
    if (webStarted) docker('stop', webName);
    await closeTestApp(app);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
