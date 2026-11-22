import { createHash } from 'node:crypto';
import { CommandRedactionService } from '../secure-command/command-redaction.service';
import { transactionalPayloadHash } from '../whatsapp-channel/transactional-send/transactional-send.types';
import { SecureCommandNotificationAdapter, type ReceiveNotificationCommandInput } from './notification-dispatch.ports';

const expiry = new Date('2026-11-20T12:05:00Z');
function request(): ReceiveNotificationCommandInput {
  return {
    notificationIntentId: 'intent-1', expiresAt: expiry,
    binding: { outboundMessageId: 'outbound-1', conversationId: 'conversation-1', recipientIdentityHash: 'a'.repeat(64),
      purpose: 'SERVICE', bodyHash: 'b'.repeat(64), accountId: 'account-1', expectedConversationVersion: 7,
      transactionalUsage: 'invoice', notificationFactHash: 'c'.repeat(64) },
  };
}
const expectedPayload = {
  accountId: 'account-1', bodyHash: 'b'.repeat(64), conversationId: 'conversation-1',
  notificationFactHash: 'c'.repeat(64), notificationIntentId: 'intent-1', outboundMessageId: 'outbound-1',
  purpose: 'SERVICE', recipientIdentityHash: 'a'.repeat(64), usage: 'invoice',
};

function setup() {
  const commands = { receive: jest.fn().mockResolvedValue({ command: { id: 'command-1' }, replayed: false }),
    execute: jest.fn(() => { throw new Error('execution-forbidden'); }) };
  return { commands, adapter: new SecureCommandNotificationAdapter(commands as never), hash: new CommandRedactionService() };
}

describe('SecureCommand notification adapter nine-key payload (no I/O)', () => {
  it('emits exactly the canonical transactional payload accepted by both hash authorities', async () => {
    const h = setup();
    await expect(h.adapter.receive(request())).resolves.toEqual({ commandId: 'command-1', replayed: false });
    expect(h.commands.receive).toHaveBeenCalledTimes(1);
    const command = h.commands.receive.mock.calls[0]![0];
    expect(command).toEqual({
      commandType: 'WHATSAPP_SEND_TRANSACTIONAL', idempotencyKey: 'notification:intent-1',
      target: { type: 'WhatsappOutboundMessage', id: 'outbound-1', expectedVersion: '7' },
      payload: expectedPayload, expiresAt: expiry,
      actor: { actorId: 'notification-outbox', actorType: 'SYSTEM', roles: ['system'] },
      source: 'notification_outbox', scope: 'whatsapp_transactional:invoice',
    });
    expect(Object.keys(command.payload)).toHaveLength(9);
    const expectedHash = createHash('sha256').update(JSON.stringify(expectedPayload)).digest('hex');
    expect(h.hash.payloadHash(command.payload)).toBe(expectedHash);
    expect(transactionalPayloadHash(command.payload)).toBe(expectedHash);
    expect(h.commands.execute).not.toHaveBeenCalled();
  });

  it.each(Object.keys(expectedPayload) as (keyof typeof expectedPayload)[])(
    'binds %s through the adapter into both command and transport hashes', async key => {
      const h = setup();
      const input = request();
      const changed = key === 'notificationIntentId'
        ? { ...input, notificationIntentId: 'intent-2' }
        : { ...input, binding: { ...input.binding,
          [key === 'usage' ? 'transactionalUsage' : key]: key === 'usage' ? 'paymentReceipt' : 'd'.repeat(64) } };
      await h.adapter.receive(input);
      await h.adapter.receive(changed);
      const original = h.commands.receive.mock.calls[0]![0].payload;
      const payload = h.commands.receive.mock.calls[1]![0].payload;
      expect(payload[key]).toBe(key === 'notificationIntentId' ? 'intent-2' : key === 'usage' ? 'paymentReceipt' : 'd'.repeat(64));
      expect(h.hash.payloadHash(payload)).not.toBe(h.hash.payloadHash(original));
      expect(transactionalPayloadHash(payload)).toBe(h.hash.payloadHash(payload));
      expect(h.commands.execute).not.toHaveBeenCalled();
    },
  );

  it('keeps the conversation version in the target rather than adding a tenth payload key', async () => {
    const h = setup();
    const input = request();
    await h.adapter.receive({ ...input, binding: { ...input.binding, expectedConversationVersion: 8 } });
    const command = h.commands.receive.mock.calls[0]![0];
    expect(command.target.expectedVersion).toBe('8');
    expect(command.payload).toEqual(expectedPayload);
    expect(command.payload).not.toHaveProperty('expectedConversationVersion');
  });

  it('preserves the legacy six-key command payload when no transactional usage is present', async () => {
    const h = setup();
    const input = request();
    const { transactionalUsage: _usage, notificationFactHash: _factHash, ...binding } = input.binding;
    await h.adapter.receive({ ...input, binding });
    const command = h.commands.receive.mock.calls[0]![0];
    expect(command.commandType).toBe('SOFIA_SEND_WHATSAPP');
    expect(command.scope).toBe('whatsapp_notification');
    expect(command.payload).toEqual({ outboundMessageId: 'outbound-1', conversationId: 'conversation-1',
      recipientIdentityHash: 'a'.repeat(64), purpose: 'SERVICE', bodyHash: 'b'.repeat(64), accountId: 'account-1' });
    expect(h.commands.execute).not.toHaveBeenCalled();
  });

  it('propagates command rejection without executing or fabricating a command id', async () => {
    const h = setup();
    const error = new Error('command-receive-rejected');
    h.commands.receive.mockRejectedValue(error);
    await expect(h.adapter.receive(request())).rejects.toBe(error);
    expect(h.commands.execute).not.toHaveBeenCalled();
  });
});
