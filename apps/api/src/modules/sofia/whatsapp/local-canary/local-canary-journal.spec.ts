/* eslint-disable security/detect-non-literal-fs-filename -- Paths are isolated mkdtemp fixtures, removed after every test. */
import fs from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { LocalCanaryJournal } from './local-canary-journal';
import { localCanaryGrantHash, localCanarySigningBytes, verifyLocalCanaryGrant } from './local-canary-grant';

// Ephemeral signing keys never leave this process; all filesystem fixtures are temporary.
const keys = generateKeyPairSync('ed25519');
const trust = {
  publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  fingerprintSha256: createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
};
const at = new Date('2026-11-16T12:00:00Z');
const canaryId = 'a64f5c7c-210e-4aaa-ae65-99d7f7f23101';
const context = {
  canaryId, releaseSha: 'a'.repeat(40), apiImageDigest: `sha256:${'b'.repeat(64)}`,
  databaseIdentityHash: 'c'.repeat(64), accountIdentityHash: 'd'.repeat(64),
  recipientIdentityHash: 'e'.repeat(64), operatorId: 'operator-test', environment: 'local' as const,
};
function grant(grantId = '93569444-d221-4f3e-a9af-a626fb486102') {
  const payload = {
    ...context, version: 1, kind: 'LOCAL_WHATSAPP_CANARY', grantId,
    issuedAt: '2026-11-16T11:59:00Z', notBefore: '2026-11-16T11:59:00Z',
    expiresAt: '2026-11-16T12:14:00Z', maxMessages: 2,
    templates: [
      { id: 'PICKUP_READY_TEST', bodyHash: '1'.repeat(64) },
      { id: 'DELIVERY_DISPATCHED_TEST', bodyHash: '2'.repeat(64) },
    ],
  };
  return verifyLocalCanaryGrant({ payload,
    signature: sign(null, localCanarySigningBytes(payload), keys.privateKey).toString('base64'),
  }, trust, context, at);
}

describe('offline local canary host journal', () => {
  let temporary: string;
  let root: string;
  const create = () => new LocalCanaryJournal({ rootPath: root, expectedRootPath: root, canaryId });
  const slot = (n: number) => join(root, canaryId, `${n}.reserve.json`);
  const outcome = (n: number, result: string) => {
    // Synthetic future-executor evidence, NOT an available application settlement path.
    const reserved = JSON.parse(fs.readFileSync(slot(n), 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(join(root, canaryId, `${n}.result.json`), JSON.stringify({ ...reserved,
      result, finalizedAt: at.toISOString(),
    }), { mode: 0o600, flag: 'wx' });
  };
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(at);
    temporary = fs.mkdtempSync(join(fs.realpathSync('/var/tmp'), 'canary-journal-test-'));
    root = join(temporary, 'journal');
    fs.mkdirSync(root, { mode: 0o700 });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(temporary, { recursive: true, force: true });
  });

  it('requires explicit arming; reserve never creates a mission or metadata', () => {
    const journal = create();
    expect(() => journal.reserve(grant(), 'PICKUP_READY_TEST')).toThrow('NOT_ARMED');
    expect(fs.readdirSync(root)).toEqual([]);
  });
  it('durably arms and pins both root and mission to the exact verified grant', () => {
    const sync = jest.spyOn(fs, 'fsyncSync');
    const verified = grant();
    create().arm(verified);
    expect(sync).toHaveBeenCalled();
    const meta = JSON.parse(fs.readFileSync(join(root, 'root.json'), 'utf8')) as Record<string, unknown>;
    expect(meta.grantHash).toBe(localCanaryGrantHash(verified));
    expect(meta.canaryId).toBe(canaryId);
    expect(fs.statSync(join(root, canaryId)).mode & 0o777).toBe(0o700);
    expect(() => create().arm(verified)).toThrow('ALREADY_ARMED');
    expect(() => create().reserve(grant('83569444-d221-4f3e-a9af-a626fb486102'), 'PICKUP_READY_TEST')).toThrow('GRANT_MISMATCH');
  });
  it('persists an exclusive immutable reservation before returning; restart and DB rollback cannot refund it', () => {
    const verified = grant();
    create().arm(verified);
    const receipt = create().reserve(verified, 'PICKUP_READY_TEST');
    expect(Object.isFrozen(receipt)).toBe(true);
    const bytes = fs.readFileSync(slot(1), 'utf8');
    expect(JSON.parse(bytes)).toMatchObject({ slot: 1, templateId: 'PICKUP_READY_TEST' });
    expect(fs.statSync(slot(1)).mode & 0o777).toBe(0o600);
    expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow('PENDING');
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow();
    expect(fs.readFileSync(slot(1), 'utf8')).toBe(bytes);
  });
  it('never trusts caller supplied results or replayed receipts to clear PENDING', () => {
    const verified = grant();
    const journal = create();
    journal.arm(verified);
    const receipt = journal.reserve(verified, 'PICKUP_READY_TEST');
    expect(() => journal.finalize(receipt, 'SENT')).toThrow('TRUSTED_EXECUTOR_REQUIRED');
    expect(() => create().finalize(JSON.parse(JSON.stringify(receipt)), 'REJECTED')).toThrow('TRUSTED_EXECUTOR_REQUIRED');
    expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow('PENDING');
  });
  it.each(['SENT', 'REJECTED'])('never refunds %s and consumes at most two distinct templates across restarts', (result) => {
    const verified = grant();
    create().arm(verified);
    create().reserve(verified, 'PICKUP_READY_TEST');
    outcome(1, result);
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('TEMPLATE_REPLAY');
    expect(create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toMatchObject({ slot: 2 });
    outcome(2, 'SENT');
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('EXHAUSTED');
    expect(() => create().arm(verified)).toThrow('ALREADY_ARMED');
  });
  it('UNKNOWN_RESULT permanently blocks even the other unused template', () => {
    const verified = grant();
    create().arm(verified);
    create().reserve(verified, 'PICKUP_READY_TEST');
    outcome(1, 'UNKNOWN_RESULT');
    expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow('UNKNOWN_RESULT');
  });
  it('honors an atomic lock owned by another process and never steals it', () => {
    create().arm(grant());
    const child = spawnSync(process.execPath, ['-e',
      'require("node:fs").mkdirSync(process.argv[1],{mode:0o700})', join(root, '.lock')]);
    expect(child.status).toBe(0);
    expect(() => create().reserve(grant(), 'PICKUP_READY_TEST')).toThrow('LOCKED');
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    expect(fs.existsSync(slot(1))).toBe(false);
  });
  it('serializes a competing instance while the first reservation is being fsynced', () => {
    const verified = grant();
    create().arm(verified);
    const actualSync = fs.fsyncSync;
    let competed = false;
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (!competed && fs.existsSync(slot(1))) {
        competed = true;
        expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow('LOCKED');
      }
      actualSync(fd);
    });
    create().reserve(verified, 'PICKUP_READY_TEST');
    expect(competed).toBe(true);
  });
  it('keeps the lock after fsync uncertainty and blocks future instances', () => {
    const verified = grant();
    create().arm(verified);
    jest.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('synthetic EIO'); });
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('IO_UNCERTAIN');
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('LOCKED');
  });
  it('does not refund a slot when its own fsync fails after exclusive creation', () => {
    const verified = grant();
    create().arm(verified);
    const actualSync = fs.fsyncSync;
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (fs.fstatSync(fd).isFile() && fs.existsSync(slot(1))) throw new Error('synthetic slot EIO');
      actualSync(fd);
    });
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('IO_UNCERTAIN');
    expect(fs.existsSync(slot(1))).toBe(true);
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    jest.restoreAllMocks();
    expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow('LOCKED');
    expect(() => create().arm(verified)).toThrow('LOCKED');
  });
  it('never repairs or rearms interrupted provisioning', () => {
    const actualSync = fs.fsyncSync;
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (fs.fstatSync(fd).isFile()) throw new Error('synthetic provisioning EIO');
      actualSync(fd);
    });
    expect(() => create().arm(grant())).toThrow('IO_UNCERTAIN');
    jest.restoreAllMocks();
    expect(() => create().arm(grant())).toThrow('LOCKED');
    expect(() => create().reserve(grant(), 'PICKUP_READY_TEST')).toThrow('LOCKED');
  });
  it('retains the lock if directory fsync fails after the slot file is durable', () => {
    const verified = grant();
    create().arm(verified);
    const actualSync = fs.fsyncSync;
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (fs.fstatSync(fd).isDirectory() && fs.existsSync(slot(1))) throw new Error('synthetic directory EIO');
      actualSync(fd);
    });
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('IO_UNCERTAIN');
    expect(fs.existsSync(slot(1))).toBe(true);
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
  });
  it('closes again if fsync fails after lock release; no successful receipt escapes', () => {
    const verified = grant();
    create().arm(verified);
    const actualSync = fs.fsyncSync;
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      if (fs.existsSync(slot(1)) && !fs.existsSync(join(root, '.lock'))) throw new Error('synthetic release EIO');
      actualSync(fd);
    });
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('IO_UNCERTAIN');
    expect(fs.existsSync(slot(1))).toBe(true);
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    jest.restoreAllMocks();
    expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow('LOCKED');
  });
  it('checks real expiry after slot persistence and keeps the consumed slot closed', () => {
    const verified = grant();
    create().arm(verified);
    const actualSync = fs.fsyncSync;
    jest.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      actualSync(fd);
      if (fs.fstatSync(fd).isFile() && fs.existsSync(slot(1))) jest.setSystemTime(new Date(verified.payload.expiresAt));
    });
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow();
    expect(fs.existsSync(slot(1))).toBe(true);
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
  });
  it('rejects another fixed mission and invalid templates without consuming slots', () => {
    const verified = grant();
    const other = new LocalCanaryJournal({ rootPath: root, expectedRootPath: root,
      canaryId: 'b64f5c7c-210e-4aaa-ae65-99d7f7f23101' });
    expect(() => other.arm(verified)).toThrow('MISSION_MISMATCH');
    create().arm(verified);
    expect(() => create().reserve(verified, '../PICKUP_READY_TEST')).toThrow('TEMPLATE_INVALID');
    expect(fs.existsSync(slot(1))).toBe(false);
  });
  it('rejects expired, forged and mismatched mission grants without claiming', () => {
    const verified = grant();
    create().arm(verified);
    expect(() => create().reserve(JSON.parse(JSON.stringify(verified)), 'PICKUP_READY_TEST')).toThrow();
    jest.setSystemTime(new Date(verified.payload.expiresAt));
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow();
    expect(fs.existsSync(slot(1))).toBe(false);
  });
  it('checks TTL again after acquiring the lock', () => {
    const verified = grant();
    create().arm(verified);
    const mkdir = fs.mkdirSync;
    jest.spyOn(fs, 'mkdirSync').mockImplementation(((path: fs.PathLike, options: fs.MakeDirectoryOptions) => {
      const result = mkdir(path, options);
      if (path === join(root, '.lock')) jest.setSystemTime(new Date(verified.payload.expiresAt));
      return result;
    }) as typeof fs.mkdirSync);
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow();
    expect(fs.existsSync(slot(1))).toBe(false);
  });
  it.each(['../escape', '', 'not-a-uuid'])('rejects unsafe mission %j', (id) => {
    expect(() => new LocalCanaryJournal({ rootPath: root, expectedRootPath: root, canaryId: id })).toThrow();
  });
  it.each([0o755, 0o770, 0o777])('rejects root permissions %s', (mode) => {
    fs.chmodSync(root, mode);
    expect(create).toThrow();
  });
  it('rejects ownership mismatch without changing filesystem permissions', () => {
    jest.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);
    expect(create).toThrow('ROOT_INVALID');
  });
  it('rechecks root permissions after construction', () => {
    const journal = create();
    fs.chmodSync(root, 0o755);
    expect(() => journal.arm(grant())).toThrow('ROOT_INVALID');
    expect(fs.readdirSync(root)).toEqual([]);
  });
  it('requires an existing absolute canonical root matching external configuration', () => {
    expect(() => new LocalCanaryJournal({ rootPath: 'relative', expectedRootPath: root, canaryId })).toThrow();
    expect(() => new LocalCanaryJournal({ rootPath: root, expectedRootPath: temporary, canaryId })).toThrow();
    expect(() => new LocalCanaryJournal({ rootPath: `${root}/../journal`, expectedRootPath: root, canaryId })).toThrow();
    fs.rmdirSync(root);
    expect(create).toThrow();
  });
  it('rejects repository-contained roots', () => {
    fs.mkdirSync(join(temporary, '.git'));
    expect(create).toThrow('ROOT_INVALID');
  });
  it('rejects symlinks in the root and any ancestor', () => {
    const alias = join(temporary, 'alias');
    fs.symlinkSync(root, alias);
    expect(() => new LocalCanaryJournal({ rootPath: alias, expectedRootPath: alias, canaryId })).toThrow();
    fs.unlinkSync(alias);
    fs.symlinkSync(temporary, alias);
    expect(() => new LocalCanaryJournal({ rootPath: join(alias, 'journal'), expectedRootPath: root, canaryId })).toThrow();
  });
  it('rejects root replacement after construction', () => {
    const journal = create();
    fs.renameSync(root, join(temporary, 'previous'));
    fs.mkdirSync(root, { mode: 0o700 });
    expect(() => journal.arm(grant())).toThrow();
  });
  it.each(['root.json', `${canaryId}/grant.json`, `${canaryId}/1.reserve.json`])('rejects symlinked state %s and retains lock', (name) => {
    const verified = grant();
    create().arm(verified);
    if (name.endsWith('reserve.json')) create().reserve(verified, 'PICKUP_READY_TEST');
    const path = join(root, name);
    const target = join(temporary, 'moved');
    fs.renameSync(path, target);
    fs.symlinkSync(target, path);
    expect(() => create().reserve(verified, 'DELIVERY_DISPATCHED_TEST')).toThrow();
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
  });
  it('rejects corruption, unexpected files, and missing reservation evidence', () => {
    const verified = grant();
    create().arm(verified);
    fs.writeFileSync(join(root, canaryId, 'unexpected'), 'x', { mode: 0o600 });
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow();
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
  });
  it.each(['hardlink', 'permissions', 'corrupt', 'orphan-result', 'missing-root', 'missing-grant', 'mission-symlink'])('fails closed on %s state', (kind) => {
    const verified = grant();
    create().arm(verified);
    const metadata = join(root, canaryId, 'grant.json');
    if (kind === 'hardlink') fs.linkSync(metadata, join(temporary, 'linked'));
    if (kind === 'permissions') fs.chmodSync(metadata, 0o644);
    if (kind === 'corrupt') fs.writeFileSync(metadata, '{');
    if (kind === 'orphan-result') fs.writeFileSync(join(root, canaryId, '1.result.json'), '{}', { mode: 0o600 });
    if (kind === 'missing-root') fs.unlinkSync(join(root, 'root.json'));
    if (kind === 'missing-grant') fs.unlinkSync(metadata);
    if (kind === 'mission-symlink') {
      const target = join(temporary, 'moved-mission');
      fs.renameSync(join(root, canaryId), target);
      fs.symlinkSync(target, join(root, canaryId));
    }
    expect(() => create().reserve(verified, 'PICKUP_READY_TEST')).toThrow('IO_UNCERTAIN');
    expect(fs.existsSync(join(root, '.lock'))).toBe(true);
    expect(() => create().arm(verified)).toThrow('LOCKED');
  });
});
