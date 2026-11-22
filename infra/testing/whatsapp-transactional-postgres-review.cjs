/* Disposable PostgreSQL integration only. No reset, owner env, real socket or provider traffic. */
/* eslint-disable @typescript-eslint/no-require-imports -- Standalone CommonJS harness bootstraps existing TS modules via ts-node. */
/* eslint-disable @next/next/no-html-link-for-pages -- This file is a Node integration harness, not a Next page. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const name = '2x1-whatsapp-transaction-tests-20261120';
const scope = 'whatsapp-transaction-20261120';
const port = 55472;
const database = 'pos_whatsapp_transaction_test';
const databaseUrl = `postgresql://postgres@127.0.0.1:${port}/${database}?schema=public&connection_limit=10`;
const output = path.join(root, 'test-results/whatsapp-transactional-postgres-20261120');
const apiRequire = createRequire(path.join(root, 'apps/api/package.json'));
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const secret = () => crypto.randomBytes(32).toString('hex');
const docker = (...args) => execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
const load = file => require(path.join(root, 'apps/api/src', file));
const report = {
  runId: new Date().toISOString().replace(/[:.]/g, '-'),
  fixtureOnly: true, container: name, port, bindAddress: '127.0.0.1', database, label: `codex.scope=${scope}`,
  status: 'RUNNING', checks: [], realMessagesSent: 0, mockSocketCalls: 0, ownerRuntimeTouched: false,
  ownerDatabaseTouched: false, resetUsed: false, normalBuildUsed: false,
  limits: ['Mock socket is NOT real transport or provider evidence.',
    'External epoch freshness after full-host restore cannot be proved by this host journal.'],
};
let app, prisma, work, createdContainer = false, socket, stage = 'PREFLIGHT', closeTestApp;
const pass = check => { report.checks.push({ check, status: 'PASS' }); console.log(`PASS ${check}`); };

function safeFailure(error) {
  const safe = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : undefined;
  return { stage, name: safe(error?.name) ?? 'Error', code: safe(error?.code) ?? safe(error?.message) ?? 'REVIEW_ASSERTION_OR_DEPENDENCY_FAILED',
    dependency: safe(error?.type), token: safe(error?.context?.name?.name ?? error?.context?.name),
    dependencyIndex: Number.isSafeInteger(error?.context?.index) ? error.context.index : undefined,
    dependencyTypes: Array.isArray(error?.context?.dependencies)
      ? error.context.dependencies.map(value => safe(value?.name ?? value) ?? 'UNRESOLVED') : undefined,
    expected: typeof error?.expected === 'number' ? error.expected : undefined,
    actual: typeof error?.actual === 'number' ? error.actual : undefined };
}

async function main() {
  try {
    assert.equal(docker('ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.Names}}').trim(), '', 'Never reuse a database/container.');
    await new Promise((resolve, reject) => {
      const probe = net.createServer(); probe.once('error', reject);
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
    const migrations = fs.readdirSync(path.join(root, 'prisma/migrations'), { withFileTypes: true }).filter(entry => entry.isDirectory());
    assert.equal(migrations.length, 41, 'Only the 41 existing migrations are authorized.');
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-transactional-pg-'));
    fs.chmodSync(work, 0o700);
    fs.mkdirSync(path.join(work, 'prisma'), { mode: 0o700 });
    fs.copyFileSync(path.join(root, 'prisma/schema.prisma'), path.join(work, 'prisma/schema.prisma'));
    fs.cpSync(path.join(root, 'prisma/migrations'), path.join(work, 'prisma/migrations'), { recursive: true });
    const journal = path.join(work, 'journal'); fs.mkdirSync(journal, { mode: 0o700 });
    const keys = crypto.generateKeyPairSync('ed25519');
    const keyPath = path.join(work, 'owner-test-public.pem'), approvalPath = path.join(work, 'approval-test.json');
    fs.writeFileSync(keyPath, keys.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
    const releaseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    // Only this process is scrubbed; never source .env or inherit runtime/provider credentials.
    for (const key of Object.keys(process.env)) if (!['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'TZ'].includes(key)) delete process.env[key];
    Object.assign(process.env, {
      NODE_ENV: 'test', DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl,
      JWT_ACCESS_SECRET: secret(), JWT_REFRESH_SECRET: secret(), ADMIN_PASSWORD: secret(), CRM_IDENTITY_HASH_SECRET: secret(),
      CORS_ORIGIN: 'http://127.0.0.1', APP_URL: 'http://127.0.0.1', COOKIE_SECURE: 'false', COOKIE_SAME_SITE: 'lax',
      WHATSAPP_PROVIDER: 'qr_gateway', WHATSAPP_MODE: 'receive_only', WHATSAPP_QR_ENABLED: 'true',
      WHATSAPP_INTERNAL_ENABLED: 'false', WHATSAPP_QR_ALLOW_REAL_SEND: 'false', WHATSAPP_QR_ALLOW_RECEIVE: 'true',
      WHATSAPP_QR_SANDBOX_ONLY: 'false', WHATSAPP_QR_DISCOVERY_MODE: 'false', WHATSAPP_QR_RECONNECT_ENABLED: 'false',
      WHATSAPP_QR_SESSION_NAME: 'transactional-postgres-fixture', WHATSAPP_QR_SESSION_PATH: path.join(work, 'sessions'),
      WHATSAPP_EXPECTED_ACCOUNT_ID: '573000000001', WHATSAPP_EXPECTED_BUSINESS_IDENTITY: '100000000001@lid',
      WHATSAPP_EXPECTED_SESSION_OWNER: 'transactional-postgres-fixture', WHATSAPP_AUTH_DIR: path.join(work, 'auth'),
      SOFIA_PRODUCTION_ENABLED: 'false', SOFIA_AUTO_REPLY_ENABLED: 'false', SOFIA_AUTO_SAFE_ENABLED: 'false',
      SOFIA_AI_PROVIDER: 'rules', SOFIA_AI_MODE: 'disabled', DEEPSEEK_ENABLED: 'false',
      PHASE5_ORDER_CREATION_ENABLED: 'false', PHASE5_PAYMENT_ORCHESTRATION_ENABLED: 'false',
      PHASE5_KITCHEN_ENABLED: 'false', PHASE5_TEST_OPERATIONAL_ENABLED: 'false',
      NOTIFICATION_OUTBOX_WORKER_ENABLED: 'false', PAYMENT_WEBHOOK_RECOVERY_WORKER_ENABLED: 'false',
      DELIVERY_EXTERNAL_PROVIDERS_ENABLED: 'false', DELIVERY_EXTERNAL_SMOKE_ENABLED: 'false',
      HERMES_BASE_URL: 'http://127.0.0.1:9', BOLD_BASE_URL: 'http://127.0.0.1:9', DEEPSEEK_BASE_URL: 'http://127.0.0.1:9',
      BACKUP_DIR: path.join(work, 'unused-backups'),
      WHATSAPP_TRANSACTIONAL_APPROVAL_FILE: approvalPath, WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE: keyPath,
      WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256: sha256(keys.publicKey.export({ type: 'spki', format: 'der' })),
      WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT: journal, WHATSAPP_TRANSACTIONAL_EPOCH: `fixture-epoch-${crypto.randomUUID()}`,
      RELEASE_COMMIT_SHA: releaseSha, RELEASE_IMAGE_DIGEST: `sha256:${sha256('TEST FIXTURE ONLY - NO RELEASE IMAGE ATTESTATION')}`,
      RELEASE_BUILD_ID: 'transactional-postgres-fixture', TS_NODE_PROJECT: path.join(root, 'apps/api/tsconfig.json'), TS_NODE_TRANSPILE_ONLY: 'true',
    });
    process.chdir(work);
    stage = 'CREATE_DISPOSABLE_DATABASE';
    docker('create', '--name', name, '--label', `codex.scope=${scope}`, '--label', 'codex.disposable=true',
      '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=1g', '-p', `127.0.0.1:${port}:5432`,
      '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', `POSTGRES_DB=${database}`, 'postgres:16-alpine');
    createdContainer = true;
    docker('start', name);
    const inspection = JSON.parse(docker('inspect', name))[0];
    assert.equal(inspection.Config.Labels['codex.scope'], scope);
    assert.deepEqual(inspection.HostConfig.PortBindings['5432/tcp'], [{ HostIp: '127.0.0.1', HostPort: String(port) }]);
    assert.ok(inspection.HostConfig.Tmpfs['/var/lib/postgresql/data']);
    for (let index = 0; ; index++) {
      try { docker('exec', name, 'pg_isready', '-U', 'postgres', '-d', database); break; }
      catch { assert.ok(index < 60, 'Disposable PostgreSQL startup timeout.'); await new Promise(resolve => setTimeout(resolve, 500)); }
    }
    pass('dedicated loopback-only tmpfs PostgreSQL created with exact ownership label');
    stage = 'MIGRATE_DEPLOY_EXISTING';
    execFileSync(process.execPath, [apiRequire.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(work, 'prisma/schema.prisma')],
      { cwd: work, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
    report.migrationsDeployed = 41;
    pass('41 existing migrations deployed to a new disposable database without reset');

    stage = 'APP_BOOT';
    apiRequire('ts-node/register');
    apiRequire('@nestjs/common').Logger.overrideLogger(false);
    const helpers = load('tests/helpers/test-app.ts'); closeTestApp = helpers.closeTestApp;
    const context = await helpers.createTestApp(); app = context.app; prisma = context.prisma;
    const [identity] = await prisma.$queryRawUnsafe('SELECT current_database() AS name'); assert.equal(identity.name, database);
    const [migrationCount] = await prisma.$queryRawUnsafe('SELECT count(*)::int AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL');
    assert.equal(migrationCount.count, 41);
    assert.equal(await prisma.user.count(), 0, 'Fixtures require a new empty database; no reset.');
    const get = (file, token) => app.get(load(file)[token]);
    const authorization = get('modules/whatsapp-channel/transactional-authorization/index.ts', 'WhatsappTransactionalAuthorizationService');
    const commands = get('modules/secure-command/secure-command.service.ts', 'SecureCommandService');
    const producer = get('modules/whatsapp-channel/transactional-documents/whatsapp-transactional-document-producer.service.ts', 'WhatsappTransactionalDocumentProducer');
    const consumer = get('modules/notifications/notification-intent-consumer.service.ts', 'NotificationIntentConsumerService');
    const executor = get('modules/notifications/notification-command-execution.service.ts', 'NotificationCommandExecutionService');
    const outbox = get('modules/notifications/notification-outbox.service.ts', 'NotificationOutboxService');
    const qr = get('modules/sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service.ts', 'SofiaWhatsappQrGatewayService');
    pass('actual AppModule initialized with real cross-module DI, Prisma and PostgreSQL');
    stage = 'AUTHENTICATED_HTTP';
    const seed = await load('tests/helpers/test-data.ts').seedTestData(prisma);
    await app.listen(0, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    const request = async (route, token, body, method = body === undefined ? 'GET' : 'PATCH') => {
      const response = await fetch(baseUrl + route, { method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
      return { status: response.status, body: await response.json() };
    };
    const login = async (email, password) => {
      const response = await request('/auth/login', null, { email, password }, 'POST');
      assert.equal(response.status, 201); assert.equal(typeof response.body.accessToken, 'string'); return response.body.accessToken;
    };
    const admin = await login(seed.adminUser.email, seed.adminPassword), cashier = await login(seed.cashierUser.email, seed.cashierPassword);
    assert.equal((await request('/settings/whatsapp/approvals')).status, 401);
    assert.equal((await request('/settings/whatsapp/approvals', cashier)).status, 403);
    assert.equal((await request('/settings/whatsapp/approvals', admin)).status, 200);
    const controls = await request('/settings/whatsapp', admin); assert.equal(controls.status, 200);
    const requested = { ...controls.body.requested, invoice: true, sofia: false };
    assert.equal((await request('/settings/whatsapp/requested', admin, { expectedRevision: controls.body.revision, requested })).status, 200);
    const channel = await request('/settings/whatsapp/channel/policy', admin); assert.equal(channel.status, 200);
    assert.equal((await request('/settings/whatsapp/channel/policy', admin,
      { expectedRevision: channel.body.revision, enabled: true, paused: false })).status, 200);
    assert.equal((await authorization.inspect('invoice')).allowed, false);
    assert.equal((await request('/settings/whatsapp', admin)).body.effective.invoice.enabled, false);
    assert.equal(await prisma.whatsappOutboundMessage.count({ where: { status: 'SENT' } }), 0);
    pass('admin JWT and requested/channel settings alone cannot activate without external evidence');

    stage = 'CANONICAL_PDF_FIXTURES';
    // A local object implementing the socket interface, never Baileys/bootstrap/network.
    socket = { user: { id: '573000000001@s.whatsapp.net', lid: '100000000001@lid' },
      sendMessage: async (_jid, content) => {
        report.mockSocketCalls++;
        assert.equal(process.env.WHATSAPP_QR_ALLOW_REAL_SEND, 'false');
        assert.ok(Buffer.isBuffer(content.document)); assert.equal(content.mimetype, 'application/pdf');
        assert.equal(content.document.subarray(0, 5).toString('ascii'), '%PDF-');
        assert.ok(content.document.length > 500); report.canonicalPdfBytes = content.document.length;
        return { key: { id: 'fixture-mock-socket-message-1' } };
      }, end: async () => {}, logout: async () => {}, ev: { removeAllListeners() {} } };
    qr.bootstrapRealSocket = async () => { throw new Error('REAL_SOCKET_FORBIDDEN_IN_REVIEW'); };
    qr.activeLease = await qr.ownership.acquire('transactional-postgres-fixture');
    const verified = { providerAccountId: '573000000001', businessIdentity: '100000000001@lid', sessionOwner: 'transactional-postgres-fixture' };
    Object.assign(qr.real, { socket, verifiedBinding: verified, connectionStatus: 'CONNECTED' });
    qr.intentionalShutdown = false;
    const account = await prisma.whatsappProviderAccount.create({ data: { provider: 'qr_gateway',
      externalAccountHash: sha256(verified.providerAccountId), businessIdentityHash: sha256(verified.businessIdentity),
      sessionOwnerHash: sha256(verified.sessionOwner), status: 'VERIFIED_RECEIVE_ONLY' } });
    const conversation = await prisma.whatsappConversation.create({ data: {
      phone: '573000000002', provider: 'qr_gateway', mode: 'receive_only', sofiaEnabled: false, humanStatus: 'SOFIA_PAUSED', status: 'SOFIA_PAUSED',
    } });
    // Explicit simulated history, only for canonical conversation/account binding in this new DB.
    await prisma.whatsappOutboundMessage.create({ data: { conversationId: conversation.id, accountId: account.id,
      provider: 'qr_gateway', localMessageId: 'fixture-binding-only', body: 'Fixture only - never sent', status: 'FAILED', purpose: 'SERVICE',
      recipientIdentityHash: sha256(conversation.phone), idempotencyKey: 'fixture-binding-only', rawPayload: { fixtureOnly: true, sent: false } } });
    const sale = await prisma.sale.create({ data: { number: 'FIXTURE-SALE-1', createdById: seed.adminUser.id,
      customerPhone: conversation.phone, subtotal: 10000, total: 10000, status: 'PAID',
      items: { create: [{ productId: seed.burger.id, quantity: 1, unitPrice: 10000, totalPrice: 10000 }] },
      payments: { create: [{ paymentMethodId: seed.paymentCash.id, amount: 10000 }] } } });
    const { canonicalLocalCanaryGrantPayload: canonical } = load('modules/sofia/whatsapp/local-canary/local-canary-grant.ts');
    const rootStat = fs.statSync(journal);
    const payload = { version: 1, kind: 'WHATSAPP_TRANSACTIONAL_ACTIVATION', environment: 'local',
      releaseSha, releaseDigest: process.env.RELEASE_IMAGE_DIGEST, epoch: process.env.WHATSAPP_TRANSACTIONAL_EPOCH,
      grantId: crypto.randomUUID(), accountId: account.id, recipientIdentityHash: sha256(conversation.phone), usages: ['invoice'],
      notBefore: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 240000).toISOString(), maxMessages: 1,
      journalIdentityHash: sha256(canonical({ dev: rootStat.dev, ino: rootStat.ino, uid: rootStat.uid })) };
    const signature = crypto.sign(null, Buffer.from(`WHATSAPP_TRANSACTIONAL_ACTIVATION_V1\n${canonical(payload)}`), keys.privateKey).toString('base64');
    fs.writeFileSync(approvalPath, canonical({ payload, signature }), { mode: 0o600 });
    assert.equal((await authorization.inspect('invoice')).allowed, true);
    assert.equal(await qr.getVerifiedTransactionalAccountId(), account.id);
    const enqueued = await producer.enqueueSaleReceipt(sale.id, seed.adminUser.id);
    assert.equal(enqueued.status, 'APPROVAL_PENDING'); assert.equal(enqueued.sent, false);
    const consumed = await consumer.consume(enqueued.notificationIntentId, 'postgres-fixture-worker');
    assert.equal(consumed.state, 'COMMAND_PENDING');
    let command = await prisma.sofiaCommand.findUniqueOrThrow({ where: { id: consumed.secureCommandId } });
    assert.equal(command.status, 'APPROVAL_REQUIRED');
    assert.equal(report.mockSocketCalls, 0);
    pass('canonical paid-sale fixture creates real PostgreSQL outbox/secure command, no socket I/O');

    stage = 'APPROVAL_VERSION_CAS';
    const approvalRoute = `/settings/whatsapp/approvals/${command.id}/approve`;
    assert.equal((await request(approvalRoute, cashier, { expectedVersion: command.version, confirmed: true })).status, 403);
    assert.equal((await request(approvalRoute, admin, { expectedVersion: command.version, confirmed: true, effective: true })).status, 400);
    const race = await Promise.all([0, 1].map(() => request(approvalRoute, admin, { expectedVersion: command.version, confirmed: true })));
    assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
    command = await prisma.sofiaCommand.findUniqueOrThrow({ where: { id: command.id } });
    assert.equal(command.status, 'APPROVED');
    assert.equal(await prisma.sofiaCommandApproval.count({ where: { commandId: command.id, status: 'APPROVED' } }), 1);
    assert.equal(report.mockSocketCalls, 0);
    pass('real approval PATCH RBAC/strict body/version CAS commits exactly one approval without sending');

    stage = 'FENCED_MOCK_SOCKET_DISPATCH';
    const candidate = await prisma.notificationIntent.findUniqueOrThrow({ where: { id: enqueued.notificationIntentId } });
    const dispatched = await executor.dispatch(candidate);
    assert.equal(dispatched.state, 'DISPATCHED'); assert.equal(report.mockSocketCalls, 1);
    const outbound = await prisma.whatsappOutboundMessage.findUniqueOrThrow({ where: { id: candidate.outboundMessageId } });
    const finalCommand = await prisma.sofiaCommand.findUniqueOrThrow({ where: { id: command.id } });
    assert.equal(outbound.status, 'SENT'); assert.equal(outbound.unknownResult, false); assert.equal(finalCommand.status, 'SUCCEEDED');
    assert.equal(await prisma.sofiaCommandAttempt.count({ where: { commandId: command.id, outcome: 'SUCCEEDED' } }), 1);
    assert.equal(fs.readdirSync(journal).filter(entry => entry.startsWith('slot-')).length, 1);
    assert.equal((await authorization.inspect('invoice')).allowed, false);
    pass('real signature/journal/PG claim and owner fence send one canonical PDF to an explicitly mocked socket');
    stage = 'IDEMPOTENCY_RECONCILIATION';
    const replay = await commands.execute({ commandId: command.id,
      actor: { actorId: 'notification-outbox', actorType: 'SYSTEM', roles: ['system'] }, claimOwner: 'fixture-replay' });
    assert.equal(replay.replayed, true); assert.equal(report.mockSocketCalls, 1);
    const duplicate = await producer.enqueueSaleReceipt(sale.id, seed.adminUser.id);
    assert.equal(duplicate.status, 'ALREADY_REQUESTED');
    assert.equal(duplicate.notificationIntentId, enqueued.notificationIntentId);
    const currentIntent = await prisma.notificationIntent.findUniqueOrThrow({ where: { id: candidate.id } });
    const reconciled = await outbox.reconcile({ notificationIntentId: currentIntent.id, expectedVersion: currentIntent.version,
      currentStatus: currentIntent.status, secureCommandId: command.id, outboundMessageId: outbound.id, observation: 'OUTBOUND_SUCCEEDED' });
    assert.equal(reconciled.status, 'SUCCEEDED'); assert.equal(report.mockSocketCalls, 1);
    assert.equal(await prisma.whatsappOutboundMessage.count({ where: { status: 'SENT' } }), 1);
    report.dbEvidence = { command: finalCommand.status, outbound: outbound.status, intent: reconciled.status,
      sentRowsAreMockEvidenceOnly: true, approvedRows: 1, journalSlotsConsumed: 1 };
    pass('committed command replay and duplicate canonical document request do not resend; outbox reconciles');
    report.status = 'PASS';
  } catch (error) {
    report.status = 'FAIL'; report.failure = safeFailure(error); process.exitCode = 1;
  } finally {
    stage = 'CLEANUP'; report.cleanup = {};
    if (socket) { socket.sendMessage = async () => { throw new Error('CLOSED_TEST_SOCKET'); }; report.cleanup.mockSocketClosed = true; }
    try { if (app) await closeTestApp(app); report.cleanup.appClosed = true; }
    catch { report.cleanup.appClosed = false; report.status = 'FAIL'; process.exitCode = 1; }
    if (createdContainer) {
      try {
        assert.equal(docker('inspect', '--format', '{{index .Config.Labels "codex.scope"}}', name).trim(), scope);
        docker('rm', '-f', name); report.cleanup.disposableContainerRemoved = true;
      } catch { report.cleanup.disposableContainerRemoved = false; report.status = 'FAIL'; process.exitCode = 1; }
    }
    process.chdir(root);
    if (work) fs.rmSync(work, { recursive: true, force: true });
    report.cleanup.temporaryEvidenceRemoved = true;
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, `report-${report.runId}.json`), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}
main().catch(() => { console.error('WHATSAPP_TRANSACTIONAL_REVIEW_FATAL'); process.exitCode = 1; });
