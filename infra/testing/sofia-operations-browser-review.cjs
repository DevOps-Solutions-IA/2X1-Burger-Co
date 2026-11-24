/* Opt-in integration review: synthetic data, dedicated tmpfs PostgreSQL, no providers. */
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const root = resolve(__dirname, '../..');
const target = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
assert.equal(target.hostname, '127.0.0.1');
assert.equal(target.port, '55469');
assert.equal(target.pathname, '/pos_global_adjustment_sofia_operations_browser_test');
assert.equal(process.env.SOFIA_REVIEW_WEB_IMAGE, '2x1-local-web:sofia-operations-20261119');
const docker = (...args) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' });
assert.equal(docker('inspect', '--format', '{{index .Config.Labels "codex.scope"}}', '2x1-sofia-operations-tests-20261116').trim(), 'sofia-operations-20261116');
assert.equal(execFileSync('ss', ['-H', '-ltn', 'src 127.0.0.2 and sport = :3000'], { encoding: 'utf8' }).trim(), '');
assert.equal(execFileSync('ss', ['-H', '-ltn', 'sport = :3337'], { encoding: 'utf8' }).trim(), '');
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: target.href, JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'), ADMIN_PASSWORD: randomBytes(24).toString('hex'),
  CRM_IDENTITY_HASH_SECRET: randomBytes(32).toString('hex'),
  CORS_ORIGIN: 'http://127.0.0.1:3337', APP_URL: 'http://127.0.0.1:3337',
  COOKIE_SECURE: 'false', COOKIE_SAME_SITE: 'lax',
  WHATSAPP_PROVIDER: 'none', WHATSAPP_MODE: 'disabled', WHATSAPP_QR_ENABLED: 'false',
  WHATSAPP_INTERNAL_ENABLED: 'false', WHATSAPP_QR_DISCOVERY_MODE: 'false',
  WHATSAPP_QR_ALLOW_REAL_SEND: 'false', WHATSAPP_QR_ALLOW_RECEIVE: 'false',
  SOFIA_PRODUCTION_ENABLED: 'false', SOFIA_AUTO_REPLY_ENABLED: 'false', SOFIA_AUTO_SAFE_ENABLED: 'false',
  SOFIA_AI_PROVIDER: 'rules', SOFIA_AI_MODE: 'disabled', DEEPSEEK_ENABLED: 'false',
  PHASE5_ORDER_CREATION_ENABLED: 'false', PHASE5_PAYMENT_ORCHESTRATION_ENABLED: 'false',
  PHASE5_KITCHEN_ENABLED: 'false', PHASE5_TEST_OPERATIONAL_ENABLED: 'false',
  PAYMENT_WEBHOOK_RECOVERY_WORKER_ENABLED: 'false', NOTIFICATION_OUTBOX_WORKER_ENABLED: 'false',
  DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'false',
  HERMES_BASE_URL: 'http://127.0.0.1:9', BOLD_BASE_URL: 'http://127.0.0.1:9', DEEPSEEK_BASE_URL: 'http://127.0.0.1:9',
  BOLD_API_KEY: '', BOLD_WEBHOOK_SECRET: '', DEEPSEEK_API_KEY: '', HERMES_API_TOKEN: '', HERMES_WEBHOOK_SECRET: '',
  GOOGLE_MAPS_API_KEY: '', OPENROUTESERVICE_API_KEY: '',
  TS_NODE_PROJECT: resolve(root, 'apps/api/tsconfig.json'), TS_NODE_TRANSPILE_ONLY: 'true',
});
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
const webRequire = createRequire(resolve(root, 'apps/web/package.json'));
apiRequire('ts-node/register');
apiRequire('@nestjs/common').Logger.overrideLogger(false);
const { createTestApp, closeTestApp } = require(resolve(root, 'apps/api/src/tests/helpers/test-app.ts'));
const { seedTestData } = require(resolve(root, 'apps/api/src/tests/helpers/test-data.ts'));
const { chromium, expect } = require('@playwright/test');
const ts = webRequire('typescript');
function loadSchema(file) {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('module', 'exports', 'require', code)(module, module.exports, webRequire);
  return module.exports;
}

const output = resolve(root, 'test-results/sofia-integrated-navigation-20261119');
const webName = '2x1-sofia-operations-browser-web';
const results = [];
const errors = [];
async function main() {
  let app, browser, page, webStarted = false;
  try {
    const context = await createTestApp(); app = context.app;
    const prisma = context.prisma;
    const [identity] = await prisma.$queryRawUnsafe('SELECT current_database() AS name');
    assert.equal(identity.name, 'pos_global_adjustment_sofia_operations_browser_test');
    // No reset/truncate: this runner requires a newly provisioned disposable database.
    assert.equal(await prisma.user.count(), 0, 'Use a new disposable DB; do not reset an existing one.');
    const seed = await seedTestData(prisma);
    const customer = await prisma.customer.create({ data: { displayName: 'Cliente de prueba aislada', displayNameNormalized: 'cliente de prueba aislada' } });
    const pipeline = await prisma.crmPipeline.create({ data: { name: 'Seguimiento de prueba', nameNormalized: 'seguimiento de prueba',
      stages: { create: [{ name: 'Contacto', nameNormalized: 'contacto', position: 0 },
        { name: 'Seguimiento', nameNormalized: 'seguimiento', position: 1 }] } }, include: { stages: { orderBy: { position: 'asc' } } } });
    // Preserve the image's baked api:3000 rewrite without using another project's 127.0.0.1:3000.
    await app.listen(3000, '127.0.0.2');
    const auth = await fetch('http://127.0.0.2:3000/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: seed.adminUser.email, password: seed.adminPassword }) });
    assert.equal(auth.status, 201); const token = (await auth.json()).accessToken;
    async function request(path, body, method = 'POST') {
      const response = await fetch(`http://127.0.0.2:3000${path}`, { method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      assert.ok(response.ok, `${method} ${path}: HTTP ${response.status}`);
      return response.json();
    }
    const receipts = loadSchema(resolve(root, 'apps/web/src/features/sofia/crm/mutation-contracts.ts'));
    const contracts = loadSchema(resolve(root, 'apps/web/src/features/sofia/contracts.ts'));
    const lead = receipts.sofiaCrmCreateLeadReceiptSchema.parse(await request('/admin/sofia/crm/leads', {
      customerId: customer.id, pipelineId: pipeline.id, currentStageId: pipeline.stages[0].id,
      source: 'AUTHORIZED_OPERATOR', sourceReference: randomUUID(), title: 'Oportunidad de prueba aislada' }));
    receipts.sofiaCrmTransitionLeadReceiptSchema.parse(await request(`/admin/sofia/crm/leads/${lead.id}/transitions`, {
      expectedVersion: lead.version, toStageId: pipeline.stages[1].id, toStatus: 'ACTIVE', idempotencyKey: randomUUID(), reasonCode: 'LOCAL_REVIEW' }));
    const task = receipts.sofiaCrmCreateTaskReceiptSchema.parse(await request('/admin/sofia/crm/tasks', {
      customerId: customer.id, source: 'LOCAL_REVIEW', sourceReference: randomUUID(), type: 'TASK', title: 'Tarea de prueba aislada', priority: 'MEDIUM' }));
    receipts.sofiaCrmUpdateTaskReceiptSchema.parse(await request(`/admin/sofia/crm/tasks/${task.id}`, {
      expectedVersion: task.version, idempotencyKey: randomUUID(), status: 'IN_PROGRESS' }, 'PATCH'));
    receipts.sofiaCrmCreateNoteReceiptSchema.parse(await request('/admin/sofia/crm/notes', {
      customerId: customer.id, source: 'LOCAL_REVIEW', sourceReference: randomUUID(), body: 'Nota de prueba aislada' }));
    const tag = receipts.sofiaCrmCreateTagReceiptSchema.parse(await request('/admin/sofia/crm/tags', { name: 'Seguimiento local' }));
    receipts.sofiaCrmAssignTagReceiptSchema.parse(await request(`/admin/sofia/crm/customers/${customer.id}/tags`, { tagId: tag.id }));
    const segment = receipts.sofiaCrmCreateSegmentReceiptSchema.parse(await request('/admin/sofia/crm/segments', { name: 'Segmento de prueba aislada', customerIds: [customer.id] }));
    const campaign = receipts.sofiaCrmCreateCampaignReceiptSchema.parse(await request('/admin/sofia/crm/campaigns', { name: 'Borrador de prueba aislada', segmentId: segment.id, messageTemplate: 'Prueba aislada. No enviar.' }));
    contracts.sofiaCrmCampaignSendResultSchema.parse(await request(`/admin/sofia/crm/campaigns/${campaign.id}/send`));
    contracts.sofiaCrmCustomerConsentSchema.parse(await request(`/admin/sofia/crm/customers/${customer.id}/consents/opt-in`, {
      purpose: 'SERVICE', channel: 'WHATSAPP', source: 'LOCAL_REVIEW', evidence: 'Evidencia sintetica de prueba aislada' }));
    const { SecureCommandService } = require(resolve(root, 'apps/api/src/modules/secure-command/secure-command.service.ts'));
    const command = await app.get(SecureCommandService).receive({ commandType: 'SOFIA_INTERNAL_VALIDATE',
      idempotencyKey: randomUUID(), target: { type: 'LOCAL_REVIEW', id: customer.id, expectedVersion: null },
      payload: { isolated: true }, expiresAt: new Date(Date.now() + 600_000), source: 'internal_validation', scope: 'local_review',
      actor: { actorId: seed.adminUser.id, actorType: 'USER', roles: ['admin'] } });
    contracts.secureCommandApproveResultSchema.parse(await request(`/admin/secure-commands/${command.command.id}/approve`, {
      reasonCode: 'LOCAL_REVIEW', policyReference: 'local-review-only' }));
    results.push({ check: 'real API write receipts: lead, transition, task, note, tag, assignment, segment, draft, blocked campaign, consent, approval', status: 'PASS' });

    docker('run', '-d', '--rm', '--name', webName, '--label', 'codex.scope=sofia-operations-browser-20261116',
      '--network', 'host', '--add-host', 'api:127.0.0.2', '-e', 'HOSTNAME=127.0.0.1', '-e', 'PORT=3337',
      '-e', 'INTERNAL_API_URL=http://api:3000', process.env.SOFIA_REVIEW_WEB_IMAGE); webStarted = true;
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch('http://127.0.0.1:3337/login')).ok) { ready = true; break; } } catch { /* startup */ }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    assert.ok(ready, 'Review Web must become ready.');
    mkdirSync(output, { recursive: true });
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', error => errors.push(error.message));
    let expectedFailure = false;
    page.on('response', response => { if (response.status() >= 500 && !expectedFailure) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`); });
    await page.goto('http://127.0.0.1:3337/login');
    await page.getByTestId('login-email').fill(seed.adminUser.email);
    await page.getByTestId('login-password').fill(seed.adminPassword);
    await page.getByTestId('login-submit').click(); await page.waitForURL('**/dashboard');
    const routes = ['/sofia', '/sofia/performance', '/sofia/validation', '/sofia/conversations', '/sofia/safety', '/sofia/whatsapp-qr',
      '/sofia/crm', '/sofia/crm/customers', `/sofia/crm/customers/${customer.id}`, '/sofia/crm/pipeline', '/sofia/crm/tasks', '/sofia/crm/segments', '/sofia/crm/campaigns'];
    for (const width of process.env.SOFIA_REVIEW_DIAGNOSTIC === '1' ? [] : [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      for (const route of routes) {
        await page.goto(`http://127.0.0.1:3337${route}`);
        await page.waitForTimeout(900);
        assert.equal(new URL(page.url()).pathname, route);
        assert.equal(await page.getByRole('heading', { name: 'Acceso restringido', exact: true }).count(), 0);
        assert.equal(await page.locator('[data-testid$="-error"][role="alert"]').count(), 0, `API/schema error at ${route}`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Overflow ${route} at ${width}`);
        const mainNav = page.getByTestId('sofia-control-tower-tabs');
        await expect(mainNav).toBeVisible();
        await expect(mainNav.getByRole('link', { name: 'Clientes', exact: true })).toHaveAttribute('href', '/sofia/crm');
        if (route.startsWith('/sofia/crm')) {
          await expect(mainNav.getByRole('link', { name: 'Clientes', exact: true })).toHaveAttribute('aria-current', 'page');
          await expect(page.getByTestId('sofia-crm-tabs')).toBeVisible();
        }
        await expect(page.getByRole('navigation', { name: 'Navegación principal', exact: true }).getByRole('link', { name: 'Clientes Sofía', exact: true })).toHaveCount(0);
        await page.screenshot({ path: resolve(output, `${width}-${route.split('/').filter(Boolean).map(x => x === customer.id ? 'customer-detail' : x).join('-')}.png`), fullPage: true });
        results.push({ route: route.includes(customer.id) ? '/sofia/crm/customers/[id]' : route, width, status: 'PASS' });
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('http://127.0.0.1:3337/sofia/crm/tasks');
    await page.getByTestId('sofia-crm-pipeline-customer-search').fill('Cliente de prueba');
    await page.getByTestId('sofia-crm-pipeline-customer-result').first().click();
    await page.getByTestId('sofia-crm-tasks-input-title').fill('Tarea creada desde navegador');
    await page.getByTestId('sofia-crm-tasks-submit').click();
    await expect(page.getByTestId('sofia-crm-tasks-input-title')).toHaveValue('');
    await expect(page.getByText('Tarea creada desde navegador', { exact: true })).toBeVisible();
    results.push({ check: 'task form creates and refreshes real persisted task', status: 'PASS' });
    await page.goto('http://127.0.0.1:3337/sofia/crm/pipeline');
    await page.getByTestId('sofia-crm-pipeline-new-lead-toggle').click();
    await page.getByTestId('sofia-crm-pipeline-customer-search').fill('Cliente de prueba');
    await page.getByTestId('sofia-crm-pipeline-customer-result').first().click();
    await page.getByTestId('sofia-crm-pipeline-create-lead-title').fill('Oportunidad creada desde navegador');
    const savedLead = page.waitForResponse(response => response.url().endsWith('/api/admin/sofia/crm/leads') && response.request().method() === 'POST');
    await page.getByTestId('sofia-crm-pipeline-create-lead-submit').click();
    const leadResponse = await savedLead;
    assert.equal(leadResponse.status(), 201);
    receipts.sofiaCrmCreateLeadReceiptSchema.parse(await leadResponse.json());
    await expect(page.getByTestId('sofia-crm-pipeline-create-lead-form')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('Oportunidad creada desde navegador', { exact: true })).toBeVisible();
    results.push({ check: 'opportunity form creates and refreshes real persisted lead', status: 'PASS' });
    await page.goto(`http://127.0.0.1:3337/sofia/crm/customers/${customer.id}`);
    await page.getByTestId('sofia-customer360-tab-notes').click();
    for (const text of ['Primera nota desde navegador', 'Segunda nota desde navegador']) {
      await page.getByTestId('sofia-customer360-note-input').fill(text);
      await page.getByTestId('sofia-customer360-note-submit').click();
      await expect(page.getByTestId('sofia-customer360-note-input')).toHaveValue('');
      await expect(page.getByText(text, { exact: true })).toBeVisible();
    }
    assert.equal(await prisma.crmNote.count({ where: { customerId: customer.id } }), 3);
    results.push({ check: 'two distinct notes from real browser, persisted and refreshed', status: 'PASS' });
    await page.getByTestId('sofia-customer360-tab-notes').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('sofia-customer360-tab-cases')).toBeFocused();
    results.push({ check: 'customer tabs keyboard navigation', status: 'PASS' });
    for (const [from, to] of [['/sofia/customers', '/sofia/crm/customers'], [`/sofia/customers/${customer.id}`, `/sofia/crm/customers/${customer.id}`]]) {
      await page.goto(`http://127.0.0.1:3337${from}`); await page.waitForURL(`**${to}`);
    }
    results.push({ check: 'legacy routes preserve canonical destinations', status: 'PASS' });
    expectedFailure = true;
    await page.route('**/api/admin/sofia/dashboard/summary', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'isolated failure' }) }));
    await page.goto('http://127.0.0.1:3337/sofia');
    await expect(page.getByTestId('sofia-overview-error')).toBeVisible({ timeout: 15_000 });
    await page.unroute('**/api/admin/sofia/dashboard/summary');
    await page.getByRole('button', { name: 'Reintentar', exact: true }).click();
    await expect(page.getByTestId('sofia-overview-stats')).toBeVisible();
    expectedFailure = false;
    results.push({ check: 'real error and query retry without mutation', status: 'PASS' });
    assert.deepEqual(errors, []);
    const mode = process.env.SOFIA_REVIEW_DIAGNOSTIC === '1' ? 'DIAGNOSTIC_ONLY' : 'FULL_REVIEW';
    if (mode === 'FULL_REVIEW') assert.equal(results.filter(result => result.route).length, 26);
    const report = { mode, results, checks: results.length, browserErrors: errors, productionTouched: false, realMessagesSent: 0,
      ownerDatabaseTouched: false, fixtureDatabaseDestroyedByLead: 'pending' };
    writeFileSync(resolve(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ checks: results.length, status: mode === 'FULL_REVIEW' ? 'PASS' : mode, output, realMessagesSent: 0 }));
  } catch (error) {
    if (page) {
      mkdirSync(output, { recursive: true });
      await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true });
      const diagnostics = await page.locator('[role="alert"], [data-testid$="-error"]').allTextContents();
      const observers = await page.evaluate(() => {
        const element = document.querySelector('[data-testid="sofia-crm-pipeline-create-lead-form"]');
        const property = element && Object.keys(element).find(key => key.startsWith('__reactFiber$'));
        const found = [];
        let fiber = property ? element[property] : null;
        for (let level = 0; fiber && level < 15; level++, fiber = fiber.return) {
          let hook = fiber.memoizedState;
          for (let index = 0; hook && index < 30; index++, hook = hook.next) {
            const observer = hook.memoizedState;
            if (observer && typeof observer.getCurrentResult === 'function') {
              const state = observer.getCurrentResult();
              found.push({ component: fiber.type?.name, index, status: state.status, failureCount: state.failureCount,
                hasData: Boolean(state.data), error: state.error?.message });
            }
          }
        }
        return found;
      });
      writeFileSync(resolve(output, 'failure.json'), JSON.stringify({ message: error.message, results, diagnostics, observers, errors }, null, 2));
      console.error(JSON.stringify({ diagnostics, observers, errors }));
    }
    throw error;
  } finally {
    await browser?.close();
    if (webStarted) docker('stop', webName);
    await closeTestApp(app);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
