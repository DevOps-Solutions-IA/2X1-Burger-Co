import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  prepareTransactionalGrant, runTransactionalGrantTool, validateContext, verifyTransactionalGrant,
  type TransactionalGrantContext,
} from './whatsapp-transactional-grant';

const context: TransactionalGrantContext = {
  releaseSha: 'a'.repeat(40), releaseDigest: `sha256:${'b'.repeat(64)}`, epoch: 'epoch-2026-11-21',
  accountId: 'account-fixture', recipientIdentityHash: 'c'.repeat(64),
  usages: ['invoice', 'paymentReceipt'], maxMessages: 2, journalIdentityHash: 'd'.repeat(64),
};

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), '2x1-transactional-offline-'));
  const file = (name: string) => join(directory, name);
  const put = (name: string, value: string | Buffer) => writeFileSync(file(name), value, { flag: 'wx', mode: 0o600 });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
  put('context.json', JSON.stringify(context));
  put('public.pem', publicKeyPem);
  return { directory, file, put, privateKey, publicKeyPem, fingerprint };
}

test('the tool is offline and cannot execute or activate a send', () => {
  const help = runTransactionalGrantTool(['--help']);
  assert.equal(help.runtimeActivated, false);
  assert.equal(help.status, 'OFFLINE_ONLY');
  assert.throws(() => runTransactionalGrantTool(['send']));
});

test('unsigned preparation binds the release, epoch, journal and a 900-second window', () => {
  const now = new Date();
  const request = prepareTransactionalGrant(context, now);
  assert.equal(request.payload.maxMessages, 2);
  assert.equal(Date.parse(request.payload.expiresAt) - now.getTime(), 900000);
  assert.equal(request.payload.releaseSha, context.releaseSha);
  assert.equal(request.payload.releaseDigest, context.releaseDigest);
  assert.equal(request.payload.epoch, context.epoch);
  assert.equal(request.payload.journalIdentityHash, context.journalIdentityHash);
  assert.deepEqual(request.payload.usages, context.usages);
  assert.equal(Object.hasOwn(request, 'signature'), false);
});

test('prepare, assemble and verify round-trip without activating anything', () => {
  const { directory, file, put, privateKey, fingerprint } = fixture();
  try {
    const prepared = runTransactionalGrantTool(['prepare', '--context', file('context.json'),
      '--output', join(directory, 'request')]);
    assert.equal(prepared.status, 'UNSIGNED_NOT_AUTHORIZED');
    assert.equal(prepared.runtimeActivated, false);
    const signingBytes = readFileSync(prepared.signingBytesPath);
    put('signature.bin', sign(null, signingBytes, privateKey));
    const assembled = runTransactionalGrantTool(['assemble', '--request', prepared.requestPath,
      '--signature', file('signature.bin'), '--output', file('approval.json')]);
    assert.equal(assembled.status, 'SIGNED_NOT_ACTIVATED');
    assert.equal(assembled.runtimeActivated, false);
    const verified = runTransactionalGrantTool(['verify', '--context', file('context.json'),
      '--approval', file('approval.json'), '--owner-public-key', file('public.pem'), '--fingerprint', fingerprint]);
    assert.equal(verified.status, 'SIGNATURE_VALID_ONLY');
    assert.equal(verified.runtimeActivated, false);
    assert.doesNotMatch(JSON.stringify(verified), /PRIVATE KEY|recipientIdentityHash|accountId/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('preflight reports READY only when the runtime env matches the signed grant', () => {
  const { directory, file, put, privateKey, fingerprint } = fixture();
  try {
    const prepared = runTransactionalGrantTool(['prepare', '--context', file('context.json'),
      '--output', join(directory, 'request')]);
    put('signature.bin', sign(null, readFileSync(prepared.signingBytesPath), privateKey));
    runTransactionalGrantTool(['assemble', '--request', prepared.requestPath,
      '--signature', file('signature.bin'), '--output', file('approval.json')]);
    const env = [
      'NODE_ENV=test',
      'WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED=true',
      'WHATSAPP_QR_ALLOW_REAL_SEND=false',
      `RELEASE_COMMIT_SHA=${context.releaseSha}`,
      `RELEASE_IMAGE_DIGEST=${context.releaseDigest}`,
      `WHATSAPP_TRANSACTIONAL_EPOCH=${context.epoch}`,
      `WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256=${fingerprint}`,
      'WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE=/app/data/owner-public.pem',
      'WHATSAPP_TRANSACTIONAL_APPROVAL_FILE=/app/data/approval.json',
      'WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT=/app/data/whatsapp-transactional-journal',
    ].join('\n');
    put('app.env', env + '\n');
    const ready = runTransactionalGrantTool(['preflight', '--context', file('context.json'),
      '--approval', file('approval.json'), '--owner-public-key', file('public.pem'),
      '--fingerprint', fingerprint, '--env-file', file('app.env')]);
    assert.equal(ready.status, 'READY');
    assert.deepEqual(ready.blockers, []);
    put('bad.env', env.replace(`WHATSAPP_TRANSACTIONAL_EPOCH=${context.epoch}`, 'WHATSAPP_TRANSACTIONAL_EPOCH=other') + '\n');
    const blocked = runTransactionalGrantTool(['preflight', '--context', file('context.json'),
      '--approval', file('approval.json'), '--owner-public-key', file('public.pem'),
      '--fingerprint', fingerprint, '--env-file', file('bad.env')]);
    assert.equal(blocked.status, 'BLOCKED');
    assert.ok(blocked.blockers.includes('MISMATCH_WHATSAPP_TRANSACTIONAL_EPOCH'));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('tampered payload, wrong fingerprint and expired windows are rejected', () => {
  const { directory, file, put, privateKey, fingerprint } = fixture();
  try {
    const prepared = runTransactionalGrantTool(['prepare', '--context', file('context.json'),
      '--output', join(directory, 'request')]);
    put('signature.bin', sign(null, readFileSync(prepared.signingBytesPath), privateKey));
    runTransactionalGrantTool(['assemble', '--request', prepared.requestPath,
      '--signature', file('signature.bin'), '--output', file('approval.json')]);
    const approval = JSON.parse(readFileSync(file('approval.json'), 'utf8'));
    approval.payload.maxMessages = 1;
    put('tampered.json', JSON.stringify(approval));
    assert.throws(() => runTransactionalGrantTool(['verify', '--context', file('context.json'),
      '--approval', file('tampered.json'), '--owner-public-key', file('public.pem'), '--fingerprint', fingerprint]));
    assert.throws(() => runTransactionalGrantTool(['verify', '--context', file('context.json'),
      '--approval', file('approval.json'), '--owner-public-key', file('public.pem'), '--fingerprint', 'e'.repeat(64)]));
    const expired = prepareTransactionalGrant(context, new Date(Date.now() - 20 * 60_000));
    put('expired-request.json', JSON.stringify(expired.payload));
    put('expired-signature.bin', sign(null, expired.signingBytes, privateKey));
    runTransactionalGrantTool(['assemble', '--request', file('expired-request.json'),
      '--signature', file('expired-signature.bin'), '--output', file('expired-approval.json')]);
    assert.throws(() => runTransactionalGrantTool(['verify', '--context', file('context.json'),
      '--approval', file('expired-approval.json'), '--owner-public-key', file('public.pem'), '--fingerprint', fingerprint]));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('context validation rejects unsafe quotas and unknown usages', () => {
  assert.throws(() => validateContext({ ...context, maxMessages: 3 }));
  assert.throws(() => validateContext({ ...context, usages: ['invoice', 'unknown'] }));
  assert.throws(() => validateContext({ ...context, releaseSha: 'short' }));
  assert.throws(() => validateContext({ ...context, extra: true }));
});


test('commercial grant has distinct domain and exact signed account scope; local grant cannot be promoted', () => {
  const f=fixture();
  try {
    const now=new Date();
    const commercial=validateContext({...context,environment:'production',recipientIdentityHash:null,usages:['orderReady','deliveryDispatch'],maxMessages:50});
    const r=prepareTransactionalGrant(commercial,now);
    assert.equal(r.payload.version,2);
    assert.equal(r.payload.kind,'WHATSAPP_TRANSACTIONAL_COMMERCIAL');
    assert.equal(r.payload.environment,'production');
    assert.equal(r.payload.recipientIdentityHash,null);
    assert.equal(Date.parse(r.payload.expiresAt)-now.getTime(),86400000);
    assert.match(r.signingBytes.toString(),/^WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2\n/);
    const envelope={payload:r.payload,signature:sign(null,r.signingBytes,f.privateKey).toString('base64')};
    assert.deepEqual(verifyTransactionalGrant(commercial,envelope,f.publicKeyPem,f.fingerprint,now),r.payload);
    assert.throws(()=>verifyTransactionalGrant(context,envelope,f.publicKeyPem,f.fingerprint,now));
    assert.throws(()=>validateContext({...commercial,maxMessages:501}));
    assert.throws(()=>validateContext({...commercial,usages:['invoice']}));
    assert.throws(()=>validateContext({...commercial,recipientIdentityHash:'a'.repeat(64)}));
    assert.throws(()=>verifyTransactionalGrant({...commercial,maxMessages:49},envelope,f.publicKeyPem,f.fingerprint,now));
  } finally {rmSync(f.directory,{recursive:true,force:true});}
});


test('V3 is individually scoped, compatible with the production runtime, and excludes group closure', () => {
  const f = fixture();
  try {
    const scoped = validateContext({ ...context, environment: 'production', profile: 'scoped-individual-v3', usages: ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch'], maxMessages: 4 });
    const now = new Date();
    const request = prepareTransactionalGrant(scoped, now);
    assert.equal(request.payload.version, 3);
    assert.equal(request.payload.recipientIdentityHash, context.recipientIdentityHash);
    assert.equal(Date.parse(request.payload.expiresAt) - now.getTime(), 900000);
    assert.match(request.signingBytes.toString(), /^WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3\n/);
    const envelope = { payload: request.payload, signature: sign(null, request.signingBytes, f.privateKey).toString('base64') };
    assert.deepEqual(verifyTransactionalGrant(scoped, envelope, f.publicKeyPem, f.fingerprint, now), request.payload);
    assert.throws(() => validateContext({ ...scoped, usages: ['cashClose'] }));
    assert.throws(() => validateContext({ ...scoped, maxMessages: 5 }));
    assert.throws(() => validateContext({ ...scoped, recipientIdentityHash: null }));
    assert.throws(() => verifyTransactionalGrant({ ...scoped, recipientIdentityHash: 'e'.repeat(64) }, envelope, f.publicKeyPem, f.fingerprint, now));
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});


test('V4 one-account grant signs separate individual and group recipient hashes for all five usages', () => {
  const f = fixture();
  try {
    const scoped = validateContext({ ...context, environment: 'production', profile: 'scoped-all-v4', groupRecipientIdentityHash: 'e'.repeat(64), usages: ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose'], maxMessages: 5 });
    const now = new Date(); const req = prepareTransactionalGrant(scoped, now);
    assert.equal(req.payload.version, 4);
    assert.equal(req.payload.groupRecipientIdentityHash, scoped.groupRecipientIdentityHash);
    assert.equal(Date.parse(req.payload.expiresAt)-now.getTime(), 900000);
    assert.match(req.signingBytes.toString(), /^WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4\n/);
    const env = { payload: req.payload, signature: sign(null, req.signingBytes, f.privateKey).toString('base64') };
    assert.deepEqual(verifyTransactionalGrant(scoped, env, f.publicKeyPem, f.fingerprint, now), req.payload);
    assert.throws(() => validateContext({ ...scoped, groupRecipientIdentityHash: scoped.recipientIdentityHash }));
    assert.throws(() => validateContext({ ...scoped, maxMessages: 6 }));
    assert.throws(() => verifyTransactionalGrant({ ...scoped, groupRecipientIdentityHash: 'f'.repeat(64) }, env, f.publicKeyPem, f.fingerprint, now));
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});
