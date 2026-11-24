import { PrismaNotificationIntentRepository } from './prisma-notification-intent.repository';
import { NotificationOutboxService } from '../notification-outbox.service';

const start = new Date('2026-11-20T12:00:00Z');
const expiry = new Date(start.getTime() + 300_000);

function harness(status = 'APPROVAL_REQUIRED', commandType = 'WHATSAPP_SEND_TRANSACTIONAL') {
  const row = {
    id: 'intent-1', status: 'COMMAND_PENDING', version: 2, attempts: 1,
    secureCommandId: 'command-1', outboundMessageId: 'outbound-1', expiresAt: null,
    secureCommand: { id: 'command-1', commandType, status, expiresAt: expiry,
      failureClass: null, version: 4, claimedAt: null },
    outboundMessage: { id: 'outbound-1', secureCommandId: 'command-1', status: 'APPROVAL_PENDING',
      unknownResult: false, providerMessageId: null, sentAt: null },
  };
  const notificationIntent = {
    findUnique: jest.fn(async () => ({ ...row })), findMany: jest.fn(async (_query: unknown) => []),
    updateMany: jest.fn(async ({ where, data }) => {
      if (where.version !== row.version || (where.secureCommandId && where.secureCommandId !== row.secureCommandId)) {
        return { count: 0 };
      }
      Object.assign(row, data, { version: row.version + 1,
        attempts: row.attempts + (data.attempts?.increment ?? 0) });
      return { count: 1 };
    }),
  };
  const tx = { notificationIntent, sofiaCommand: { updateMany: jest.fn(async () => ({ count: 1 })) } };
  const prisma = { ...tx, $transaction: jest.fn(async (run) => run(tx)) };
  const repository = new PrismaNotificationIntentRepository(prisma as never);
  const audit = { log: jest.fn(async () => undefined) };
  const service = new NotificationOutboxService(repository, audit as never);
  const defer = (now = start, errorCode?: string) => service.reconcile({
    notificationIntentId: row.id, expectedVersion: row.version, currentStatus: 'COMMAND_PENDING',
    secureCommandId: row.secureCommandId, outboundMessageId: row.outboundMessageId,
    observation: 'COMMAND_PENDING', now, errorCode,
  });
  return { row, tx, prisma, repository, notificationIntent, audit, service, defer };
}

describe('transactional notification approval lifetime (mock persistence, no DB)', () => {
  it.each(['APPROVAL_REQUIRED', 'APPROVED'])('keeps %s alive through 59 polls and settles at exactly five minutes', async status => {
    const h = harness(status);
    for (let seconds = 5; seconds < 300; seconds += 5) {
      await h.defer(new Date(start.getTime() + seconds * 1000));
      expect(h.row.status).toBe('COMMAND_PENDING');
      expect(h.row.attempts).toBe(1);
    }
    expect(h.row).toMatchObject({ nextRetryAt: expiry, version: 61 });
    await h.defer(expiry);
    expect(h.row).toMatchObject({ status: 'FAILED', lastErrorCode: 'NOTIFICATION_NOT_SENT_EXPIRED',
      completedAt: expiry, nextRetryAt: null, attempts: 1 });
    expect(h.tx.sofiaCommand.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'command-1', version: 4, status }),
      data: expect.objectContaining({ status: 'EXPIRED', version: { increment: 1 } }),
    }));
    expect(h.audit.log).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'NOTIFICATION_RECONCILIATION_FAILED', reasonCode: 'NOTIFICATION_NOT_SENT_EXPIRED',
    }));
  });

  it.each(['CLAIMED', 'EXECUTING'])('keeps the bounded budget for %s', async status => {
    const h = harness(status);
    await h.defer();
    expect(h.row.attempts).toBe(2);
  });

  it('keeps the bounded budget for a competing RUNNING observation even if the command now appears approved', async () => {
    const h = harness('APPROVED');
    await h.defer(start, 'SOFIA_COMMAND_ALREADY_RUNNING');
    expect(h.row.attempts).toBe(2);
  });

  it('does not change legacy deferral behavior', async () => {
    const h = harness('APPROVAL_REQUIRED', 'SOFIA_SEND_WHATSAPP');
    await h.defer();
    expect(h.row.attempts).toBe(2);
  });

  it('rejects another command binding without mutation', async () => {
    const h = harness();
    await expect(h.repository.deferReconciliation({ notificationIntentId: 'intent-1', expectedVersion: 2,
      expectedStatus: 'COMMAND_PENDING', secureCommandId: 'other-command', outboundMessageId: 'outbound-1',
      now: start, nextRetryAt: new Date(start.getTime() + 5000),
    })).rejects.toThrow('STALE_NOTIFICATION_INTENT_VERSION');
    expect(h.notificationIntent.updateMany).not.toHaveBeenCalled();
  });

  it('allows only one concurrent version winner', async () => {
    const h = harness();
    const results = await Promise.allSettled([h.defer(), h.defer()]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(h.row.attempts).toBe(1);
    expect(h.row.version).toBe(3);
  });

  it('settles intent expiry before I/O without waiting for command expiry', async () => {
    const h = harness('APPROVED');
    Object.assign(h.row, { expiresAt: start });
    await h.defer();
    expect(h.row.status).toBe('FAILED');
    expect(h.row).toMatchObject({ lastErrorCode: 'NOTIFICATION_NOT_SENT_EXPIRED', nextRetryAt: null });
  });

  it.each(['EXECUTING', 'CLAIMED'])('does not turn expired %s into a known non-send', async status => {
    const h = harness(status);
    await h.defer(expiry);
    expect(h.row.status).toBe('UNKNOWN_RESULT');
    expect(h.tx.sofiaCommand.updateMany).not.toHaveBeenCalled();
  });

  it('preserves unknown provider evidence even if the command still requires approval', async () => {
    const h = harness();
    h.row.outboundMessage.unknownResult = true;
    await h.defer(expiry);
    expect(h.row.status).toBe('UNKNOWN_RESULT');
    expect(h.tx.sofiaCommand.updateMany).not.toHaveBeenCalled();
  });

  it.each(['EXPIRED', 'REJECTED'])('recognizes a previously %s pre-I/O command as not sent', async status => {
    const h = harness(status);
    await h.defer(expiry);
    expect(h.row).toMatchObject({ status: 'FAILED', lastErrorCode: 'NOTIFICATION_NOT_SENT_EXPIRED' });
  });

  it('keeps unknown evidence inside the bounded budget even before expiry', async () => {
    const h = harness();
    h.row.outboundMessage.unknownResult = true;
    await h.defer();
    expect(h.row.attempts).toBe(2);
  });

  it('fails closed when the command fence loses to a concurrent claim', async () => {
    const h = harness('APPROVED');
    h.tx.sofiaCommand.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(h.defer(expiry)).rejects.toThrow('STALE_NOTIFICATION_INTENT_VERSION');
    expect(h.notificationIntent.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a mismatched outbound binding', async () => {
    const h = harness();
    await expect(h.repository.deferReconciliation({ notificationIntentId: 'intent-1', expectedVersion: 2,
      expectedStatus: 'COMMAND_PENDING', secureCommandId: 'command-1', outboundMessageId: 'other-outbound',
      now: start, nextRetryAt: new Date(start.getTime() + 5000),
    })).rejects.toThrow('STALE_NOTIFICATION_INTENT_VERSION');
    expect(h.notificationIntent.updateMany).not.toHaveBeenCalled();
  });

  it('settles command expiry through the maintenance pipeline below maxAttempts', async () => {
    const h = harness();
    h.notificationIntent.findMany.mockResolvedValueOnce([{ id: h.row.id, status: h.row.status,
      version: h.row.version, attempts: h.row.attempts, expiresAt: null, leaseExpiresAt: null }] as never);
    await h.service.sweepMaintenance(expiry);
    expect(h.row).toMatchObject({ status: 'FAILED', attempts: 1, lastErrorCode: 'NOTIFICATION_NOT_SENT_EXPIRED' });
    expect(h.audit.log).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'NOTIFICATION_MAINTENANCE_SETTLED', result: 'FAILED', reasonCode: 'NOTIFICATION_NOT_SENT_EXPIRED',
    }));
  });

  it('never classifies expiry after dispatch as a known non-send', async () => {
    const h = harness('EXECUTING');
    Object.assign(h.row, { status: 'DISPATCHED', expiresAt: expiry, attempts: 3 });
    h.notificationIntent.findMany.mockResolvedValueOnce([{ id: h.row.id, status: h.row.status,
      version: h.row.version, attempts: 3, expiresAt: expiry, leaseExpiresAt: null }] as never);
    await h.service.sweepMaintenance(expiry);
    expect(h.row.status).toBe('UNKNOWN_RESULT');
    expect(h.tx.sofiaCommand.updateMany).not.toHaveBeenCalled();
  });

  it('makes command expiry sweepable below maxAttempts and excludes live approval from exhaustion', async () => {
    const h = harness();
    await h.repository.findMaintenanceCandidates(start, 25, 3);
    const query = h.notificationIntent.findMany.mock.calls[0]?.[0] as { where: { OR: unknown[] } };
    expect(query.where.OR).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'COMMAND_PENDING', secureCommand: { is: expect.objectContaining({
        commandType: 'WHATSAPP_SEND_TRANSACTIONAL', expiresAt: { lte: start },
      }) } }),
    ]));
    expect(query.where.OR).toEqual(expect.arrayContaining([
      expect.objectContaining({ attempts: { gte: 3 }, NOT: expect.objectContaining({
        status: 'COMMAND_PENDING', secureCommand: { is: expect.objectContaining({
          commandType: 'WHATSAPP_SEND_TRANSACTIONAL', status: { in: ['APPROVAL_REQUIRED', 'APPROVED'] },
          expiresAt: { gt: start }, claimedAt: null,
        }) },
      }) }),
      expect.objectContaining({ status: 'COMMAND_PENDING', expiresAt: { lte: start },
        secureCommand: { is: { commandType: 'WHATSAPP_SEND_TRANSACTIONAL' } } }),
    ]));
  });

  it('rechecks a maintenance candidate that has become live approval', async () => {
    const h = harness('APPROVED');
    await expect(h.repository.settleMaintenance({ notificationIntentId: 'intent-1', expectedVersion: 2,
      expectedStatus: 'COMMAND_PENDING', targetStatus: 'UNKNOWN_RESULT',
      errorCode: 'NOTIFICATION_RECONCILIATION_ATTEMPTS_EXHAUSTED', now: start,
    })).rejects.toThrow('STALE_NOTIFICATION_INTENT_VERSION');
    expect(h.notificationIntent.updateMany).not.toHaveBeenCalled();
  });
});
