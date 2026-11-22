import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { PrismaService } from '../../../../prisma/prisma.service';
import { useGlobalAdjustmentTestDatabase } from '../../../../tests/helpers/global-adjustment.fixture';
import { AuditContextService } from '../../../audit/audit-context.service';
import { AuditService } from '../../../audit/audit.service';
import type { AuditDatabaseClient, AuditInput } from '../../../audit/audit.types';
import {
  localCanarySigningBytes, verifyLocalCanaryGrant,
  type LocalCanaryGrantContext, type VerifiedLocalCanaryGrant,
} from './local-canary-grant';
import {
  LocalCanaryLedgerService, type LocalCanaryReceipt,
} from './local-canary-ledger.service';

// NO-GO for runtime activation: append-only application code does not prevent a
// database principal from deleting/truncating the entire ledger. Without an
// independent integrity/retention boundary, replaying that grant replenishes quota.
// These tests preserve every committed audit row; they do not certify resistance
// to destructive DB access, and intentionally do not add a known-red test for it.
const EXPECTED_DATABASE = 'pos_global_adjustment_wa_canary_test';
const EXPECTED_PORT = '55469';
const MODULE = 'local_wa_canary';
const ENTITY = 'local_canary';

// Integration-only keys, created in RAM. Never mount these as runtime/owner trust.
const keys = generateKeyPairSync('ed25519');
const trust = {
  publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  fingerprintSha256: createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
};

// Persist real audit rows, then cause a real PostgreSQL FK failure in the same tx.
// This failpoint exists only in this spec, not in the production ledger/audit.
class FailingTransactionalAudit extends AuditService {
  constructor(prisma: PrismaService, private readonly failedAction: string, private readonly missingUserId: string) {
    super(prisma, new AuditContextService());
  }

  override async log(input: AuditInput, client?: AuditDatabaseClient) {
    const written = await super.log(input, client);
    if (input.action === this.failedAction) {
      if (!client) throw new Error('Audit failpoint must run inside the ledger transaction.');
      await super.log({ ...input, action: 'INTEGRATION_EXPECTED_FK_FAILURE', userId: this.missingUserId }, client);
    }
    return written;
  }
}

describe('local canary ledger: real dedicated disposable PostgreSQL', () => {
  let observer: PrismaService;
  let url: string;
  let operatorId: string;
  let databaseIdentityHash: string;
  let databaseVerified = false;
  let canaryId: string;
  let context: LocalCanaryGrantContext;
  let verified: VerifiedLocalCanaryGrant;
  const clients = new Set<PrismaService>();
  const runId = randomUUID();

  function service(prisma: PrismaService, audit = new AuditService(prisma, new AuditContextService())) {
    return new LocalCanaryLedgerService(prisma, audit);
  }

  async function connect(label: string): Promise<PrismaService> {
    const target = new URL(url);
    target.searchParams.set('connection_limit', '1');
    target.searchParams.set('application_name', `canary-ledger-test-${runId}-${label}`.slice(0, 63));
    const prisma = new PrismaService({ datasources: { db: { url: target.href } } });
    clients.add(prisma);
    const [identity] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    if (identity?.name !== EXPECTED_DATABASE) throw new Error('Local canary integration database identity mismatch.');
    return prisma;
  }

  function approval() {
    const now = new Date();
    const payload = {
      version: 1 as const, kind: 'LOCAL_WHATSAPP_CANARY' as const, ...context, grantId: randomUUID(),
      issuedAt: new Date(now.getTime() - 1_000).toISOString(),
      notBefore: new Date(now.getTime() - 1_000).toISOString(),
      expiresAt: new Date(now.getTime() + 5 * 60_000).toISOString(), maxMessages: 2 as const,
      templates: [{ id: 'PICKUP_READY_TEST', bodyHash: '1'.repeat(64) },
        { id: 'DELIVERY_DISPATCHED_TEST', bodyHash: '2'.repeat(64) }] as const,
    };
    return verifyLocalCanaryGrant({ payload,
      signature: sign(null, localCanarySigningBytes(payload), keys.privateKey).toString('base64'),
    }, trust, context, now);
  }

  const rows = () => observer.auditLog.findMany({
    where: { module: MODULE, entity: ENTITY, entityId: canaryId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  beforeAll(async () => {
    // The shared helper validates explicit local TEST_DATABASE_URL before any client connects.
    const database = useGlobalAdjustmentTestDatabase();
    const target = new URL(process.env.TEST_DATABASE_URL!);
    if (database !== EXPECTED_DATABASE || target.hostname !== '127.0.0.1' || target.port !== EXPECTED_PORT ||
        target.username !== 'postgres' || (target.searchParams.get('schema') ?? 'public') !== 'public' ||
        [...target.searchParams.keys()].some((key) => key !== 'schema') || target.searchParams.getAll('schema').length > 1) {
      throw new Error('Use only the dedicated tmpfs canary ledger PostgreSQL at 127.0.0.1:55469/pos_global_adjustment_wa_canary_test.');
    }
    url = target.href;
    observer = await connect('observer');
    const [identity] = await observer.$queryRaw<Array<{ name: string; role: string; now: Date }>>`
      SELECT current_database() AS name, current_user AS role, clock_timestamp() AS now
    `;
    if (identity?.name !== EXPECTED_DATABASE || identity.role !== 'postgres' ||
        Math.abs(Date.now() - identity.now.getTime()) > 1_000) {
      throw new Error('Canary ledger requires the dedicated database identity and synchronized Node/PostgreSQL clocks.');
    }
    databaseIdentityHash = createHash('sha256').update(JSON.stringify({ database: identity.name, role: identity.role,
      host: target.hostname, port: target.port })).digest('hex');
    databaseVerified = true;
    // Only a synthetic actor for the existing AuditLog.user FK; no login/roles/app bootstrap.
    const actor = await observer.user.create({ data: {
      email: `${runId}@canary-ledger-test.invalid`, fullName: 'Canary ledger integration operator',
      passwordHash: 'unused-no-password-login-in-this-integration-test',
    } });
    operatorId = actor.id;
  });

  beforeEach(() => {
    if (!databaseVerified) throw new Error('Local canary fixtures require verified dedicated database identity.');
    canaryId = randomUUID();
    context = { canaryId, operatorId, databaseIdentityHash, releaseSha: 'a'.repeat(40),
      apiImageDigest: `sha256:${'b'.repeat(64)}`, accountIdentityHash: 'c'.repeat(64),
      recipientIdentityHash: 'd'.repeat(64), environment: 'local' };
    verified = approval();
  });

  afterEach(async () => {
    const peers = [...clients].filter((client) => client !== observer);
    await Promise.all(peers.map(async (client) => { await client.$disconnect(); clients.delete(client); }));
  });
  afterAll(async () => {
    await Promise.all([...clients].map((client) => client.$disconnect()));
    // Preserve all append-only evidence. The lead destroys the disposable container.
  });

  it.each([true, false])('serializes independent clients under the real advisory lock (same template: %s)', async (sameTemplate) => {
    const first = await connect('concurrent-a');
    const second = await connect('concurrent-b');
    const blocker = await connect('lock-holder');
    const [a] = await first.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    const [b] = await second.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    expect(a?.pid).not.toBe(b?.pid);
    let held!: (pid: number) => void;
    let release!: () => void;
    const lockHeld = new Promise<number>((resolve) => { held = resolve; });
    const allowCommit = new Promise<void>((resolve) => { release = resolve; });
    const holding = blocker.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`local-wa-canary:${canaryId}`}))`;
      const [connection] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      held(connection!.pid);
      await allowCommit;
    }, { timeout: 10_000 }).then(() => ({ status: 'fulfilled' as const }), (reason: unknown) => ({ status: 'rejected' as const, reason }));
    let attempts: Promise<PromiseSettledResult<LocalCanaryReceipt>[]> | undefined;
    let observedBlocking = false;
    try {
      const holderPid = await Promise.race([lockHeld, holding.then(() => { throw new Error('Advisory holder ended before the lock barrier.'); })]);
      attempts = Promise.allSettled([
        service(first).claim(verified, 'PICKUP_READY_TEST', new Date()),
        service(second).claim(verified, sameTemplate ? 'PICKUP_READY_TEST' : 'DELIVERY_DISPATCHED_TEST', new Date()),
      ]);
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const waiting = await observer.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database()
            AND pid IN (${a!.pid}, ${b!.pid}) AND wait_event_type = 'Lock'
            AND ${holderPid} = ANY(pg_blocking_pids(pid))
        `;
        if (waiting.length === 2) { observedBlocking = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      release();
      await holding;
    }
    const results = await attempts!;
    expect(observedBlocking).toBe(true);
    expect((await holding).status).toBe('fulfilled');
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ message: 'LOCAL_CANARY_UNSETTLED' });
    expect((await rows()).map((row) => row.action).sort()).toEqual(['ATTEMPT_RESERVED', 'OPENED']);
  });

  it('settles SENT then admits exactly one concurrent second-template reservation and never a third', async () => {
    const peers = await Promise.all([connect('cap-a'), connect('cap-b'), connect('cap-c')]);
    const ledgers = peers.map((peer) => service(peer));
    const first = await ledgers[0]!.claim(verified, 'PICKUP_READY_TEST', new Date());
    await ledgers[0]!.settle(first, 'SENT', `unit-only-provider-${randomUUID()}`);
    const results = await Promise.allSettled(ledgers.map((ledger) => ledger.claim(verified, 'DELIVERY_DISPATCHED_TEST', new Date())));
    const winners = results.filter((result): result is PromiseFulfilledResult<LocalCanaryReceipt> => result.status === 'fulfilled');
    expect(winners).toHaveLength(1);
    for (const loser of results) if (loser.status === 'rejected') {
      expect(loser.reason).toMatchObject({ message: 'LOCAL_CANARY_UNSETTLED' });
    }
    await ledgers[1]!.settle(winners[0]!.value, 'SENT');
    for (const template of ['PICKUP_READY_TEST', 'DELIVERY_DISPATCHED_TEST'] as const) {
      await expect(ledgers[2]!.claim(verified, template, new Date())).rejects.toThrow('EXHAUSTED');
    }
    expect(await ledgers[2]!.status(verified)).toMatchObject({ reserved: 2, sent: 2, unsettled: 0, remaining: 0, closed: true });
    const persisted = await rows();
    expect(persisted.filter((row) => row.action === 'OPENED')).toHaveLength(1);
    expect(persisted.filter((row) => row.action === 'ATTEMPT_RESERVED')).toHaveLength(2);
    expect(new Set(persisted.filter((row) => row.action === 'ATTEMPT_RESERVED').map((row) => row.idempotencyKey)).size).toBe(2);
  });

  it('keeps quota and grant pinning after a disconnected client is replaced and the approval is reverified', async () => {
    const original = await connect('restart-before');
    const first = await service(original).claim(verified, 'PICKUP_READY_TEST', new Date());
    await service(original).settle(first, 'REJECTED');
    await original.$disconnect();
    clients.delete(original);
    const restarted = service(await connect('restart-after'));
    const reverified = verifyLocalCanaryGrant({ payload: verified.payload, signature: verified.signature }, trust, context, new Date());
    expect(await restarted.status(reverified)).toMatchObject({ reserved: 1, rejected: 1, remaining: 1, closed: false });
    await expect(restarted.claim(reverified, 'PICKUP_READY_TEST', new Date())).rejects.toThrow('TEMPLATE_ALREADY_RESERVED');
    const altered = approval();
    await expect(restarted.claim(altered, 'DELIVERY_DISPATCHED_TEST', new Date())).rejects.toThrow('GRANT_MISMATCH');
    const second = await restarted.claim(reverified, 'DELIVERY_DISPATCHED_TEST', new Date());
    await restarted.settle(second, 'REJECTED');
    expect(await restarted.status(reverified)).toMatchObject({ reserved: 2, rejected: 2, remaining: 0, closed: true });
  });

  it.each(['UNSETTLED', 'UNKNOWN_RESULT'] as const)('retains the %s freeze across a fresh database connection', async (reason) => {
    const original = await connect('freeze-before');
    const receipt = await service(original).claim(verified, 'PICKUP_READY_TEST', new Date());
    if (reason === 'UNKNOWN_RESULT') await service(original).settle(receipt, 'UNKNOWN_RESULT');
    const before = await rows();
    await original.$disconnect();
    clients.delete(original);
    const restarted = service(await connect('freeze-after'));
    for (const template of ['PICKUP_READY_TEST', 'DELIVERY_DISPATCHED_TEST'] as const) {
      await expect(restarted.claim(verified, template, new Date())).rejects.toThrow(reason);
    }
    if (reason === 'UNKNOWN_RESULT') await expect(restarted.settle(receipt, 'SENT')).rejects.toThrow('SETTLEMENT_CONFLICT');
    expect(await restarted.status(verified)).toMatchObject({ reserved: 1, remaining: 0, closed: true, reason });
    expect(await rows()).toEqual(before);
  });

  it.each(['ATTEMPT_RESERVED', 'ATTEMPT_SETTLED'] as const)('rolls back real transactional audit writes on an FK error at %s', async (failedAction) => {
    const peer = await connect('rollback');
    const normal = service(peer);
    let receipt: LocalCanaryReceipt | undefined;
    if (failedAction === 'ATTEMPT_SETTLED') receipt = await normal.claim(verified, 'PICKUP_READY_TEST', new Date());
    const before = await rows();
    const missingUserId = `missing-ledger-actor-${randomUUID()}`;
    expect(await observer.user.count({ where: { id: missingUserId } })).toBe(0);
    const failing = service(peer, new FailingTransactionalAudit(peer, failedAction, missingUserId));
    const attempt = failedAction === 'ATTEMPT_RESERVED'
      ? failing.claim(verified, 'PICKUP_READY_TEST', new Date()) : failing.settle(receipt!, 'SENT');
    await expect(attempt).rejects.toMatchObject({ code: 'P2003' });
    expect(await rows()).toEqual(before);
    if (receipt) {
      await expect(normal.claim(verified, 'DELIVERY_DISPATCHED_TEST', new Date())).rejects.toThrow('UNSETTLED');
      expect(await normal.status(verified)).toMatchObject({ reserved: 1, unsettled: 1, sent: 0 });
    } else {
      expect(await normal.status(verified)).toMatchObject({ reserved: 0, remaining: 2, closed: false });
      await normal.claim(verified, 'PICKUP_READY_TEST', new Date());
      expect((await rows()).filter((row) => row.action === 'ATTEMPT_RESERVED')).toHaveLength(1);
    }
  });
});
