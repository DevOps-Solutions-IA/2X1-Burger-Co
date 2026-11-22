import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { isPublicSettingKey, canUpdatePublicSettingKey } from '../../settings/public-settings';
import { WhatsappChannelPolicyService } from './whatsapp-channel-policy.service';
import { parseChannelPolicy, WHATSAPP_CHANNEL_POLICY_SETTING_KEY as key } from './whatsapp-channel-policy.types';

const document = (revision = 0, enabled = false, paused = true) => ({ schemaVersion: 1, revision, enabled, paused });
const body = (expectedRevision = 0, enabled = true, paused = false) => ({ expectedRevision, enabled, paused });

// In-memory transaction adapter only. No PrismaClient or database connection.
function harness(initial: unknown = null) {
  let committed = initial;
  let pending: unknown;
  const tx = { setting: {
    findUnique: jest.fn(async (): Promise<{ value: unknown } | null> => committed === null ? null : { value: committed }),
    create: jest.fn(async (args) => { pending = args.data.value; }),
    updateMany: jest.fn(async (args) => { pending = args.data.value; return { count: 1 }; }),
  } };
  const audit = { log: jest.fn(async () => ({})) };
  const prisma = { setting: tx.setting, $transaction: jest.fn(async (callback) => {
    pending = committed;
    const result = await callback(tx);
    committed = pending;
    return result;
  }) };
  const service = new WhatsappChannelPolicyService(prisma as unknown as PrismaService, audit as unknown as AuditService);
  return { service, prisma, tx, audit, committed: () => committed };
}

const corruptValues: unknown[] = [
  null, undefined, true, [], 'private-test-value', {},
  { ...document(), schemaVersion: 2 }, { ...document(), revision: -1 },
  { ...document(), revision: 0.5 }, { ...document(), revision: '0' },
  { ...document(), revision: Number.MAX_SAFE_INTEGER + 1 },
  { ...document(), enabled: 'true' }, { ...document(), paused: 'false' },
  { schemaVersion: 1, revision: 0, enabled: true },
  { ...document(), token: 'private-test-value' },
];

describe('channel policy pure parser', () => {
  it('accepts only the versioned document and returns a separate value', () => {
    const value = document(2, true, false);
    expect(parseChannelPolicy(value)).toEqual(value);
    expect(parseChannelPolicy(value)).not.toBe(value);
  });
  it.each(corruptValues)('returns null without throwing for malformed document %j', value => {
    expect(parseChannelPolicy(value)).toBeNull();
  });
  it('does not throw for unreadable object properties', () => {
    const value = { get schemaVersion() { throw new Error('private-test-value'); } };
    expect(parseChannelPolicy(value)).toBeNull();
  });
  it('is a private key excluded from generic reads and writes', () => {
    expect(key).toBe('whatsapp.channel.v1');
    expect(isPublicSettingKey(key)).toBe(false);
    expect(canUpdatePublicSettingKey(key)).toBe(false);
  });
});

describe('channel policy persistence and runtime gate (no DB)', () => {
  it('defaults missing settings without any writes and denies runtime', async () => {
    const h = harness();
    expect(await h.service.getPolicy()).toEqual(document());
    expect(await h.service.runtimeGate()).toEqual({ allowed: false, reason: 'CHANNEL_DISABLED' });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.tx.setting.findUnique).toHaveBeenCalledWith({ where: { key }, select: { value: true } });
  });
  it.each([
    [false, false, false, 'CHANNEL_DISABLED'], [false, true, false, 'CHANNEL_DISABLED'],
    [true, true, false, 'CHANNEL_PAUSED'], [true, false, true, 'CHANNEL_ENABLED'],
  ])('evaluates enabled=%s paused=%s independently of Sofia', async (enabled, paused, allowed, reason) => {
    const h = harness(document(3, enabled as boolean, paused as boolean));
    expect(await h.service.runtimeGate()).toEqual({ allowed, reason });
    expect(h.tx.setting.findUnique.mock.calls).toEqual([[{ where: { key }, select: { value: true } }]]);
  });
  it.each(corruptValues.filter(value => value !== null))('fails closed for corrupt stored data %j', async value => {
    const h = harness();
    h.tx.setting.findUnique.mockResolvedValue({ value });
    await expect(h.service.getPolicy()).rejects.toMatchObject({ status: 503, message: 'WhatsApp channel policy unavailable.' });
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 503 });
    expect(await h.service.runtimeGate()).toEqual({ allowed: false, reason: 'CHANNEL_DISABLED' });
    expect(h.tx.setting.create).not.toHaveBeenCalled();
    expect(h.tx.setting.updateMany).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('fails closed for a persisted JSON null (not a missing row)', async () => {
    const h = harness();
    h.tx.setting.findUnique.mockResolvedValue({ value: null });
    await expect(h.service.getPolicy()).rejects.toMatchObject({ status: 503 });
    expect(await h.service.runtimeGate()).toEqual({ allowed: false, reason: 'CHANNEL_DISABLED' });
  });
  it('creates a private document and audits actor and before/after in the same transaction', async () => {
    const h = harness();
    expect(await h.service.updatePolicy(body(), 'actor')).toEqual(document(1, true, false));
    expect(h.tx.setting.create).toHaveBeenCalledWith({ data: { key, value: document(1, true, false), isPublic: false } });
    expect(h.audit.log).toHaveBeenCalledWith({
      userId: 'actor', action: 'WHATSAPP_CHANNEL_POLICY_UPDATED', module: 'whatsapp-control-plane',
      entity: 'Setting', entityId: key, result: 'SUCCESS', before: document(), after: document(1, true, false),
    }, h.tx);
    expect(h.committed()).toEqual(document(1, true, false));
  });
  it('uses revision CAS, keeps the setting private and applies pause immediately', async () => {
    const h = harness(document(4, true, false));
    expect(await h.service.updatePolicy(body(4, true, true), 'actor')).toEqual(document(5, true, true));
    expect(h.tx.setting.updateMany).toHaveBeenCalledWith({
      where: { key, value: { path: ['revision'], equals: 4 } },
      data: { value: document(5, true, true), isPublic: false },
    });
    expect(await h.service.runtimeGate()).toEqual({ allowed: false, reason: 'CHANNEL_PAUSED' });
    await h.service.updatePolicy(body(5, false, false), 'actor');
    expect(await h.service.runtimeGate()).toEqual({ allowed: false, reason: 'CHANNEL_DISABLED' });
  });
  it.each([null, document(2), document(Number.MAX_SAFE_INTEGER)])('rejects stale or exhausted revisions without writes %j', async value => {
    const h = harness(value);
    const expected = value?.revision === Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : 1;
    await expect(h.service.updatePolicy(body(expected), 'actor')).rejects.toMatchObject({ status: 409 });
    expect(h.tx.setting.create).not.toHaveBeenCalled();
    expect(h.tx.setting.updateMany).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('rejects a competing CAS writer without audit or commit', async () => {
    const h = harness(document());
    h.tx.setting.updateMany.mockResolvedValue({ count: 0 });
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 409 });
    expect(h.audit.log).not.toHaveBeenCalled();
    expect(h.committed()).toEqual(document());
  });
  it('only one sequential writer with the same revision succeeds', async () => {
    const h = harness(document());
    await h.service.updatePolicy(body(), 'actor');
    await expect(h.service.updatePolicy(body(), 'other-actor')).rejects.toMatchObject({ status: 409 });
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.committed()).toEqual(document(1, true, false));
  });
  it('allows only one interleaved writer after both read the same revision', async () => {
    const h = harness(document());
    let release!: () => void;
    const bothReading = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    h.tx.setting.findUnique.mockImplementation(async () => {
      if (++reads === 2) release();
      await bothReading;
      return { value: document() };
    });
    // Simulate the database CAS result, not serialized JavaScript execution.
    h.tx.setting.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const results = await Promise.allSettled([
      h.service.updatePolicy(body(), 'actor-one'), h.service.updatePolicy(body(), 'actor-two'),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(h.audit.log).toHaveBeenCalledTimes(1);
  });
  it('maps first-create uniqueness races to sanitized conflict', async () => {
    const h = harness();
    h.tx.setting.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private-test-value', { code: 'P2002', clientVersion: 'test' }));
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 409, message: 'WhatsApp channel policy revision conflict.' });
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it.each([null, document()])('rolls back the policy if audit fails %j', async value => {
    const h = harness(value);
    h.audit.log.mockRejectedValue(new Error('private-test-value'));
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 503, message: 'WhatsApp channel policy unavailable.' });
    expect(h.committed()).toEqual(value);
  });
  it('does not mistake audit P2002 for a revision race', async () => {
    const h = harness();
    h.audit.log.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private-test-value', { code: 'P2002', clientVersion: 'test' }));
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 503 });
    expect(h.committed()).toBeNull();
  });
  it('does not expose an exception message supplied by audit', async () => {
    const h = harness();
    h.audit.log.mockRejectedValue(new ConflictException('private-test-value'));
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 503, message: 'WhatsApp channel policy unavailable.' });
    expect(h.committed()).toBeNull();
  });
  it.each([null, document()])('sanitizes write errors without audit or commit %j', async value => {
    const h = harness(value);
    h.tx.setting.create.mockRejectedValue(new Error('private-test-value'));
    h.tx.setting.updateMany.mockRejectedValue(new Error('private-test-value'));
    await expect(h.service.updatePolicy(body(), 'actor')).rejects.toMatchObject({ status: 503, message: 'WhatsApp channel policy unavailable.' });
    expect(h.committed()).toEqual(value);
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('sanitizes persistence errors and denies runtime instead of leaking details', async () => {
    const h = harness();
    h.tx.setting.findUnique.mockRejectedValue(new Error('private-test-value'));
    for (const operation of [h.service.getPolicy(), h.service.updatePolicy(body(), 'actor')]) {
      await expect(operation).rejects.toMatchObject({ status: 503, message: 'WhatsApp channel policy unavailable.' });
    }
    expect(await h.service.runtimeGate()).toEqual({ allowed: false, reason: 'CHANNEL_DISABLED' });
  });
  it.each(['enabled', 'paused'])('requires a boolean %s without coercion', async field => {
    for (const invalid of [undefined, null, 'true', 'false', 0, 1, {}, []]) {
      const h = harness();
      await expect(h.service.updatePolicy({ ...body(), [field]: invalid }, 'actor')).rejects.toMatchObject({ status: 400 });
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    }
  });
  it.each([-1, 0.5, '0', null, undefined, Number.MAX_SAFE_INTEGER + 1])('rejects invalid expectedRevision %j', async expectedRevision => {
    const h = harness();
    await expect(h.service.updatePolicy({ ...body(), expectedRevision }, 'actor')).rejects.toMatchObject({ status: 400 });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each(['unknown', 'schemaVersion', 'revision', 'requested', 'sofia', 'token', 'actorId'])('rejects unknown input %s without reflecting it', async field => {
    const h = harness();
    await expect(h.service.updatePolicy({ ...body(), [field]: 'private-test-value' }, 'actor')).rejects.toMatchObject({ status: 400, message: 'Invalid WhatsApp channel policy.' });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each([null, [], 'invalid', {}, { enabled: true }])('rejects malformed patch %j', async value => {
    const h = harness();
    await expect(h.service.updatePolicy(value, 'actor')).rejects.toMatchObject({ status: 400 });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
  it.each(['', ' ', undefined])('refuses unauditable actors %j', async actor => {
    const h = harness();
    await expect(h.service.updatePolicy(body(), actor as string)).rejects.toMatchObject({ status: 401 });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});
