/* eslint-disable security/detect-non-literal-fs-filename -- All paths are ephemeral mkdtemp fixtures, never deployment files. */
import { ConfigService } from '@nestjs/config';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalLocalCanaryGrantPayload as canonical } from '../../sofia/whatsapp/local-canary/local-canary-grant';
import {
  WhatsappTransactionalAuthorizationService, assertTransactionalPermit, peekTransactionalPermit, peekGroupTransactionalPermit,
  type TransactionalAuthorizationContext, type TransactionalSendPermit,
} from './index';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const context: TransactionalAuthorizationContext = {
  commandId: 'command-1', outboundMessageId: 'outbound-1', usage: 'invoice',
  accountId: 'account-1', recipientIdentityHash: hash('recipient'), bodyHash: hash('body'), payloadHash: hash('payload'), documentHash: null,
  executionVersion: 1, claimOwnerHash: hash('original-claim-owner'),
};

describe('external transactional authorization (ephemeral host fixtures only)', () => {
  let base: string;
  let root: string;
  let values: Record<string, string>;
  let payload: Record<string, unknown>;
  let privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'];
  let service: WhatsappTransactionalAuthorizationService;
  let realSendEnabled: boolean;
  let localCanaryEnabled: boolean;
  let commercialEnabled: boolean;
  const write = (path: string, data: string) => fs.writeFileSync(path, data, { mode: 0o600 });
  const approve = (domain = 'WHATSAPP_TRANSACTIONAL_ACTIVATION_V1\n') => {
    const signature = sign(null, Buffer.from(domain + canonical(payload)), privateKey).toString('base64');
    write(values.WHATSAPP_TRANSACTIONAL_APPROVAL_FILE!, canonical({ payload, signature }));
  };
  const makeService = () => new WhatsappTransactionalAuthorizationService({
    get: (key: string) => key === 'WHATSAPP_QR_ALLOW_REAL_SEND' ? realSendEnabled : key === 'WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED' ? localCanaryEnabled : key === 'WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED' ? commercialEnabled : values[key],
  } as ConfigService);

  beforeEach(() => {
    base = fs.mkdtempSync(join(tmpdir(), 'transactional-authorization-'));
    fs.chmodSync(base, 0o700);
    root = join(base, 'journal');
    fs.mkdirSync(root, { mode: 0o700 });
    realSendEnabled = false;
    localCanaryEnabled = true;
    commercialEnabled = false;
    const keys = generateKeyPairSync('ed25519');
    privateKey = keys.privateKey;
    const identity = fs.statSync(root);
    values = {
      WHATSAPP_TRANSACTIONAL_APPROVAL_FILE: join(base, 'approval.json'),
      WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE: join(base, 'owner.pem'),
      WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256: createHash('sha256')
        .update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
      WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT: root,
      WHATSAPP_TRANSACTIONAL_EPOCH: 'external-deployment-1',
      RELEASE_COMMIT_SHA: 'a'.repeat(40), RELEASE_IMAGE_DIGEST: `sha256:${'b'.repeat(64)}`,
      NODE_ENV: 'development',
    };
    write(values.WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE!, keys.publicKey.export({ type: 'spki', format: 'pem' }).toString());
    payload = {
      version: 1, kind: 'WHATSAPP_TRANSACTIONAL_ACTIVATION', environment: 'local',
      releaseSha: values.RELEASE_COMMIT_SHA, releaseDigest: values.RELEASE_IMAGE_DIGEST,
      epoch: values.WHATSAPP_TRANSACTIONAL_EPOCH, grantId: 'owner-grant-1', accountId: context.accountId,
      recipientIdentityHash: context.recipientIdentityHash, usages: ['invoice', 'orderReady'],
      notBefore: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
      maxMessages: 2, journalIdentityHash: hash(canonical({ dev: identity.dev, ino: identity.ino, uid: identity.uid })),
    };
    approve();
    service = makeService();
  });
  afterEach(() => { jest.restoreAllMocks(); fs.rmSync(base, { recursive: true, force: true }); });

  it('blocks missing evidence with sanitized diagnostics and no callback', async () => {
    delete values.WHATSAPP_TRANSACTIONAL_EPOCH;
    const callback = jest.fn();
    expect(await service.inspect('invoice')).toEqual({ allowed: false, blockers: ['TRANSACTIONAL_CONFIG_INVALID'] });
    await expect(service.runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_CONFIG_INVALID');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('checks authorization without reserving; unsupported usage stays blocked', async () => {
    expect(await service.inspect('invoice')).toEqual({ allowed: true, blockers: [], accountId: context.accountId });
    expect((await service.inspect('cashClose')).allowed).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([
    ['production runtime', 'production', false, true],
    ['local canary disabled', 'development', false, false],
    ['legacy QR send enabled', 'development', true, true],
    ['test without opt-in', 'test', false, false],
  ])('blocks a local grant when %s and never invokes the transport callback', async (_label, nodeEnv, allowRealSend, allowCanary) => {
    values.NODE_ENV = nodeEnv;
    realSendEnabled = allowRealSend;
    localCanaryEnabled = allowCanary;
    service = makeService();
    const callback = jest.fn();

    expect(await service.inspect('invoice')).toEqual({ allowed: false, blockers: ['TRANSACTIONAL_RUNTIME_GATE_BLOCKED'] });
    await expect(service.runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_RUNTIME_GATE_BLOCKED');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('permits a signed, scoped local canary in test without enabling legacy QR sends', async () => {
    values.NODE_ENV = 'test';
    expect(await service.inspect('invoice')).toEqual({ allowed: true, blockers: [], accountId: context.accountId });
    expect(fs.readdirSync(root)).toEqual([]);
    const callback = jest.fn().mockResolvedValue('synthetic-provider-result');
    await expect(service.runOnce(context, callback)).resolves.toBe('synthetic-provider-result');
    expect(callback).toHaveBeenCalledTimes(1);
    await expect(service.runOnce(context, callback)).rejects.toThrow();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('requires a distinct signed commercial grant, never promotes a local grant', async () => {
    values.NODE_ENV = 'production';
    localCanaryEnabled = false;
    commercialEnabled = true;
    expect((await service.inspect('invoice')).allowed).toBe(false);
    Object.assign(payload,{version:2,kind:'WHATSAPP_TRANSACTIONAL_COMMERCIAL',environment:'production',
      recipientIdentityHash:null,maxMessages:50,usages:['orderReady','deliveryDispatch']});
    approve('WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2\n');
    expect((await service.inspect('orderReady')).allowed).toBe(true);
    const cb=jest.fn().mockResolvedValue('accepted-synthetic');
    const notice={...context,usage:'orderReady' as const,recipientIdentityHash:hash('another-bound-recipient')};
    await expect(service.runOnce({...notice,accountId:'foreign-account'},cb)).rejects.toThrow('TRANSACTIONAL_CONTEXT_BINDING_INVALID');
    await expect(service.runOnce(notice,cb)).resolves.toBe('accepted-synthetic');
    await expect(service.runOnce(notice,cb)).rejects.toThrow();
    expect(cb).toHaveBeenCalledTimes(1);
    values.NODE_ENV='test';
    localCanaryEnabled=true;
    commercialEnabled=false;
    expect((await service.inspect('orderReady')).allowed).toBe(false);
  });

  it('accepts V3 for four individual usages on one verified recipient and preserves the journal fence', async () => {
    values.NODE_ENV = 'production';
    localCanaryEnabled = false;
    commercialEnabled = true;
    const usages = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch'] as const;
    Object.assign(payload, { version: 3, kind: 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL', environment: 'production', usages, maxMessages: 4 });
    approve('WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3\n');
    const callback = jest.fn().mockResolvedValue('fixture-only');
    await expect(service.runOnce({ ...context, recipientIdentityHash: hash('foreign-recipient') }, callback)).rejects.toThrow('TRANSACTIONAL_CONTEXT_BINDING_INVALID');
    expect((await service.inspect('cashClose')).allowed).toBe(false);
    for (const [index, usage] of usages.entries()) {
      expect((await service.inspect(usage)).allowed).toBe(true);
      await expect(service.runOnce({ ...context, usage, commandId: `v3-command-${index}`, outboundMessageId: `v3-message-${index}` }, callback)).resolves.toBe('fixture-only');
    }
    expect((await service.inspect('invoice')).allowed).toBe(false);
    expect(callback).toHaveBeenCalledTimes(4);
  });

  it('rejects V3 with group usage, invalid recipient, excessive quota, or old signature domain', async () => {
    values.NODE_ENV = 'production';
    localCanaryEnabled = false;
    commercialEnabled = true;
    Object.assign(payload, { version: 3, kind: 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL', environment: 'production', usages: ['invoice'], maxMessages: 4 });
    const original = { ...payload };
    for (const invalid of [{ usages: ['invoice', 'cashClose'] }, { recipientIdentityHash: null }, { maxMessages: 5 }, { expiresAt: new Date(Date.now() + 901000).toISOString() }]) {
      Object.assign(payload, original, invalid);
      approve('WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3\n');
      expect((await service.inspect('invoice')).allowed).toBe(false);
    }
    Object.assign(payload, original);
    approve('WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2\n');
    expect((await service.inspect('invoice')).allowed).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('V4 binds all five usages to one account and separates individual from group recipient', async () => {
    values.NODE_ENV = 'production'; localCanaryEnabled = false; commercialEnabled = true;
    const groupHash = hash('test-group@g.us');
    const usages = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose'] as const;
    Object.assign(payload, { version: 4, kind: 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL', environment: 'production', usages, maxMessages: 5, groupRecipientIdentityHash: groupHash });
    approve('WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4\n');
    const cb = jest.fn().mockResolvedValue('fixture-only');
    await expect(service.runOnce({ ...context, usage: 'cashClose' }, cb)).rejects.toThrow('TRANSACTIONAL_CONTEXT_BINDING_INVALID');
    await expect(service.runOnce({ ...context, recipientIdentityHash: groupHash }, cb)).rejects.toThrow('TRANSACTIONAL_CONTEXT_BINDING_INVALID');
    await expect(service.runOnce({ ...context, accountId: 'wrong-account' }, cb)).rejects.toThrow('TRANSACTIONAL_CONTEXT_BINDING_INVALID');
    for (const [i, usage] of usages.entries()) {
      expect((await service.inspect(usage)).allowed).toBe(true);
      await expect(service.runOnce({ ...context, usage, recipientIdentityHash: usage === 'cashClose' ? groupHash : context.recipientIdentityHash,
        commandId: `v4-command-${i}`, outboundMessageId: `v4-outbound-${i}` }, cb)).resolves.toBe('fixture-only');
    }
    expect(cb).toHaveBeenCalledTimes(5);
    expect((await service.inspect('cashClose')).allowed).toBe(false);
  });

  it('group inspection and group permit require exact V4 destination', async () => {
    values.NODE_ENV = 'production'; localCanaryEnabled = false; commercialEnabled = true;
    const groupHash = hash('group-fixture');
    Object.assign(payload,{version:4,kind:'WHATSAPP_TRANSACTIONAL_SCOPED_ALL',environment:'production',usages:['cashClose','invoice'],maxMessages:2,groupRecipientIdentityHash:groupHash});
    approve('WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4\n');
    expect((await service.inspectGroupRecipient(context.accountId,groupHash)).allowed).toBe(true);
    expect((await service.inspectGroupRecipient(context.accountId,context.recipientIdentityHash)).allowed).toBe(false);
    expect((await service.inspectGroupRecipient('another',groupHash)).allowed).toBe(false);
    await service.runOnce(context,async permit=>{ expect(()=>peekGroupTransactionalPermit(permit,context)).toThrow('TRANSACTIONAL_PERMIT_INVALID'); });
    const groupContext={...context,commandId:'group-cmd',outboundMessageId:'group-intent',usage:'cashClose' as const,recipientIdentityHash:groupHash};
    await service.runOnce(groupContext,async permit=>{ expect(peekGroupTransactionalPermit(permit,groupContext)).toEqual(groupContext); });
  });

  it('V4 rejects missing or identical group hash, six slots and V3 signature', async () => {
    values.NODE_ENV = 'production'; localCanaryEnabled = false; commercialEnabled = true;
    Object.assign(payload, { version: 4, kind: 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL', environment: 'production', usages: ['cashClose'], maxMessages: 5, groupRecipientIdentityHash: hash('test-group') });
    const original = { ...payload };
    for (const invalid of [{ groupRecipientIdentityHash: context.recipientIdentityHash }, { groupRecipientIdentityHash: null }, { maxMessages: 6 }]) {
      Object.assign(payload, original, invalid); approve('WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4\n');
      expect((await service.inspect('cashClose')).allowed).toBe(false);
    }
    Object.assign(payload, original); approve('WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3\n');
    expect((await service.inspect('cashClose')).allowed).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([
    ['executionVersion', -1], ['executionVersion', 1.5], ['executionVersion', Number.MAX_SAFE_INTEGER + 1],
    ['executionVersion', NaN], ['executionVersion', Infinity], ['executionVersion', '1'],
    ['executionVersion', undefined], ['executionVersion', null],
    ['claimOwnerHash', ''], ['claimOwnerHash', 'not-a-sha256'], ['claimOwnerHash', undefined], ['claimOwnerHash', null],
  ])('rejects invalid claim context %s=%s before any journal writes', async (field, value) => {
    const callback = jest.fn();
    await expect(service.runOnce({ ...context, [field]: value } as TransactionalAuthorizationContext, callback))
      .rejects.toThrow('TRANSACTIONAL_CONTEXT_INVALID');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each(['executionVersion', 'claimOwnerHash'] as const)('requires the claim context field %s', async field => {
    const missing: Record<string, unknown> = { ...context };
    delete missing[field];
    await expect(service.runOnce(missing as TransactionalAuthorizationContext, async () => undefined))
      .rejects.toThrow('TRANSACTIONAL_CONTEXT_INVALID');
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([0, Number.MAX_SAFE_INTEGER])('persists safe execution version %s and returns original claim in the full proof', async executionVersion => {
    const original = { ...context, executionVersion };
    const binding = { commandId: context.commandId, outboundMessageId: context.outboundMessageId,
      recipientIdentityHash: context.recipientIdentityHash, bodyHash: context.bodyHash, documentHash: context.documentHash };
    await service.runOnce(original, async permit => {
      const peeked = peekTransactionalPermit(permit, binding);
      expect(peeked.executionVersion).toBe(executionVersion);
      expect(peeked.claimOwnerHash).toBe(context.claimOwnerHash);
      const reservation = fs.readdirSync(root).find(name => name.startsWith('slot-'))!;
      expect(JSON.parse(fs.readFileSync(join(root, reservation), 'utf8')).context).toEqual(original);
      expect(await assertTransactionalPermit(permit, binding)).toEqual(original);
    });
  });

  it.each(['executionVersion', 'claimOwnerHash'] as const)('rejects replaced %s if supplied in a transport binding', async field => {
    await service.runOnce(context, async permit => {
      const replacement = { ...context, [field]: field === 'executionVersion' ? 2 : hash('replacement-owner') };
      expect(() => peekTransactionalPermit(permit, replacement)).toThrow('TRANSACTIONAL_PERMIT_INVALID');
      await expect(assertTransactionalPermit(permit, replacement)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
  });

  it('burns durable quota and binds every context field before issuing a real one-shot permit', async () => {
    let retained: TransactionalSendPermit | undefined;
    const result = await service.runOnce(context, async permit => {
      retained = permit;
      expect(peekTransactionalPermit(permit, context)).toEqual(context);
      expect(Object.isFrozen(peekTransactionalPermit(permit, context))).toBe(true);
      expect(fs.readdirSync(root).filter(name => name.startsWith('slot-'))).toHaveLength(1);
      expect(await assertTransactionalPermit(permit, context)).toEqual(context);
      await expect(assertTransactionalPermit(permit, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
      return 'test-only-result';
    });
    expect(result).toBe('test-only-result');
    await expect(assertTransactionalPermit(retained!, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    await expect(assertTransactionalPermit({} as TransactionalSendPermit, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
  });

  it('binds the actual document hash or explicit null, rejecting document substitution and omission', async () => {
    await service.runOnce({ ...context, documentHash: hash('approved-pdf') }, async permit => {
      expect(peekTransactionalPermit(permit, { ...context, documentHash: hash('approved-pdf') }).documentHash).toBe(hash('approved-pdf'));
      await expect(assertTransactionalPermit(permit, { ...context, documentHash: hash('replacement-pdf') }))
        .rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
    await service.runOnce({ ...context, commandId: 'command-2', outboundMessageId: 'outbound-2' }, async permit => {
      await expect(assertTransactionalPermit(permit, { ...context, commandId: 'command-2', outboundMessageId: 'outbound-2',
        documentHash: hash('unexpected-pdf') })).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
    const { documentHash: _unused, ...missing } = context;
    await expect(makeService().runOnce(missing as TransactionalAuthorizationContext, async () => undefined))
      .rejects.toThrow('TRANSACTIONAL_CONTEXT_INVALID');
  });

  it('rejects private PEM in the public key file even if the derived pin matches', async () => {
    write(values.WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE!, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    expect((await service.inspect('invoice')).allowed).toBe(false);
  });

  it('uses an atomic host lock across real independent Node processes', async () => {
    const script = `
      const { WhatsappTransactionalAuthorizationService } = require(${JSON.stringify(join(__dirname, 'transactional-authorization.service.ts'))});
      const config = JSON.parse(process.argv[1]);
      const context = JSON.parse(process.argv[2]);
      new WhatsappTransactionalAuthorizationService({ get: key => config[key] })
        .runOnce(context, async () => { process.stdout.write('ALLOWED'); })
        .catch(error => { if (!/^TRANSACTIONAL_/.test(error.message)) process.exitCode = 1; });
    `;
    const childConfig = { ...values, NODE_ENV: 'development', WHATSAPP_QR_ALLOW_REAL_SEND: false, WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED: true };
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), '-e', script,
        JSON.stringify(childConfig), JSON.stringify({ ...context, commandId: `process-${index}`, outboundMessageId: `process-out-${index}` })],
      { cwd: join(__dirname, '../../../..'), stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += String(data); });
      child.stderr.on('data', data => { stderr += String(data).slice(0, 2048); });
      child.on('error', reject);
      child.on('close', code => { if (code !== 0) reject(new Error(`EPHEMERAL_WORKER_FAILED: ${stderr}`)); else resolve(stdout); });
    })));
    const allowed = results.filter(result => result === 'ALLOWED').length;
    expect(allowed).toBeLessThanOrEqual(2);
    const consumed = fs.readdirSync(root).filter(name => name.startsWith('slot-')).length;
    // A competing lock at final revalidation may burn a slot without issuing a permit.
    expect(consumed).toBeGreaterThan(0);
    expect(consumed).toBeGreaterThanOrEqual(allowed);
    expect(consumed).toBeLessThanOrEqual(2);
  }, 30000);

  it('retains a lock and burns a slot on uncertain fsync without callback or recovery', async () => {
    const actual = fs.fsyncSync;
    let calls = 0;
    jest.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      actual(fd);
      if (++calls === 3) throw new Error('sensitive low-level error not exposed');
    });
    const callback = jest.fn();
    await expect(service.runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_EVIDENCE_UNAVAILABLE');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    expect(fs.readdirSync(root).filter(name => name.startsWith('slot-'))).toHaveLength(1);
    await expect(makeService().runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_JOURNAL_LOCKED');
  });

  it('restores the fail-closed lock if the final unlock directory sync is uncertain', async () => {
    const actual = fs.fsyncSync;
    let calls = 0;
    jest.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      actual(fd);
      if (++calls === 8) throw new Error('uncertain unlock');
    });
    const callback = jest.fn();
    await expect(service.runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_EVIDENCE_UNAVAILABLE');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    expect(fs.readdirSync(root).filter(name => name.startsWith('slot-'))).toHaveLength(1);
  });

  it('checks expiry after final reservation fsync and never refunds the consumed slot', async () => {
    const actual = fs.fsyncSync;
    let calls = 0;
    const time = jest.spyOn(Date, 'now');
    jest.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      actual(fd);
      if (++calls === 8) time.mockReturnValue(Date.parse(payload.expiresAt as string));
    });
    const callback = jest.fn();
    await expect(service.runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_GRANT_TIME_INVALID');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.readdirSync(root).filter(name => name.startsWith('slot-'))).toHaveLength(1);
    time.mockRestore();
    await expect(makeService().runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_COMMAND_RESERVED');
  });

  it('checks expiry immediately before callback even if the clock crosses while making the proof', async () => {
    const start = Date.now(), end = Date.parse(payload.expiresAt as string);
    let reads = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => ++reads >= 6 ? end : start);
    const callback = jest.fn(async () => undefined);
    await expect(service.runOnce(context, callback)).rejects.toThrow('TRANSACTIONAL_GRANT_TIME_INVALID');
    expect(callback).not.toHaveBeenCalled();
    expect(fs.readdirSync(root).filter(name => name.startsWith('slot-'))).toHaveLength(1);
  });

  it('rejects omission of document binding even for text', async () => {
    await service.runOnce(context, async permit => {
      const { documentHash: _unused, ...missing } = context;
      await expect(assertTransactionalPermit(permit, missing as typeof context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
  });

  it('blocks a transport claim if another journal operation became uncertain', async () => {
    await service.runOnce(context, async permit => {
      fs.mkdirSync(join(root, '.lock'), { mode: 0o700 });
      await expect(assertTransactionalPermit(permit, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
  });

  it('counts corrupt existing slots without reading or repairing them, also after resigning', async () => {
    write(join(root, `slot-${hash(payload.grantId as string)}-1.json`), '');
    payload.expiresAt = new Date(Date.now() + 70000).toISOString(); approve();
    await service.runOnce(context, async () => undefined);
    expect((await makeService().inspect('invoice')).allowed).toBe(false);
    expect(fs.readFileSync(join(root, `slot-${hash(payload.grantId as string)}-1.json`), 'utf8')).toBe('');
  });

  it('blocks preexisting command markers without inspecting their contents', async () => {
    write(join(root, `command-${hash(context.commandId)}.json`), '');
    await expect(service.runOnce(context, async () => undefined)).rejects.toThrow('TRANSACTIONAL_COMMAND_RESERVED');
    expect(fs.readdirSync(root).filter(name => name.startsWith('slot-'))).toHaveLength(0);
  });

  it('burns a claim before validation, including forged bindings and concurrent assertions', async () => {
    await service.runOnce(context, async permit => {
      await expect(assertTransactionalPermit(permit, { ...context, bodyHash: hash('changed') }))
        .rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
      await expect(assertTransactionalPermit(permit, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
    await service.runOnce({ ...context, commandId: 'command-2', outboundMessageId: 'outbound-2' }, async permit => {
      const results = await Promise.allSettled([assertTransactionalPermit(permit, {
        ...context, commandId: 'command-2', outboundMessageId: 'outbound-2',
      }), assertTransactionalPermit(permit, context)]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    });
  });

  it('claims before inspecting caller bindings so reentrant proxy traps cannot double-claim', async () => {
    await service.runOnce(context, async permit => {
      let inner: Promise<TransactionalAuthorizationContext> | undefined;
      let entered = false;
      const binding = new Proxy({ ...context }, {
        ownKeys: target => {
          if (!entered) { entered = true; inner = assertTransactionalPermit(permit, context); }
          return Reflect.ownKeys(target);
        },
      });
      const outer = assertTransactionalPermit(permit, binding);
      const results = await Promise.allSettled([outer, inner!]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    });
  });

  it('invalidates an unused permit in finally even when callback throws UNKNOWN_RESULT', async () => {
    let retained: TransactionalSendPermit | undefined;
    await expect(service.runOnce(context, async permit => { retained = permit; throw new Error('UNKNOWN_RESULT'); }))
      .rejects.toThrow('UNKNOWN_RESULT');
    await expect(assertTransactionalPermit(retained!, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    await expect(makeService().runOnce(context, async () => 'retry')).rejects.toThrow('TRANSACTIONAL_COMMAND_RESERVED');
    await service.runOnce({ ...context, commandId: 'command-2', outboundMessageId: 'outbound-2' }, async () => 'second');
    expect((await service.inspect('invoice')).allowed).toBe(false);
    await expect(makeService().runOnce({ ...context, commandId: 'command-3', outboundMessageId: 'outbound-3' }, async () => 'third'))
      .rejects.toThrow('TRANSACTIONAL_QUOTA_EXHAUSTED');
  });

  it.each(['commandId', 'outboundMessageId'] as const)('rejects any existing %s reservation even with a new signed grant', async field => {
    await service.runOnce(context, async () => undefined);
    payload.grantId = 'owner-grant-2'; approve();
    const next = { ...context, commandId: 'command-2', outboundMessageId: 'outbound-2', [field]: context[field] };
    await expect(makeService().runOnce(next, async () => undefined)).rejects.toThrow(/TRANSACTIONAL_(COMMAND|OUTBOUND)_RESERVED/);
  });

  it('serializes independent service instances and does not steal an existing lock', async () => {
    const callbacks = jest.fn(async () => undefined);
    await Promise.allSettled(Array.from({ length: 12 }, (_, index) => makeService().runOnce({
      ...context, commandId: `concurrent-${index}`, outboundMessageId: `outbound-${index}`,
    }, callbacks)));
    expect(callbacks).toHaveBeenCalledTimes(2);
    fs.mkdirSync(join(root, '.lock'), { mode: 0o700 });
    expect((await service.inspect('invoice')).allowed).toBe(false);
    await expect(service.runOnce(context, callbacks)).rejects.toThrow('TRANSACTIONAL_JOURNAL_LOCKED');
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
  });

  it.each([
    ['environment', 'production'], ['version', 2], ['kind', 'LOCAL_WHATSAPP_CANARY'],
    ['releaseSha', 'c'.repeat(40)], ['releaseDigest', `sha256:${'c'.repeat(64)}`],
    ['epoch', 'old-epoch'], ['journalIdentityHash', '0'.repeat(64)], ['maxMessages', 3],
    ['maxMessages', 0], ['usages', ['invoice', 'invoice']], ['usages', ['marketing']],
    ['notBefore', '2026-02-30T00:00:00.000Z'], ['expiresAt', new Date(Date.now() + 1000000).toISOString()],
    ['unknown', true],
  ])('rejects signed invalid or unbound %s', async (field, value) => {
    payload[field] = value; approve();
    expect((await service.inspect('invoice')).allowed).toBe(false);
  });

  it('rejects an old signature domain and wrong owner pin', async () => {
    approve('LOCAL_WHATSAPP_CANARY_GRANT_V1\n');
    expect((await service.inspect('invoice')).allowed).toBe(false);
    approve(); values.WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256 = '0'.repeat(64);
    expect((await service.inspect('invoice')).allowed).toBe(false);
  });

  it.each(['accountId', 'recipientIdentityHash', 'bodyHash', 'payloadHash', 'commandId'] as const)(
    'rejects invalid context %s before journal writes', async field => {
      const next = { ...context, [field]: field === 'accountId' ? 'different-account' : '' };
      await expect(service.runOnce(next, async () => undefined)).rejects.toThrow(/TRANSACTIONAL_/);
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );

  it.each(['epoch', 'approval', 'expiry', 'root', 'key'])(
    're-reads %s at the transport claim after asynchronous checks', async change => {
      await service.runOnce(context, async permit => {
        await Promise.resolve();
        if (change === 'epoch') values.WHATSAPP_TRANSACTIONAL_EPOCH = 'revoked';
        if (change === 'approval') fs.unlinkSync(values.WHATSAPP_TRANSACTIONAL_APPROVAL_FILE!);
        if (change === 'expiry') jest.spyOn(Date, 'now').mockReturnValue(Date.parse(payload.expiresAt as string));
        if (change === 'root') fs.renameSync(root, join(base, 'retired-journal'));
        if (change === 'key') values.WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256 = '0'.repeat(64);
        await expect(assertTransactionalPermit(permit, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
      });
    },
  );

  it('rejects a valid replacement approval during a permit lifetime', async () => {
    await service.runOnce(context, async permit => {
      payload.grantId = 'owner-grant-2'; approve();
      await expect(assertTransactionalPermit(permit, context)).rejects.toThrow('TRANSACTIONAL_PERMIT_INVALID');
    });
  });

  it('snapshots the context before any caller mutation', async () => {
    const mutable = { ...context };
    const promise = service.runOnce(mutable, async permit => {
      mutable.bodyHash = hash('tampered');
      mutable.executionVersion = 2;
      mutable.claimOwnerHash = hash('replacement-owner');
      expect(await assertTransactionalPermit(permit, context)).toEqual(context);
    });
    await promise;
  });

  it.each(['oversized', 'duplicate', 'symlink', 'permissions', 'worktree', 'root-missing', 'root-mode', 'parent-symlink'])(
    'fails closed on unsafe deployment files: %s', async scenario => {
      const approval = values.WHATSAPP_TRANSACTIONAL_APPROVAL_FILE!;
      if (scenario === 'oversized') write(approval, ' '.repeat(16385));
      if (scenario === 'duplicate') write(approval, fs.readFileSync(approval, 'utf8').replace('{', '{"payload":null,'));
      if (scenario === 'symlink') { fs.renameSync(approval, `${approval}.real`); fs.symlinkSync(`${approval}.real`, approval); }
      if (scenario === 'permissions') fs.chmodSync(approval, 0o644);
      if (scenario === 'worktree') write(join(base, '.git'), 'gitdir: /unread-fixture-metadata');
      if (scenario === 'root-missing') fs.rmdirSync(root);
      if (scenario === 'root-mode') fs.chmodSync(root, 0o755);
      if (scenario === 'parent-symlink') {
        fs.symlinkSync(base, join(base, 'alias'));
        values.WHATSAPP_TRANSACTIONAL_APPROVAL_FILE = join(base, 'alias', 'approval.json');
      }
      expect((await service.inspect('invoice')).allowed).toBe(false);
    },
  );
});
