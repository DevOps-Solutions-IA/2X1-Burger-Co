import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { AuditLog } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { AuditService } from '../../../audit/audit.service';
import {
  localCanaryGrantHash, localCanarySigningBytes, verifyLocalCanaryGrant,
  type LocalCanaryGrantPayload, type VerifiedLocalCanaryGrant,
} from './local-canary-grant';
import { LocalCanaryLedgerService } from './local-canary-ledger.service';

// Unit-only RAM signing keys. Never owner approval, provider I/O, env or PostgreSQL.
const keys = generateKeyPairSync('ed25519');
const trust = {
  publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  fingerprintSha256: createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
};
const NOW = new Date('2026-11-16T12:00:00.000Z');
const context = {
  canaryId: 'a64f5c7c-210e-4aaa-ae65-99d7f7f23101',
  releaseSha: 'a'.repeat(40), apiImageDigest: `sha256:${'b'.repeat(64)}`,
  databaseIdentityHash: 'c'.repeat(64), accountIdentityHash: 'd'.repeat(64),
  recipientIdentityHash: 'e'.repeat(64), operatorId: 'ledger-test-operator', environment: 'local' as const,
};
function grant(patch: Partial<LocalCanaryGrantPayload> = {}): VerifiedLocalCanaryGrant {
  const payload = {
    version: 1 as const, kind: 'LOCAL_WHATSAPP_CANARY' as const,
    grantId: '93569444-d221-4f3e-a9af-a626fb486102', ...context,
    issuedAt: '2026-11-16T11:59:00.000Z', notBefore: '2026-11-16T11:59:30.000Z',
    expiresAt: '2026-11-16T12:14:00.000Z', maxMessages: 2 as const,
    templates: [{ id: 'PICKUP_READY_TEST', bodyHash: '1'.repeat(64) },
      { id: 'DELIVERY_DISPATCHED_TEST', bodyHash: '2'.repeat(64) }] as const,
    ...patch,
  };
  const signature = sign(null, localCanarySigningBytes(payload), keys.privateKey).toString('base64');
  return verifyLocalCanaryGrant({ payload, signature }, trust, { ...context, canaryId: payload.canaryId }, NOW);
}

type Row = Pick<AuditLog, 'id' | 'module' | 'entity' | 'entityId' | 'action' | 'metadata' | 'actorId' | 'createdAt' | 'idempotencyKey'>;

class MemoryDatabase {
  readonly rows: Row[] = [];
  readonly lockKeys: string[] = [];
  readonly audit: AuditService;
  readonly prisma: PrismaService;
  failAction: string | undefined;
  afterLock: (() => void) | undefined;
  private sequence = 0;
  private readonly tails = new Map<string, Promise<void>>();

  constructor() {
    const transaction = jest.fn(async (work: (tx: unknown) => Promise<unknown>, options: unknown) => {
      expect(options).toEqual(expect.objectContaining({ isolationLevel: 'ReadCommitted' }));
      let locked = false;
      let release: (() => void) | undefined;
      const staged: Row[] = [];
      const tx = {
        $executeRaw: jest.fn(async (strings: TemplateStringsArray, key: string) => {
          expect(strings.join('?')).toMatch(/pg_advisory_xact_lock\(hashtext\(\?\)\)/);
          expect(key).toBe(`local-wa-canary:${context.canaryId}`);
          this.lockKeys.push(key);
          const previous = this.tails.get(key) ?? Promise.resolve();
          const held = new Promise<void>((resolve) => { release = resolve; });
          this.tails.set(key, previous.then(() => held));
          await previous;
          locked = true;
          this.afterLock?.();
          return 1;
        }),
        auditLog: {
          findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
            if (!locked) throw new Error('READ_BEFORE_LOCK');
            return structuredClone([...this.rows, ...staged].filter((row) =>
              Object.entries(where).every(([key, value]) => row[key as keyof Row] === value)));
          }),
          create: jest.fn(async ({ data }: { data: Row }) => {
            if (!locked) throw new Error('WRITE_BEFORE_LOCK');
            if (this.failAction === data.action) throw new Error('AUDIT_WRITE_FAILED');
            const row = { ...data, id: `audit-${++this.sequence}`, createdAt: new Date() };
            staged.push(row);
            return row;
          }),
        },
      };
      try {
        const result = await work(tx);
        this.rows.push(...staged);
        return result;
      } finally {
        release?.();
      }
    });
    this.prisma = { $transaction: transaction } as unknown as PrismaService;
    this.audit = new AuditService(this.prisma, { current: () => undefined } as never);
  }

  service() { return new LocalCanaryLedgerService(this.prisma, this.audit); }
  action(name: string) { return this.rows.filter((row) => row.action === name); }
}

describe('LocalCanaryLedgerService: durable append-only quota (mock database, actual grant verifier/audit)', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); });
  afterEach(() => { jest.useRealTimers(); });

  it('commits OPENED and a deterministic reservation before returning authority to perform I/O', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const audit = jest.spyOn(db.audit, 'log');
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    expect(receipt).toMatchObject({ canaryId: context.canaryId, templateId: 'PICKUP_READY_TEST' });
    expect(Object.isFrozen(receipt)).toBe(true);
    expect(receipt.idempotencyKey).toHaveLength(80);
    expect(db.rows.map((row) => row.action)).toEqual(['OPENED', 'ATTEMPT_RESERVED']);
    expect(db.action('OPENED')[0]?.metadata).toMatchObject({ grantHash: localCanaryGrantHash(verified), maxMessages: 2 });
    expect(audit.mock.calls.every(([input, tx]) => input.actorId === context.operatorId && Boolean(tx))).toBe(true);
    const other = new MemoryDatabase();
    expect(await other.service().claim(verified, 'PICKUP_READY_TEST', NOW)).toEqual(receipt);
  });

  it('rejects forged/cloned grants and unknown templates before opening a transaction', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    for (const forged of [JSON.parse(JSON.stringify(verified)), { ...verified }, null]) {
      await expect(db.service().claim(forged, 'PICKUP_READY_TEST', NOW)).rejects.toThrow();
    }
    await expect(db.service().claim(verified, 'OTHER' as never, NOW)).rejects.toThrow();
    expect(db.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('an unsettled reservation blocks both templates after restart without refund', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    const restarted = db.service();
    await expect(restarted.claim(verified, 'DELIVERY_DISPATCHED_TEST', NOW)).rejects.toThrow('UNSETTLED');
    await expect(restarted.claim(verified, 'PICKUP_READY_TEST', NOW)).rejects.toThrow();
    expect(await restarted.status(verified)).toMatchObject({ reserved: 1, unsettled: 1, remaining: 0, closed: true });
    expect(db.action('ATTEMPT_RESERVED')).toHaveLength(1);
  });

  it('consumes at most two reservations across SENT/REJECTED, instances and repeated verification', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const first = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    await db.service().settle(first, 'SENT', 'test-provider-one');
    const second = await db.service().claim(grant(), 'DELIVERY_DISPATCHED_TEST', NOW);
    await db.service().settle(second, 'REJECTED');
    await expect(db.service().claim(verified, 'PICKUP_READY_TEST', NOW)).rejects.toThrow();
    expect(await db.service().status(verified)).toMatchObject({ reserved: 2, sent: 1, rejected: 1, unknown: 0, unsettled: 0, remaining: 0, closed: true });
    expect(db.action('OPENED')).toHaveLength(1);
  });

  it('a failed provider result never refunds a template or budget slot', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const first = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    await db.service().settle(first, 'REJECTED');
    await expect(db.service().claim(verified, 'PICKUP_READY_TEST', NOW)).rejects.toThrow();
    expect(await db.service().status(verified)).toMatchObject({ reserved: 1, rejected: 1, remaining: 1, closed: false });
    await db.service().claim(verified, 'DELIVERY_DISPATCHED_TEST', NOW);
    expect(db.action('ATTEMPT_RESERVED')).toHaveLength(2);
  });

  it('UNKNOWN_RESULT closes new attempts permanently and cannot be overwritten', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    await db.service().settle(receipt, 'UNKNOWN_RESULT');
    await expect(db.service().claim(verified, 'DELIVERY_DISPATCHED_TEST', NOW)).rejects.toThrow('UNKNOWN_RESULT');
    await expect(db.service().settle(receipt, 'SENT')).rejects.toThrow();
    expect(await db.service().status(verified)).toMatchObject({ unknown: 1, remaining: 0, closed: true });
    expect(db.action('ATTEMPT_SETTLED')).toHaveLength(1);
  });

  it('records late settlement after expiry but cannot reserve or reopen an expired grant', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    jest.setSystemTime(new Date(verified.payload.expiresAt));
    expect(await db.service().settle(receipt, 'SENT')).toMatchObject({ result: 'SENT', settledAfterExpiry: true });
    await expect(db.service().claim(verified, 'DELIVERY_DISPATCHED_TEST', new Date())).rejects.toThrow();
    expect(await db.service().status(verified)).toMatchObject({ sent: 1, remaining: 0, closed: true });
  });

  it('rechecks expiry after waiting on the transaction lock', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    db.afterLock = () => jest.setSystemTime(new Date(verified.payload.expiresAt));
    await expect(db.service().claim(verified, 'PICKUP_READY_TEST', NOW)).rejects.toThrow();
    expect(db.rows).toHaveLength(0);
  });

  it('revocation before the first send is durable, idempotent and never opens quota again', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    expect(await db.service().revoke(verified)).toMatchObject({ closed: true, remaining: 0 });
    await db.service().revoke(verified);
    await expect(db.service().claim(verified, 'PICKUP_READY_TEST', NOW)).rejects.toThrow('REVOKED');
    expect(db.rows.map((row) => row.action)).toEqual(['OPENED', 'REVOKED']);
  });

  it('revocation retains outstanding evidence and still permits recording its actual late outcome', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    await db.service().revoke(verified);
    await db.service().settle(receipt, 'REJECTED');
    expect(await db.service().status(verified)).toMatchObject({ rejected: 1, closed: true, remaining: 0 });
    expect(db.action('ATTEMPT_RESERVED')).toHaveLength(1);
    expect(db.action('REVOKED')).toHaveLength(1);
  });

  it('pins the complete grant hash: reissuing a signed grant ID or template body cannot reset the canary', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    await db.service().settle(receipt, 'SENT');
    const changed = grant({ grantId: '93569444-d221-4f3e-a9af-a626fb486103' });
    for (const operation of [() => db.service().claim(changed, 'DELIVERY_DISPATCHED_TEST', NOW),
      () => db.service().status(changed), () => db.service().revoke(changed)]) {
      await expect(operation()).rejects.toThrow('GRANT_MISMATCH');
    }
    expect(db.action('OPENED')).toHaveLength(1);
  });

  it('detects persisted timestamps ahead of the clock on claim/settle/status/revoke', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    jest.setSystemTime(new Date(NOW.getTime() - 1));
    for (const operation of [() => db.service().claim(verified, 'DELIVERY_DISPATCHED_TEST', new Date()),
      () => db.service().settle(receipt, 'SENT'), () => db.service().status(verified), () => db.service().revoke(verified)]) {
      await expect(operation()).rejects.toThrow('CLOCK_ROLLBACK');
    }
    expect(db.rows).toHaveLength(2);
  });

  it.each([true, false])('serializes concurrent claims across service instances (same template: %s)', async (sameTemplate) => {
    const db = new MemoryDatabase();
    const verified = grant();
    const results = await Promise.allSettled([
      db.service().claim(verified, 'PICKUP_READY_TEST', NOW),
      db.service().claim(verified, sameTemplate ? 'PICKUP_READY_TEST' : 'DELIVERY_DISPATCHED_TEST', NOW),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(db.action('ATTEMPT_RESERVED')).toHaveLength(1);
    expect(db.action('OPENED')).toHaveLength(1);
  });

  it('an audit failure atomically rolls back opening/reservation and never returns a receipt', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    db.failAction = 'ATTEMPT_RESERVED';
    await expect(db.service().claim(verified, 'PICKUP_READY_TEST', NOW)).rejects.toThrow('AUDIT_WRITE_FAILED');
    expect(db.rows).toHaveLength(0);
    db.failAction = undefined;
    await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    expect(db.action('ATTEMPT_RESERVED')).toHaveLength(1);
  });

  it('a failed settlement audit leaves the consumed reservation unsettled and blocks new attempts', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    db.failAction = 'ATTEMPT_SETTLED';
    await expect(db.service().settle(receipt, 'SENT')).rejects.toThrow('AUDIT_WRITE_FAILED');
    await expect(db.service().claim(verified, 'DELIVERY_DISPATCHED_TEST', NOW)).rejects.toThrow('UNSETTLED');
    expect(db.action('ATTEMPT_SETTLED')).toHaveLength(0);
  });

  it('validates every receipt field against the deterministic identity and durable reservation', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    for (const patch of [{ idempotencyKey: 'wrong' }, { attemptId: 'wrong' }, { canaryId: 'wrong' },
      { templateId: 'DELIVERY_DISPATCHED_TEST' }, { templateId: 'OTHER' }]) {
      await expect(db.service().settle({ ...receipt, ...patch } as never, 'SENT')).rejects.toThrow();
    }
    await expect(new MemoryDatabase().service().settle(receipt, 'SENT')).rejects.toThrow();
    await expect(db.service().settle(receipt, 'OTHER' as never)).rejects.toThrow();
    expect(db.action('ATTEMPT_SETTLED')).toHaveLength(0);
    await db.service().settle(JSON.parse(JSON.stringify(receipt)), 'SENT');
  });

  it('makes identical settlement idempotent and never persists raw provider IDs or grants', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    const receipt = await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    const providerId = 'opaque-provider-reference-unit-only';
    const result = await db.service().settle(receipt, 'SENT', providerId);
    expect(await db.service().settle(receipt, 'SENT', providerId)).toEqual(result);
    await expect(db.service().settle(receipt, 'REJECTED', providerId)).rejects.toThrow();
    expect(db.action('ATTEMPT_SETTLED')).toHaveLength(1);
    const serialized = JSON.stringify({ rows: db.rows, status: await db.service().status(verified) });
    for (const forbidden of [providerId, verified.signature, trust.publicKeyPem, 'PRIVATE KEY', 'customerPhone', 'bodyHash']) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(db.action('ATTEMPT_SETTLED')[0]?.metadata).toMatchObject({
      providerMessageIdHash: createHash('sha256').update(providerId).digest('hex'),
    });
  });

  it('fails closed on malformed or duplicate durable evidence instead of resetting counters', async () => {
    const db = new MemoryDatabase();
    const verified = grant();
    await db.service().claim(verified, 'PICKUP_READY_TEST', NOW);
    const opened = db.action('OPENED')[0]!;
    db.rows.push({ ...opened, id: 'duplicate-opened' });
    await expect(db.service().status(verified)).rejects.toThrow('LEDGER_CORRUPT');
  });
});
