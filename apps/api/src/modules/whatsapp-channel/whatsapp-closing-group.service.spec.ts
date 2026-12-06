import { createHash } from 'node:crypto';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { SofiaWhatsappQrGatewayService } from '../sofia/whatsapp/qr-gateway/sofia-whatsapp-qr-gateway.service';
import { WhatsappClosingGroupService } from './whatsapp-closing-group.service';

const jid = '120363000111222@g.us';
const id = createHash('sha256').update(jid).digest('hex');
const accountHash = createHash('sha256').update('573001111111').digest('hex');
const live = { accountHash, groups: [{ jid, label: 'Cierre nocturno' }] };
const selection = {
  schemaVersion: 1, revision: 1, groupJid: jid, groupHash: id,
  groupLabel: 'Cierre nocturno', accountHash, selectedAt: new Date().toISOString(),
};

describe('Selector seguro del grupo para cierre de caja', () => {
  const find = jest.fn();
  const create = jest.fn();
  const updateMany = jest.fn();
  const transaction = jest.fn();
  const audit = jest.fn();
  const connectedGroups = jest.fn();
  const tx = { setting: { findUnique: find, create, updateMany } };
  const service = new WhatsappClosingGroupService(
    { setting: { findUnique: find }, $transaction: transaction } as unknown as PrismaService,
    { log: audit } as unknown as AuditService,
    { listConnectedGroupsReadOnly: connectedGroups } as unknown as SofiaWhatsappQrGatewayService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    find.mockResolvedValue(null);
    create.mockResolvedValue({});
    updateMany.mockResolvedValue({ count: 1 });
    transaction.mockImplementation((fn: (value: unknown) => unknown) => fn(tx));
    audit.mockResolvedValue({});
    connectedGroups.mockResolvedValue(live);
  });

  it('nunca filtra JID, teléfono, participantes ni permisos de envío en el GET', async () => {
    const result = await service.list();
    expect(result).toEqual({
      schemaVersion: 1, revision: 0, connected: true,
      groups: [{ id, label: 'Cierre nocturno' }],
      selectedGroupId: null, selectedGroupLabel: null,
      needsReverification: false, sendingAuthorized: false,
    });
    expect(JSON.stringify(result)).not.toContain(jid);
    expect(JSON.stringify(result)).not.toContain('573001111111');
    expect(create).not.toHaveBeenCalled();
  });

  it('redacta teléfonos de grupos activos y de selecciones históricas incluso sin conexión', async () => {
    find.mockResolvedValue({ value: { ...selection, groupLabel: 'Cierre +1 (202) 555-0123' } });
    connectedGroups.mockResolvedValue({ accountHash, groups: [{ jid, label: 'Cierre 300 123 4567' }] });
    const result = await service.list();
    expect(result.groups[0]?.label).toBe('Cierre [telefono-redactado]');
    expect(result.selectedGroupLabel).toBe('Cierre [telefono-redactado]');
    connectedGroups.mockResolvedValue(null);
    expect((await service.list()).selectedGroupLabel).toBe('Cierre [telefono-redactado]');
  });

  it('persiste solo etiquetas redactadas y conserva el identificador opaco', async () => {
    connectedGroups.mockResolvedValue({ accountHash, groups: [{ jid, label: 'Cierre 300 123 4567' }] });
    create.mockImplementation(async (input: { data: { value: unknown } }) => {
      find.mockResolvedValue({ value: input.data.value });
      return {};
    });
    await service.select({ groupId: id, expectedRevision: 0 }, 'admin');
    expect(create.mock.calls[0][0].data.value.groupLabel).toBe('Cierre [telefono-redactado]');
    expect(create.mock.calls[0][0].data.value.groupHash).toBe(id);
  });

  it('rechaza selección arbitraria, campos adicionales y estados sin socket', async () => {
    await expect(service.select({ groupId: '123', expectedRevision: 0 }, 'admin')).rejects.toThrow();
    await expect(service.select({ groupId: id, expectedRevision: 0, allowSend: true }, 'admin')).rejects.toThrow();
    await expect(service.select({ groupId: 'f'.repeat(64), expectedRevision: 0 }, 'admin')).rejects.toThrow();
    connectedGroups.mockResolvedValue(null);
    await expect(service.select({ groupId: id, expectedRevision: 0 }, 'admin')).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('guarda solo un grupo realmente listado, con CAS y auditoría sin JID', async () => {
    create.mockImplementation(async (input: { data: { value: unknown } }) => {
      find.mockResolvedValue({ value: input.data.value });
      return {};
    });
    const result = await service.select({ groupId: id, expectedRevision: 0 }, 'admin');
    expect(result.selectedGroupId).toBe(id);
    expect(result.sendingAuthorized).toBe(false);
    const call = create.mock.calls[0][0];
    expect(call.data.key).toBe('WHATSAPP_CLOSING_GROUP_SELECTION_V1');
    expect(call.data.isPublic).toBe(false);
    expect(call.data.value.groupJid).toBe(jid);
    expect(call.data.value.groupHash).toBe(id);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'WHATSAPP_CLOSING_GROUP_SELECTED',
      after: expect.objectContaining({ groupHash: id, sendingAuthorized: false }),
    }), tx);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(jid);
  });

  it('rechaza revisión antigua y no escribe ni audita', async () => {
    find.mockResolvedValue({ value: selection });
    await expect(service.select({ groupId: id, expectedRevision: 0 }, 'admin')).rejects.toThrow();
    expect(updateMany).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('resuelve evidencia interna solo de una selección vigente y una membresía real, sin autorizar envío', async () => {
    find.mockResolvedValue({ value: selection });
    const evidence = await service.resolveVerifiedSelection(1, id);
    expect(evidence).toEqual({ revision: 1, groupHash: id, accountHash, groupJid: jid });
    expect(Object.isFrozen(evidence)).toBe(true);
    expect((await service.list()).sendingAuthorized).toBe(false);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('rechaza cambios durante consulta, revisión antigua, otra cuenta y pérdida de membresía', async () => {
    find.mockResolvedValue({ value: selection });
    expect(await service.resolveVerifiedSelection(2, id)).toBeNull();
    expect(await service.resolveVerifiedSelection(1, 'f'.repeat(64))).toBeNull();
    connectedGroups.mockResolvedValueOnce({ accountHash, groups: [] });
    expect(await service.resolveVerifiedSelection(1, id)).toBeNull();
    connectedGroups.mockResolvedValueOnce({ ...live, accountHash: 'a'.repeat(64) });
    expect(await service.resolveVerifiedSelection(1, id)).toBeNull();
    find.mockResolvedValueOnce({ value: selection }).mockResolvedValueOnce({ value: { ...selection, revision: 2 } });
    expect(await service.resolveVerifiedSelection(1, id)).toBeNull();
    expect(audit).not.toHaveBeenCalled();
  });

  it('locks the exact selection for a future transport fence and rechecks live membership', async () => {
    const lock = jest.fn().mockResolvedValue([{ key: 'WHATSAPP_CLOSING_GROUP_SELECTION_V1' }]);
    const client = { ...tx, $queryRaw: lock } as unknown as import('@prisma/client').Prisma.TransactionClient;
    find.mockResolvedValue({ value: selection });
    const expected = { revision: 1, groupHash: id, accountHash };
    expect(await service.assertSelectionForTransport(expected, client)).toEqual({ groupJid: jid, groupHash: id });
    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock.mock.calls[0][0].join('')).toContain('FOR SHARE NOWAIT');
    connectedGroups.mockResolvedValueOnce({ accountHash, groups: [] });
    await expect(service.assertSelectionForTransport(expected, client)).rejects.toThrow('GROUP_TRANSPORT_MEMBERSHIP_REQUIRED');
    await expect(service.assertSelectionForTransport({ ...expected, revision: 2 }, client)).rejects.toThrow('GROUP_TRANSPORT_SELECTION_STALE');
    lock.mockResolvedValueOnce([]);
    await expect(service.assertSelectionForTransport(expected, client)).rejects.toThrow('GROUP_TRANSPORT_SELECTION_REQUIRED');
    expect(audit).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('no afirma selección actual si el dispositivo cambió o dejó el grupo', async () => {
    find.mockResolvedValue({ value: selection });
    connectedGroups.mockResolvedValue({ accountHash: 'a'.repeat(64), groups: [{ jid, label: 'Cierre nocturno' }] });
    const result = await service.list();
    expect(result.selectedGroupId).toBeNull();
    expect(result.needsReverification).toBe(true);
    expect(result.sendingAuthorized).toBe(false);
  });
});
