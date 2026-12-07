import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { AuditContextService } from '../audit/audit-context.service';
import { SettingsService } from './settings.service';
import { resolveReceiptBusinessProfile } from '../orders/receipt-business-profile';
import { KITCHEN_DEVICE_KEY } from '../orders/kitchen-device.service';
import { PUBLIC_SETTING_KEYS } from './public-settings';

describe('SettingsService reserved internal settings', () => {
  const findMany = jest.fn();
  const findUnique = jest.fn();
  const upsert = jest.fn();
  const transaction = jest.fn();
  const auditLog = jest.fn();
  const tx = { setting: { upsert } };
  const prisma = {
    setting: { findMany, findUnique, upsert },
    $transaction: transaction,
  } as unknown as PrismaService;
  const audit = { log: auditLog } as unknown as AuditService;
  const service = new SettingsService(prisma, audit);

  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([]);
    findUnique.mockResolvedValue(null);
    upsert.mockResolvedValue({ key: 'business.profile', value: {} });
    transaction.mockImplementation(work => work(tx));
    auditLog.mockResolvedValue({ id: 'audit-1' });
  });

  it('does not expose the internal CRM hash generation fingerprint in settings listings', async () => {
    await service.findAll();

    expect(findMany).toHaveBeenCalledWith({
      where: { key: { in: [...PUBLIC_SETTING_KEYS] } },
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
  });

  it('rejects an attempt to overwrite the CRM generation fence before any database or audit mutation', async () => {
    await expect(service.update({
      items: [{
        key: 'SOFIA_CRM_HASH_GENERATION_FENCE',
        category: 'sofia_crm_security',
        description: 'operator overwrite attempt',
        value: { activeFingerprint: '0'.repeat(64), retiredFingerprints: [] },
      }],
    }, 'operator-1')).rejects.toBeInstanceOf(ForbiddenException);

    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('rejects the full update batch when a reserved key is mixed with an ordinary setting', async () => {
    await expect(service.update({
      items: [
        { key: 'business.profile', value: { name: '2X1 Burger Co' } },
        { key: 'SOFIA_CRM_HASH_GENERATION_FENCE', value: { activeFingerprint: '0'.repeat(64) } },
      ],
    }, 'operator-1')).rejects.toThrow('SETTING_KEY_RESERVED');

    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('reads kitchen timing only and audits valid updates transactionally', async () => {
    findUnique.mockResolvedValue({ value: { attention: 18, delayed: 24 } });
    expect(await service.getKitchenTiming()).toEqual({ attention: 18, delayed: 24, source: 'settings' });
    expect(findUnique).toHaveBeenCalledWith({ where: { key: 'kitchen.timing' }, select: { value: true } });
    await service.update({ items: [{ key: 'kitchen.timing', value: { attention:20, delayed:25 } }] }, 'operator-1');
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'kitchen.timing' } }));
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ userId: 'operator-1', action:'UPDATE' }), tx);
  });

  it('rejects invalid kitchen timing before any write in a mixed batch', async () => {
    await expect(service.update({items:[{key:'business.profile',value:{name:'Test'}},{key:'kitchen.timing',value:{attention:25,delayed:20}}]},'operator-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('keeps ordinary settings updates available', async () => {
    await service.update({
      items: [{ key: 'business.profile', value: { name: '2X1 Burger Co' } }],
    }, 'operator-1');

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: 'business.profile' },
    }));
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it.each(['SOFIA_WHATSAPP_QR_SESSION_STATE', 'SOFIA_QR_SESSION_OWNER:main', `SOFIA_WHATSAPP_QR_SESSION_OWNER:${'a'.repeat(64)}`, 'whatsapp.control-plane.v1'])('cannot read or overwrite private channel state through generic settings: %s', async key => {
    findMany.mockResolvedValue([{ key, value: { qrString: 'private-fixture', sessionName: 'private' } }]);
    expect(await service.findAll()).toEqual([]);
    await expect(service.update({ items: [{ key, value: { effective: true } }] }, 'operator-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('keeps kitchen device hashes outside generic reads and updates', async () => {
    const value = { deviceHash: 'd'.repeat(64), pairingHash: 'a'.repeat(64) };
    findMany.mockResolvedValue([{ key: KITCHEN_DEVICE_KEY, value }]);
    expect(PUBLIC_SETTING_KEYS).not.toContain(KITCHEN_DEVICE_KEY);
    expect(await service.findAll()).toEqual([]);
    await expect(service.update({ items: [{ key: KITCHEN_DEVICE_KEY, value }] }, 'operator-1')).rejects.toThrow('SETTING_KEY_RESERVED');
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('resolves only existing business profiles read-only, preserving unrelated values and metadata', async () => {
    const profile = { name: 'Owner business', address: 'Bogota, Colombia', phone: '3000000000', currency: 'COP', custom: { untouched: true } };
    const rows = [
      { id: 'profile', key: 'business.profile', category: 'business', value: profile },
      { id: 'other', key: 'other', value: { unchanged: true } },
      { id: 'internal', key: 'SOFIA_CRM_HASH_GENERATION_FENCE', value: { private: true } },
    ];
    findMany.mockResolvedValue(rows);
    const resolved = resolveReceiptBusinessProfile(profile);
    expect(await service.findAll()).toEqual([
      { ...rows[0], value: { ...profile, ...resolved, nit: resolved.taxId } },
    ]);
    expect(rows[0]!.value).toBe(profile);
    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('does not synthesize business.profile when it is absent', async () => {
    expect(await service.findAll()).toEqual([]);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('returns only safe thermal defaults and never a fake health/connection', async () => {
    expect(await service.getThermalPrinterSettings()).toEqual({
      enabled: true, paperWidthMm: 80, mode: 'browser', status: 'DRIVER_NOT_VERIFIED',
    });
    expect(findUnique).toHaveBeenCalledWith({ where: { key: 'printing.thermal' }, select: { value: true } });
    expect(upsert).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('returns configured thermal values without leaking setting metadata', async () => {
    findUnique.mockResolvedValue({ id: 'internal-id', category: 'printing', value: {
      enabled: false, paperWidthMm: 58, mode: 'browser', printerName: 'Local reference',
    } });
    expect(await service.getThermalPrinterSettings()).toEqual({
      enabled: false, paperWidthMm: 58, mode: 'browser', printerName: 'Local reference', status: 'DRIVER_NOT_VERIFIED',
    });
  });

  it('normalizes an existing thermal setting on reads without persisting defaults', async () => {
    const row = { key: 'printing.thermal', value: { enabled: false } };
    findMany.mockResolvedValue([row]);
    expect(await service.findAll()).toEqual([{ ...row, value: { enabled: false, paperWidthMm: 80, mode: 'browser' } }]);
    expect(row.value).toEqual({ enabled: false });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects the whole PATCH before any writes when thermal config is invalid', async () => {
    await expect(service.update({ items: [
      { key: 'business.profile', value: { name: 'Owner' } },
      { key: 'printing.thermal', value: { mode: 'raw', connected: true } },
    ] }, 'operator-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('persists normalized thermal config through the existing audited transaction', async () => {
    await service.update({ items: [{ key: 'printing.thermal', value: { paperWidthMm: 58, printerName: ' PC USB ' } }] }, 'operator-1');
    expect(upsert).toHaveBeenCalledWith({
      where: { key: 'printing.thermal' },
      update: { value: { enabled: true, paperWidthMm: 58, mode: 'browser', printerName: 'PC USB' }, category: undefined, description: undefined },
      create: { key: 'printing.thermal', value: { enabled: true, paperWidthMm: 58, mode: 'browser', printerName: 'PC USB' }, category: undefined, description: undefined },
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it('validates and stores a delivery origin through the existing audited settings transaction', async () => {
    await service.update({ items: [{
      key: 'delivery.origin',
      category: 'delivery',
      description: 'Origen del negocio para nuevas cotizaciones',
      value: { latitude: 3.2546323, longitude: -76.5565635, label: ' 2X1 Burger Co ', address: ' Local principal ' },
    }] }, 'admin-1');

    expect(upsert).toHaveBeenCalledWith({
      where: { key: 'delivery.origin' },
      update: {
        value: { latitude: 3.2546323, longitude: -76.5565635, label: '2X1 Burger Co', address: 'Local principal' },
        category: 'delivery', description: 'Origen del negocio para nuevas cotizaciones',
      },
      create: {
        key: 'delivery.origin',
        value: { latitude: 3.2546323, longitude: -76.5565635, label: '2X1 Burger Co', address: 'Local principal' },
        category: 'delivery', description: 'Origen del negocio para nuevas cotizaciones',
      },
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ userId: 'admin-1', module: 'settings', action: 'UPDATE' }), tx);
  });

  it('rejects an invalid delivery origin before writing or auditing any settings', async () => {
    await expect(service.update({ items: [{
      key: 'delivery.origin', value: { latitude: 3.2546323, longitude: null, label: '2X1 Burger Co' },
    }] }, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);

    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it.each([58, 80] as const)('generates a configured %s mm test PDF using only public reads and no DB/audit writes', async paperWidthMm => {
    findUnique.mockImplementation(async ({ where }) => where.key === 'printing.thermal'
      ? { value: { paperWidthMm } }
      : { value: { name: 'Owner business' } });
    const pdf = await service.generateThermalPrinterTestPdf();
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(Number(pdf.toString('latin1').match(/\/MediaBox \[0 0 ([\d.]+)/)?.[1]))
      .toBeCloseTo(paperWidthMm * 72 / 25.4, 3);
    expect(findUnique.mock.calls.map(([query]) => query)).toEqual([
      { where: { key: 'business.profile' }, select: { value: true } },
      { where: { key: 'printing.thermal' }, select: { value: true } },
    ]);
    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('generates a read-only test PDF with owner fallbacks when both public settings are absent', async () => {
    const pdf = await service.generateThermalPrinterTestPdf();
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(Number(pdf.toString('latin1').match(/\/MediaBox \[0 0 ([\d.]+)/)?.[1]))
      .toBeCloseTo(80 * 72 / 25.4, 3);
    expect(upsert).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });
});

describe('SettingsService atomic update and audit (in-memory transaction boundary)', () => {
  const originalProfile = { name: 'Owner business', taxId: 'fixture-tax-id', custom: { preserved: true } };
  let committed: Map<string, unknown>;
  let committedAudits: unknown[];
  let failAudit: boolean;
  let failSetting: string | undefined;
  let rootWrites: jest.Mock;
  let service: SettingsService;

  beforeEach(() => {
    committed = new Map([['business.profile', originalProfile]]);
    committedAudits = [];
    failAudit = false;
    failSetting = undefined;
    const client = (settings: Map<string, unknown>, audits: unknown[]) => ({
      setting: {
        upsert: async ({ where, create, update }: {
          where: { key: string }; create: { value: unknown }; update: { value: unknown };
        }) => {
          if (where.key === failSetting) throw new Error('setting write failed');
          const row = { key: where.key, value: settings.has(where.key) ? update.value : create.value };
          settings.set(where.key, row.value);
          return row;
        },
      },
      auditLog: {
        create: async ({ data }: { data: unknown }) => {
          if (failAudit) throw new Error('audit write failed');
          audits.push(data);
          return { id: 'audit-1', ...data as object };
        },
      },
    });
    const root = client(committed, committedAudits);
    rootWrites = jest.fn(root.setting.upsert);
    const prisma = {
      ...root,
      setting: { upsert: rootWrites },
      $transaction: async (work: unknown) => {
        // Model only the commit boundary; this is not evidence of PostgreSQL rollback.
        if (typeof work !== 'function') return Promise.all(work as Promise<unknown>[]);
        const pending = new Map(committed);
        const pendingAudits = [...committedAudits];
        const result = await work(client(pending, pendingAudits));
        committed = pending;
        committedAudits = pendingAudits;
        return result;
      },
    } as unknown as PrismaService;
    const audit = new AuditService(prisma, { current: () => undefined } as unknown as AuditContextService);
    service = new SettingsService(prisma, audit);
  });

  const items = [
    { key: 'printing.thermal', value: { paperWidthMm: 58, printerName: ' USB ' } },
    { key: 'delivery.origin', value: { latitude: 3.25, longitude: -76.55, label: ' Owner ' } },
  ];

  it('does not commit any setting when the real audit service fails to persist the audit', async () => {
    failAudit = true;
    await expect(service.update({ items }, 'admin-1')).rejects.toThrow('audit write failed');
    expect([...committed]).toEqual([['business.profile', originalProfile]]);
    expect(committedAudits).toEqual([]);
    expect(rootWrites).not.toHaveBeenCalled();
  });

  it('does not commit the first setting or audit when a later setting write fails', async () => {
    failSetting = 'delivery.origin';
    await expect(service.update({ items }, 'admin-1')).rejects.toThrow('setting write failed');
    expect([...committed]).toEqual([['business.profile', originalProfile]]);
    expect(committedAudits).toEqual([]);
    expect(rootWrites).not.toHaveBeenCalled();
  });

  it('does not commit settings when audit sanitization rejects an oversized batch', async () => {
    const oversizedItems = Array.from({ length: 40 }, () => ({
      key: 'business.profile', value: { text: 'x'.repeat(512) },
    }));
    await expect(service.update({ items: oversizedItems }, 'admin-1')).rejects.toBeInstanceOf(BadRequestException);
    expect([...committed]).toEqual([['business.profile', originalProfile]]);
    expect(committedAudits).toEqual([]);
    expect(rootWrites).not.toHaveBeenCalled();
  });

  it('preserves all submitted owner fiscal fields and the daily-close timezone rule', async () => {
    const profile = {
      ...originalProfile, taxId: 'fixture-updated-tax-id', nit: 'fixture-owner-nit',
      address: 'Fixture owner address', legalName: 'Fixture owner legal name',
    };
    await service.update({ items: [
      { key: 'business.profile', value: profile },
      { key: 'reports.daily-close', value: { timezone: 'UTC', custom: true } },
    ] }, 'admin-1');
    expect(committed.get('business.profile')).toEqual(profile);
    expect(committed.get('reports.daily-close')).toEqual({ timezone: 'America/Bogota', custom: true });
    expect(committedAudits).toHaveLength(1);
    expect(rootWrites).not.toHaveBeenCalled();
  });

  it('commits normalized thermal and origin settings with one sanitized audit and preserves owner data', async () => {
    const expected = [
      { key: 'printing.thermal', value: { enabled: true, paperWidthMm: 58, mode: 'browser', printerName: 'USB' } },
      { key: 'delivery.origin', value: { latitude: 3.25, longitude: -76.55, label: 'Owner', address: null } },
    ];
    await expect(service.update({ items }, 'admin-1')).resolves.toEqual(expected);
    expect([...committed]).toEqual([
      ['business.profile', originalProfile],
      ...expected.map(row => [row.key, row.value]),
    ]);
    expect(committedAudits).toHaveLength(1);
    expect(committedAudits[0]).toMatchObject({
      userId: 'admin-1', action: 'UPDATE', module: 'settings', entity: 'setting', newValues: expected,
    });
    expect(rootWrites).not.toHaveBeenCalled();
  });
});
