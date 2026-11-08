import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { SettingsService } from './settings.service';
import { resolveReceiptBusinessProfile } from '../orders/receipt-business-profile';

describe('SettingsService reserved internal settings', () => {
  const findMany = jest.fn();
  const findUnique = jest.fn();
  const upsert = jest.fn();
  const transaction = jest.fn();
  const auditLog = jest.fn();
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
    transaction.mockImplementation((operations) => Promise.all(operations));
    auditLog.mockResolvedValue({ id: 'audit-1' });
  });

  it('does not expose the internal CRM hash generation fingerprint in settings listings', async () => {
    await service.findAll();

    expect(findMany).toHaveBeenCalledWith({
      where: { key: { notIn: ['SOFIA_CRM_HASH_GENERATION_FENCE'] } },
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
      rows[1],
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
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({ userId: 'admin-1', module: 'settings', action: 'UPDATE' }));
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
