import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareLocalCanaryRequest, runLocalCanaryGrantTool, LOCAL_CANARY_TEST_BODIES } from './sofia-local-canary-grant';
import type { LocalCanaryGrantContext } from '../../apps/api/src/modules/sofia/whatsapp/local-canary/local-canary-grant';

const context = {
  canaryId: 'e6db33d9-3c50-4b92-a966-7e4077d92c01', environment: 'local', operatorId: 'fixture-operator',
  releaseSha: 'a'.repeat(40), apiImageDigest: `sha256:${'b'.repeat(64)}`,
  databaseIdentityHash: 'c'.repeat(64), accountIdentityHash: 'd'.repeat(64), recipientIdentityHash: 'e'.repeat(64),
} as LocalCanaryGrantContext;

test('the tool is offline and cannot execute or activate a send', () => {
  const help = runLocalCanaryGrantTool(['--help']);
  assert.equal(help.runtimeActivated, false);
  assert.equal(help.status, 'OFFLINE_ONLY');
  assert.throws(() => runLocalCanaryGrantTool(['send']));
});

test('unsigned preparation binds exactly two labeled test bodies and a 900-second window', () => {
  const now = new Date();
  const request = prepareLocalCanaryRequest(context, now);
  assert.equal(request.payload.maxMessages, 2);
  assert.equal(Date.parse(request.payload.expiresAt) - now.getTime(), 900000);
  assert.equal(request.payload.canaryId, context.canaryId);
  for (const template of request.payload.templates) {
    const body = LOCAL_CANARY_TEST_BODIES[template.id];
    assert.match(body, /PRUEBA CONTROLADA.*NO ES UN PEDIDO REAL/);
    assert.equal(template.bodyHash, createHash('sha256').update(body).digest('hex'));
  }
  assert.equal(Object.hasOwn(request, 'signature'), false);
});

test('verification of RAM-only fixture signatures never reports runtime activation', () => {
  const directory = mkdtempSync(join(tmpdir(), '2x1-canary-offline-fixture-'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const key = publicKey.export({ type: 'spki', format: 'pem' });
    const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    const request = prepareLocalCanaryRequest(context);
    const file = (name: string) => join(directory, name);
    const put = (name: string, value: string | Buffer) => writeFileSync(file(name), value, { flag: 'wx', mode: 0o600 });
    put('context.json', JSON.stringify(context)); put('request.json', JSON.stringify(request.payload));
    put('signature.bin', sign(null, request.signingBytes, privateKey)); put('public.pem', key);
    const args = ['verify', '--context', file('context.json'), '--request', file('request.json'),
      '--signature', file('signature.bin'), '--owner-public-key', file('public.pem'), '--fingerprint', fingerprint];
    const result = runLocalCanaryGrantTool(args);
    assert.equal(result.status, 'SIGNATURE_VALID_ONLY');
    assert.equal(result.runtimeActivated, false);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE KEY|recipientIdentityHash|accountIdentityHash/);
    chmodSync(file('context.json'), 0o644);
    assert.throws(() => runLocalCanaryGrantTool(args), /PROTECTED_FILE/);
    chmodSync(file('context.json'), 0o600);
    symlinkSync(file('request.json'), file('linked.json'));
    assert.throws(() => runLocalCanaryGrantTool(args.map(value => value === file('request.json') ? file('linked.json') : value)), /SYMLINK/);
    const tampered = Buffer.from(readFileSync(file('signature.bin'))); tampered[0] ^= 1;
    writeFileSync(file('signature.bin'), tampered);
    assert.throws(() => runLocalCanaryGrantTool(args));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
