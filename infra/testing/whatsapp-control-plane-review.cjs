/* Local-only control-plane integration. No provider connection or message send. */
const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const root = resolve(__dirname, '../..');
const target = new URL(process.env.TEST_DATABASE_URL ?? 'invalid:');
assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.port, '55471');
assert.equal(target.pathname, '/pos_global_adjustment_whatsapp_control_test');
assert.equal(process.env.WHATSAPP_REVIEW_WEB_IMAGE, '2x1-local-web:whatsapp-channel-final-20261120');
const docker = (...args) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], { encoding: 'utf8' });
assert.equal(docker('inspect', '--format', '{{index .Config.Labels "codex.scope"}}', '2x1-whatsapp-control-tests-20261120').trim(), 'whatsapp-control-20261120');
for (const filter of ['src 127.0.0.2 and sport = :3000', 'sport = :3339']) assert.equal(execFileSync('ss', ['-H', '-ltn', filter], { encoding: 'utf8' }).trim(), '');
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: target.href, JWT_ACCESS_SECRET: randomBytes(32).toString('hex'), JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  ADMIN_PASSWORD: randomBytes(24).toString('hex'), CRM_IDENTITY_HASH_SECRET: randomBytes(32).toString('hex'), CORS_ORIGIN: 'http://127.0.0.1:3339', APP_URL: 'http://127.0.0.1:3339',
  COOKIE_SECURE: 'false', COOKIE_SAME_SITE: 'lax', BACKUP_DIR: '/tmp/2x1-whatsapp-control-no-backups', WHATSAPP_PROVIDER: 'qr_gateway', WHATSAPP_MODE: 'receive_only',
  WHATSAPP_QR_ENABLED: 'true', WHATSAPP_INTERNAL_ENABLED: 'false', WHATSAPP_QR_DISCOVERY_MODE: 'false', WHATSAPP_QR_ALLOW_REAL_SEND: 'false', WHATSAPP_QR_ALLOW_RECEIVE: 'true', WHATSAPP_QR_SANDBOX_ONLY: 'false',
  SOFIA_PRODUCTION_ENABLED: 'false', SOFIA_AUTO_REPLY_ENABLED: 'false', SOFIA_AUTO_SAFE_ENABLED: 'false', SOFIA_AI_PROVIDER: 'rules', SOFIA_AI_MODE: 'disabled', DEEPSEEK_ENABLED: 'false',
  PHASE5_ORDER_CREATION_ENABLED: 'false', PHASE5_PAYMENT_ORCHESTRATION_ENABLED: 'false', PHASE5_KITCHEN_ENABLED: 'false', PHASE5_TEST_OPERATIONAL_ENABLED: 'false',
  PAYMENT_WEBHOOK_RECOVERY_WORKER_ENABLED: 'false', NOTIFICATION_OUTBOX_WORKER_ENABLED: 'false', DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'false',
  HERMES_BASE_URL: 'http://127.0.0.1:9', BOLD_BASE_URL: 'http://127.0.0.1:9', DEEPSEEK_BASE_URL: 'http://127.0.0.1:9',
  BOLD_API_KEY: '', BOLD_WEBHOOK_SECRET: '', DEEPSEEK_API_KEY: '', HERMES_API_TOKEN: '', HERMES_WEBHOOK_SECRET: '', GOOGLE_MAPS_API_KEY: '', OPENROUTESERVICE_API_KEY: '',
  TS_NODE_PROJECT: resolve(root, 'apps/api/tsconfig.json'), TS_NODE_TRANSPILE_ONLY: 'true',
});
const apiRequire = createRequire(resolve(root, 'apps/api/package.json'));
apiRequire('ts-node/register'); apiRequire('@nestjs/common').Logger.overrideLogger(false);
const { createTestApp, closeTestApp } = require(resolve(root, 'apps/api/src/tests/helpers/test-app.ts'));
const { seedTestData } = require(resolve(root, 'apps/api/src/tests/helpers/test-data.ts'));
const { chromium, expect } = require('@playwright/test');
const output = resolve(root, 'test-results/whatsapp-channel-authority-20261120'); mkdirSync(output, { recursive: true });
const webName = '2x1-whatsapp-control-browser-web';
async function main() {
  let app, browser, page, webStarted = false;
  const results = [], errors = [];
  try {
    const context = await createTestApp(); app = context.app; const prisma = context.prisma;
    const [identity] = await prisma.$queryRawUnsafe('SELECT current_database() AS name'); assert.equal(identity.name, 'pos_global_adjustment_whatsapp_control_test');
    assert.equal(await prisma.user.count(), 0, 'Requires new disposable DB; no reset.'); const seed = await seedTestData(prisma);
    await app.listen(3000, '127.0.0.2');
    const login = async (email, password) => (await (await fetch('http://127.0.0.2:3000/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()).accessToken;
    const admin = await login(seed.adminUser.email, seed.adminPassword), cashier = await login(seed.cashierUser.email, seed.cashierPassword);
    const request = async (path, token = admin, body) => {
      const response = await fetch(`http://127.0.0.2:3000${path}`, { method: body ? 'PATCH' : 'GET', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await request('/settings/whatsapp', null)).status, 401);
    assert.equal((await request('/settings/whatsapp', cashier)).status, 403);
    const initial = await request('/settings/whatsapp'); assert.equal(initial.status, 200); assert.equal(initial.body.revision, 0);
    const requested = Object.fromEntries(Object.keys(initial.body.requested).map(key => [key, true]));
    assert.equal((await request('/settings/whatsapp/requested', admin, { expectedRevision: 0, requested, effective: true })).status, 400);
    assert.equal((await request('/settings/whatsapp/requested', cashier, { expectedRevision: 0, requested })).status, 403);
    const saved = await request('/settings/whatsapp/requested', admin, { expectedRevision: 0, requested }); assert.equal(saved.status, 200); assert.equal(saved.body.revision, 1);
    assert.ok(Object.values(saved.body.effective).every(state => state.enabled === false && state.state === 'BLOCKED'));
    const race = await Promise.all([request('/settings/whatsapp/requested', admin, { expectedRevision: 1, requested }), request('/settings/whatsapp/requested', admin, { expectedRevision: 1, requested: { ...requested, invoice: false } })]);
    assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
    assert.equal((await request('/settings/whatsapp')).body.revision, 2);
    assert.equal(await prisma.auditLog.count({ where: { module: 'whatsapp-control-plane' } }), 2);
    results.push({ check: 'real HTTP authorization, strict payload, JSON CAS and committed audit; admin cannot activate', status: 'PASS' });
    const policyPath = '/settings/whatsapp/channel/policy';
    assert.equal((await request(policyPath, null)).status, 401);
    assert.equal((await request('/settings/whatsapp/channel/status', cashier)).status, 403);
    const initialPolicy = await request(policyPath); assert.equal(initialPolicy.status, 200);
    assert.deepEqual(initialPolicy.body, {schemaVersion:1,revision:0,enabled:false,paused:true});
    assert.equal((await request(policyPath, cashier, {expectedRevision:0,enabled:true,paused:false})).status,403);
    assert.equal((await request(policyPath, admin, {expectedRevision:0,enabled:true,paused:false,effective:true})).status,400);
    assert.equal((await request(policyPath, admin, {expectedRevision:0,enabled:true,paused:false})).status,200);
    const gateway = app.get(require(resolve(root,'apps/api/src/modules/sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service.ts')).SofiaWhatsappQrGatewayService);
    for (const [key,value] of [['SOFIA_GLOBAL_PAUSED',{paused:true}],['SOFIA_KILL_SWITCH',{active:true}]]) {
      await prisma.setting.upsert({where:{key},create:{key,value},update:{value}});
    }
    assert.deepEqual(await gateway.getQrRuntimeGate(),{allowed:true,reason:'CHANNEL_ENABLED'});
    assert.equal((await request(policyPath,admin,{expectedRevision:1,enabled:true,paused:true})).status,200);
    assert.deepEqual(await gateway.getQrRuntimeGate({skipGovernanceApproval:true}),{allowed:false,reason:'CHANNEL_PAUSED'});
    const deniedConnect = await fetch('http://127.0.0.2:3000/settings/whatsapp/channel/connect', {method:'POST',headers:{Authorization:`Bearer ${admin}`}});
    assert.equal(deniedConnect.status,400); assert.equal((await deniedConnect.json()).reason,'CHANNEL_PAUSED');
    const racePolicy = await Promise.all([0,1].map(()=>request(policyPath,admin,{expectedRevision:2,enabled:false,paused:true})));
    assert.deepEqual(racePolicy.map(r=>r.status).sort(),[200,409]);
    const audit = app.get(require(resolve(root,'apps/api/src/modules/audit/audit.service.ts')).AuditService);
    const auditLog = audit.log; audit.log = async()=>{throw new Error('injected isolated audit failure');};
    try {assert.equal((await request(policyPath,admin,{expectedRevision:3,enabled:true,paused:false})).status,503);}
    finally {audit.log = auditLog;}
    assert.equal((await request(policyPath)).body.revision,3);
    assert.equal(await prisma.auditLog.count({where:{action:'WHATSAPP_CHANNEL_POLICY_UPDATED'}}),3);
    assert.equal((await request('/settings',admin,{items:[{key:'whatsapp.channel.v1',value:{enabled:true}}]})).status,403);
    results.push({check:'global channel policy: real CAS, audit rollback, paused connect denied and SOFIA pause cannot own the channel',status:'PASS'});
    const reserved = await request('/settings', admin, { items: [{ key: 'whatsapp.control-plane.v1', value: { effective: true } }] }); assert.equal(reserved.status, 403);
    await prisma.setting.create({ data: { key: 'SOFIA_WHATSAPP_QR_SESSION_STATE', value: { qrString: 'test-private-marker' } } });
    const ordinary = await request('/settings'); assert.equal(ordinary.status, 200);
    assert.ok(!ordinary.body.some(setting => setting.key.startsWith('SOFIA_') || setting.key === 'whatsapp.control-plane.v1' || setting.key === 'whatsapp.channel.v1'));
    results.push({ check: 'generic settings cannot read QR/private state or overwrite the governed document', status: 'PASS' });
    docker('run', '-d', '--rm', '--name', webName, '--label', 'codex.scope=whatsapp-control-20261120', '--network', 'host', '--add-host', 'api:127.0.0.2', '-e', 'HOSTNAME=127.0.0.1', '-e', 'PORT=3339', '-e', 'INTERNAL_API_URL=http://api:3000', process.env.WHATSAPP_REVIEW_WEB_IMAGE); webStarted = true;
    for (let i = 0; i < 60; i++) { try { if ((await fetch('http://127.0.0.1:3339/login')).ok) break; } catch { /* startup */ } await new Promise(resolve => setTimeout(resolve, 1000)); }
    browser = await chromium.launch({ headless: true }); page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.on('pageerror', error => errors.push(error.message)); page.on('response', response => { if (response.status() >= 500) errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`); });
    for (const role of ['waiter', 'delivery']) {
      await page.goto(`http://127.0.0.1:3339/${role}/login`); const input = page.getByTestId(`${role}-login-name`); await input.fill('Prueba local');
      assert.notEqual(await input.evaluate(node => getComputedStyle(node).color), 'rgb(255, 255, 255)');
    }
    const audio = await fetch('http://127.0.0.1:3339/audio/front-desk-bell.mp3'); assert.equal(audio.status, 200);
    assert.equal(createHash('sha256').update(Buffer.from(await audio.arrayBuffer())).digest('hex'), 'cafc1f12d248806959a576c4516e63ced171ad7abbd666349a1913f5a37d18ed');
    results.push({ check: 'real login input colors and shipped licensed bell bytes', status: 'PASS' });
    await page.goto('http://127.0.0.1:3339/login'); await page.getByTestId('login-email').fill(seed.adminUser.email); await page.getByTestId('login-password').fill(seed.adminPassword);
    await page.getByTestId('login-submit').click(); await page.waitForURL('**/dashboard');
    await page.goto('http://127.0.0.1:3339/settings#whatsapp'); const panel = page.getByTestId('settings-whatsapp-control-plane');
    await expect(panel.getByRole('heading', { name: 'WhatsApp del sistema' })).toBeVisible();
    const channel = page.getByTestId('settings-whatsapp-system-channel');
    await expect(channel.getByRole('heading',{name:'Canal global de WhatsApp'})).toBeVisible();
    await expect(channel.getByRole('button',{name:'Conectar con QR',exact:true})).toBeDisabled();
    await channel.getByRole('checkbox',{name:'Canal habilitado',exact:true}).check();
    await channel.getByRole('button',{name:'Guardar configuracion',exact:true}).click();
    await expect(channel.getByText('Configuracion guardada. Los envios se autorizan por separado en cada consumidor.',{exact:true})).toBeVisible();
    assert.deepEqual((await request(policyPath)).body,{schemaVersion:1,revision:4,enabled:true,paused:true});
    await expect(panel.locator('[data-testid^="whatsapp-usage-"]')).toHaveCount(6);
    const checkbox = panel.getByRole('checkbox', { name: 'Solicitar uso: Comprobantes de compra', exact: true }); await checkbox.click();
    await panel.getByRole('button', { name: 'Guardar usos de WhatsApp' }).click();
    await expect(panel.getByText('Preferencias guardadas. No se activaron envíos.', { exact: true })).toBeVisible();
    assert.equal((await request('/settings/whatsapp')).body.revision, 3);
    for (const [width, height] of [[1440, 1000], [390, 844]]) {
      await page.setViewportSize({ width, height }); await panel.scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await page.screenshot({ path: resolve(output, `settings-${width}.png`), fullPage: true });
    }
    const final = await request('/settings/whatsapp'); assert.ok(Object.values(final.body.effective).every(state => state.enabled === false));
    assert.equal(await prisma.whatsappOutboundMessage.count({ where: { status: 'SENT' } }), 0);
    assert.deepEqual(errors, []); results.push({ check: 'real browser settings save with 6 scopes, responsive layout and zero sends', status: 'PASS' });
    writeFileSync(resolve(output, 'report.json'), JSON.stringify({ results, browserErrors: errors, productionTouched: false, ownerDatabaseTouched: false, realMessagesSent: 0 }, null, 2));
    console.log(JSON.stringify({ status: 'PASS', checks: results.length, output }));
  } catch (error) { if (page) await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true }); throw error; }
  finally { await browser?.close(); if (webStarted) docker('stop', webName); await closeTestApp(app); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
