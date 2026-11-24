import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { CommandApprovalService } from '../secure-command/command-approval.service';
import { WhatsappTransactionalApprovalsService } from './whatsapp-transactional-approvals.controller';

const id = '0f120872-d25d-45b4-a90c-8b5faef1de86';
const command = () => ({ id, commandType: 'WHATSAPP_SEND_TRANSACTIONAL', scope: 'whatsapp_transactional:invoice',
  version: 4, status: 'APPROVAL_REQUIRED', expiresAt: new Date(Date.now() + 600_000), payloadHash: 'bound',
  expectedVersion: '2', targetType: 'WhatsappOutboundMessage', targetId: id, source: 'notification_outbox' });

describe('Transactional approvals: review only, not activation or execution', () => {
  const prisma = { sofiaCommand: { findMany: jest.fn(), findUnique: jest.fn(), findUniqueOrThrow: jest.fn() } };
  const commands = { approve: jest.fn(), execute: jest.fn() };
  const service = new WhatsappTransactionalApprovalsService(prisma as never, commands as never);
  beforeEach(() => { jest.resetAllMocks(); prisma.sofiaCommand.findUnique.mockResolvedValue(command()); commands.approve.mockResolvedValue({}); });

  it('lists only bounded live transactional metadata, never recipient/body/QR', async () => {
    prisma.sofiaCommand.findMany.mockResolvedValue([]);
    await service.list();
    const query = prisma.sofiaCommand.findMany.mock.calls[0][0];
    expect(query.take).toBe(50);
    expect(query.where.commandType).toBe('WHATSAPP_SEND_TRANSACTIONAL');
    expect(Object.keys(query.select)).toEqual(['id', 'scope', 'status', 'version', 'expiresAt', 'createdAt']);
  });
  it.each([{ expectedVersion: '4', confirmed: true }, { expectedVersion: 4, confirmed: false },
    { expectedVersion: 4, confirmed: true, send: true }])('rejects malformed/expanded authority', async body => {
    await expect(service.approve(id, body, 'admin')).rejects.toBeInstanceOf(BadRequestException);
    expect(commands.approve).not.toHaveBeenCalled();
  });
  it('rejects stale UI version', async () => {
    await expect(service.approve(id, { expectedVersion: 3, confirmed: true }, 'admin')).rejects.toBeInstanceOf(ConflictException);
    expect(commands.approve).not.toHaveBeenCalled();
  });
  it('cannot approve unrelated commands', async () => {
    prisma.sofiaCommand.findUnique.mockResolvedValue({ ...command(), commandType: 'SOFIA_INTERNAL_VALIDATE' });
    await expect(service.approve(id, { expectedVersion: 4, confirmed: true }, 'admin')).rejects.toBeInstanceOf(NotFoundException);
  });
  it('binds the expected command version, persisted payload and authenticated approver without executing', async () => {
    await service.approve(id, { expectedVersion: 4, confirmed: true }, 'admin-id');
    expect(commands.approve).toHaveBeenCalledWith(expect.objectContaining({ commandId: id, expectedCommandVersion: 4,
      approver: { actorId: 'admin-id', actorType: 'USER', roles: ['admin'] },
      binding: expect.objectContaining({ payloadHash: 'bound', expectedVersion: '2' }) }));
    expect(commands.execute).not.toHaveBeenCalled();
  });
  it('preserves the caller version across the second read inside SecureCommand approval', async () => {
    const repository = { find: jest.fn().mockResolvedValue({ ...command(), version: 5 }), grantApproval: jest.fn() };
    const policy = { assertApproverAllowed: jest.fn() };
    const approval = new CommandApprovalService(repository as never, {} as never, policy as never);
    await expect(approval.grant({ commandId: id, expectedCommandVersion: 4,
      approver: { actorId: 'admin', actorType: 'USER', roles: ['admin'] }, binding: {} as never,
      expiresAt: new Date(Date.now() + 60_000), reasonCode: 'review', policyReference: 'transactional.v1' }))
      .rejects.toMatchObject({ code: 'SOFIA_COMMAND_APPROVAL_INVALID' });
    expect(repository.grantApproval).not.toHaveBeenCalled();
    expect(policy.assertApproverAllowed).not.toHaveBeenCalled();
  });
});
