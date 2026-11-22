import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const file = new URL('../src/features/settings/whatsapp-channel-contracts.ts', import.meta.url);
const component = new URL('../src/features/settings/WhatsAppSystemChannel.tsx', import.meta.url);
let contracts;
if (existsSync(file)) {
  const loaded = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText}\n})`)(createRequire(file), loaded, loaded.exports);
  contracts = loaded.exports;
}
const actor = { sub: 'test-actor', roles: ['admin'], permissions: ['settings.read', 'settings.update'] };
const status = () => ({ provider: 'qr_gateway', mode: 'receive_only', status: 'DISCONNECTED', ok: true,
  connected: false, adapterReal: true, qrAvailable: false, qrImageDataUrl: null, qrExpiresAt: null,
  updatedAt: '2026-11-20T12:00:00.000Z' });

test('channel contracts exist independently of other features', () => {
  assert.ok(contracts, 'dedicated channel contracts must exist');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /features\/sofia|admin\/sofia|console\.|localStorage|sessionStorage/);
});

test('policy and CAS patch reject malformed, extra and unsafe revision fields', () => {
  assert.ok(contracts);
  const value = { schemaVersion: 1, revision: 0, enabled: false, paused: true };
  assert.equal(contracts.whatsappChannelPolicySchema.safeParse(value).success, true);
  for (const patch of [{ schemaVersion: 2 }, { revision: -1 }, { revision: 0.5 },
    { revision: Number.MAX_SAFE_INTEGER + 1 }, { enabled: 'true' }, { sendEnabled: true }]) {
    assert.equal(contracts.whatsappChannelPolicySchema.safeParse({ ...value, ...patch }).success, false);
  }
  assert.equal(contracts.whatsappChannelPolicyPatchSchema.safeParse({ expectedRevision: 0, enabled: true, paused: false }).success, true);
  assert.equal(contracts.whatsappChannelPolicyPatchSchema.safeParse({ enabled: true, paused: false }).success, false);
});

test('read/write permissions and cache keys isolate actor, roles and permissions', () => {
  assert.ok(contracts);
  const { canReadWhatsAppChannel: read, canWriteWhatsAppChannel: write, whatsappChannelScope: scope } = contracts;
  assert.equal(read(actor), true); assert.equal(write(actor), true);
  assert.equal(read(null), false); assert.equal(write(null), false);
  assert.equal(read({ ...actor, roles: ['supervisor'] }), true);
  assert.equal(write({ ...actor, roles: ['supervisor'] }), false);
  assert.equal(read({ ...actor, roles: ['cashier'] }), false);
  assert.equal(write({ ...actor, permissions: ['settings.update'] }), false);
  for (const change of [{ sub: 'another-actor' }, { roles: ['supervisor'] }, { permissions: ['settings.read'] }]) {
    assert.notEqual(scope(actor), scope({ ...actor, ...change }));
  }
  assert.equal(scope(actor), scope({ ...actor, permissions: [...actor.permissions].reverse() }));
});

test('status fails closed and strips unused sensitive/provider fields', () => {
  assert.ok(contracts);
  const schema = contracts.whatsappChannelStatusSchema;
  assert.equal(schema.safeParse(status()).success, true);
  for (const patch of [{ provider: 'mock' }, { status: 'CONNECTED' }, { connected: true },
    { qrAvailable: true }, { qrImageDataUrl: 'https://invalid.test/image' }]) {
    assert.equal(schema.safeParse({ ...status(), ...patch }).success, false);
  }
  const parsed = schema.parse({ ...status(), phoneNumber: 'TEST_ONLY_REDACTED', lastError: 'TEST_ONLY_REDACTED' });
  assert.equal('phoneNumber' in parsed, false); assert.equal('lastError' in parsed, false);
  assert.equal(schema.safeParse({ ...status(), status: 'CONNECTED', connected: true, adapterReal: false }).success, false);
});

test('QR only renders current real-provider QR_READY images; invalid encodings are rejected', () => {
  assert.ok(contracts);
  // Synthetic image bytes generated at runtime, never a provider QR/session fixture.
  const image = 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString('base64');
  const ready = { ...status(), status: 'QR_READY', qrAvailable: true, qrImageDataUrl: image,
    qrExpiresAt: '2026-11-20T12:01:00.000Z' };
  const now = Date.parse('2026-11-20T12:00:00.000Z');
  assert.equal(contracts.channelQrImage(ready, now), image);
  for (const patch of [{ status: 'DISCONNECTED' }, { qrAvailable: false }, { adapterReal: false },
    { provider: 'mock' }, { mode: 'disabled' }, { qrExpiresAt: null }, { qrExpiresAt: 'invalid' },
    { qrExpiresAt: '2026-11-20T11:59:00.000Z' }, { qrImageDataUrl: image + '\n' },
    { qrImageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }, { qrImageDataUrl: 'data:image/png;base64,A===' },
    { qrImageDataUrl: 'data:image/png;base64,' + 'A'.repeat(500_000) }]) {
    assert.equal(contracts.channelQrImage({ ...ready, ...patch }, now), null);
  }
});

test('bounded response reader rejects oversized, invalid and unsuccessful responses without payload errors', async () => {
  assert.ok(contracts);
  const read = contracts.readWhatsAppChannelResponse;
  const schema = contracts.whatsappChannelPolicySchema;
  const value = { schemaVersion: 1, revision: 2, enabled: true, paused: true };
  assert.equal((await read(new Response(JSON.stringify(value)), schema)).revision, 2);
  await assert.rejects(() => read(new Response('TEST_ONLY_REDACTED', { status: 409 }), schema), error => error.status === 409);
  const chunks = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(250_000)); controller.enqueue(new Uint8Array(250_000)); controller.close();
  } });
  await assert.rejects(() => read(new Response(chunks), schema));
  for (const response of [new Response('x'.repeat(500_000)), new Response('{invalid'),
    new Response('{}', { headers: { 'content-length': '500000' } }), new Response('TEST_ONLY_REDACTED', { status: 409 })]) {
    await assert.rejects(() => read(response, schema), error => !error.message.includes('TEST_ONLY_REDACTED'));
  }
});

test('component is settings-only, actor-remounted, confirmed, bounded and non-optimistic', () => {
  assert.ok(existsSync(component), 'dedicated channel component must exist');
  const source = readFileSync(component, 'utf8');
  assert.doesNotMatch(source, /features\/sofia|\/admin\/|console\.|localStorage|sessionStorage|sendTextMessage|test-send|phoneNumber|operatorMessage/);
  assert.match(source, /key=\{scope\}/);
  assert.match(source, /whatsappChannelScope\(user\)/);
  assert.match(source, /refetchIntervalInBackground: false/);
  assert.match(source, /4_000/); assert.match(source, /10_000/);
  assert.match(source, /AbortSignal\.timeout/);
  assert.match(source, /\/settings\/whatsapp\/channel/);
  assert.match(source, /expectedRevision:/);
  assert.match(source, /status === 409/);
  assert.match(source, /<dialog/); assert.match(source, /showModal\(\)/);
  assert.match(source, /<Image/); assert.match(source, /unoptimized/);
  assert.match(source, /channelQrImage/);
  assert.doesNotMatch(source, /onMutate|connected: true|status: 'CONNECTED'/);
  assert.match(source, /Conservamos tu borrador/);
  assert.match(source, /submissionLock\.current = true/);
  const reload = source.slice(source.indexOf('async function reloadPolicy()'), source.indexOf('if (!canRead) return null;'));
  assert.doesNotMatch(reload, /setDraft\(null\)/);
  assert.match(reload, /revision: result\.data\.revision/);
});
