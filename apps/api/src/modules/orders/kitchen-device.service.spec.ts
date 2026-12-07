import { CashSessionStatus } from '@prisma/client';
import { createHash } from 'node:crypto';
import { KITCHEN_DEVICE_KEY, KITCHEN_DEVICE_MAX_AGE, KitchenDeviceService } from './kitchen-device.service';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const emptyQueue = { items: [], page: 1, limit: 10000, total: 0, snapshotComplete: true };
const openSession = (id: string) => [{ id }];

function fixture() {
  let value: unknown;
  const setting = {
    findUnique: jest.fn(async ({ where: { key } }) => key === KITCHEN_DEVICE_KEY ? { value } : null),
    upsert: jest.fn(async ({ update }) => { value = update.value; }),
  };
  const lock = jest.fn();
  const tx = { setting, $queryRaw: lock };
  // The DB transaction serializes acquisition of the advisory lock. This
  // double verifies that the application requests that lock on each write.
  let tail: Promise<unknown> = Promise.resolve();
  const prisma = {
    setting,
    $transaction: jest.fn((work: (transaction: typeof tx) => Promise<unknown>) => {
      const result = tail.then(() => work(tx));
      tail = result.catch(() => undefined);
      return result;
    }),
    cashSession: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const orders = { listKitchenQueue: jest.fn().mockResolvedValue(emptyQueue), countPreviousKitchenPending: jest.fn().mockResolvedValue(0) };
  const audit = { log: jest.fn() };
  const service = new KitchenDeviceService(prisma as never, orders as never, audit as never);
  return { service, prisma, setting, orders, lock, audit, value: () => value };
}

describe('KitchenDeviceService (database-free)', () => {
  afterEach(() => jest.useRealTimers());

  it('stores digests, consumes the issued code once and revokes both credentials without logging either', async () => {
    const { service, setting, lock, audit, value } = fixture();
    const { code } = await service.issue('admin-test');
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(setting.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({
      key: KITCHEN_DEVICE_KEY, isPublic: false, value: expect.objectContaining({ pairingHash: hash(code) }),
    }) }));
    const outcomes = await Promise.allSettled([service.pair(code), service.pair(code)]);
    expect(outcomes[0]?.status).toBe('fulfilled');
    expect(outcomes[1]).toMatchObject({ status: 'rejected', reason: { status: 401 } });
    if (outcomes[0]?.status !== 'fulfilled') throw new Error('Expected one successful exchange');
    const token = outcomes[0].value;
    expect(token).not.toBe(code);
    expect(value()).toMatchObject({ pairingHash: null, pairingUntil: 0, deviceHash: hash(token) });
    expect(await service.status()).toMatchObject({ paired: true, pairingPending: false });
    const replacement = await service.issue('admin-test');
    expect(await service.snapshot(token)).toMatchObject({ cashState: 'CLOSED' });
    await service.revoke('admin-test');
    await expect(service.pair(replacement.code)).rejects.toMatchObject({ status: 401 });
    await expect(service.snapshot(token)).rejects.toMatchObject({ status: 403 });
    for (const secret of [code, token, replacement.code, hash(code), hash(token), hash(replacement.code)]) {
      expect(JSON.stringify(audit.log.mock.calls.map(([event]) => event))).not.toContain(secret);
      expect(JSON.stringify(value())).not.toContain(secret);
    }
    expect(lock).toHaveBeenCalledTimes(6);
    expect(String(lock.mock.calls[0]?.[0])).toContain('pg_advisory_xact_lock');
  });

  it('replaces a prior code, rejects expired codes and expires the paired device', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-06T12:00:00Z'));
    const { service } = fixture();
    const old = await service.issue('admin-test');
    const current = await service.issue('admin-test');
    await expect(service.pair(old.code)).rejects.toMatchObject({ status: 401 });
    jest.setSystemTime(new Date(current.expiresAt));
    await expect(service.pair(current.code)).rejects.toMatchObject({ status: 401 });
    const fresh = await service.issue('admin-test');
    const oldDevice = await service.pair(fresh.code);
    const nextPairing = await service.issue('admin-test');
    const token = await service.pair(nextPairing.code);
    await expect(service.snapshot(oldDevice)).rejects.toMatchObject({ status: 403 });
    jest.setSystemTime(Date.now() + KITCHEN_DEVICE_MAX_AGE);
    expect(await service.status()).toEqual({ paired: false, pairingPending: false, deviceExpiresAt: null });
    await expect(service.snapshot(token)).rejects.toMatchObject({ status: 403 });
  });

  it('denies anonymous and invalid credentials before looking up cash or orders', async () => {
    const { service, prisma, orders } = fixture();
    for (const [credential, status] of [[undefined, 401], ['invalid', 403], ['a'.repeat(43), 403]] as const) {
      await expect(service.snapshot(credential)).rejects.toMatchObject({ status });
    }
    expect(prisma.cashSession.findMany).not.toHaveBeenCalled();
    expect(orders.listKitchenQueue).not.toHaveBeenCalled();
    expect(orders.countPreviousKitchenPending).not.toHaveBeenCalled();
  });

  it('uses the only open cash session, waits after close with a count, then switches to the next session', async () => {
    const { service, prisma, orders } = fixture();
    const token = await service.pair((await service.issue('admin-test')).code);
    prisma.cashSession.findMany.mockResolvedValue(openSession('cash-A'));
    const query = { view: 'tv', station: 'preparation', snapshot: 'complete', page: 1, limit: 100 };
    expect(await service.snapshot(token)).toMatchObject({ sessionKey: 'cash-A', cashState: 'OPEN' });
    expect(orders.listKitchenQueue).toHaveBeenLastCalledWith(query, 'cash-A');
    expect(prisma.cashSession.findMany).toHaveBeenCalledWith({
      where: { status: CashSessionStatus.OPEN }, select: { id: true }, take: 2,
    });

    prisma.cashSession.findMany.mockResolvedValue([]);
    orders.countPreviousKitchenPending.mockResolvedValue(3);
    expect(await service.snapshot(token)).toEqual({ sessionKey: null, cashState: 'CLOSED', previousPending: 3,
      queue: emptyQueue, timing: { attention: 20, delayed: 25, source: 'default' } });
    expect(orders.listKitchenQueue).toHaveBeenCalledTimes(1);
    expect(orders.countPreviousKitchenPending).toHaveBeenLastCalledWith(null);

    prisma.cashSession.findMany.mockResolvedValue(openSession('cash-B'));
    expect(await service.snapshot(token)).toMatchObject({ sessionKey: 'cash-B', cashState: 'OPEN', previousPending: 3 });
    expect(orders.listKitchenQueue).toHaveBeenLastCalledWith(query, 'cash-B');
    expect(orders.countPreviousKitchenPending).toHaveBeenLastCalledWith('cash-B');
  });

  it('refuses ambiguous cash, a switch during the read and revocation during the read', async () => {
    const { service, prisma, orders } = fixture();
    const token = await service.pair((await service.issue('admin-test')).code);
    prisma.cashSession.findMany.mockResolvedValue([{ id: 'cash-A' }, { id: 'cash-B' }]);
    await expect(service.snapshot(token)).rejects.toMatchObject({ response: { code: 'KITCHEN_CASH_SESSION_AMBIGUOUS' } });
    expect(orders.listKitchenQueue).not.toHaveBeenCalled();

    prisma.cashSession.findMany.mockResolvedValueOnce(openSession('cash-A')).mockResolvedValue(openSession('cash-B'));
    await expect(service.snapshot(token)).rejects.toMatchObject({ response: { code: 'KITCHEN_CASH_SESSION_CHANGED' } });

    orders.listKitchenQueue.mockImplementationOnce(async () => {
      await service.revoke('admin-test');
      return emptyQueue;
    });
    await expect(service.snapshot(token)).rejects.toMatchObject({ status: 403 });
  });
});
