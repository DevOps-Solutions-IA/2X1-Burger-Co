import { inflateSync } from 'node:zlib';
import { ReportsService } from './reports.service';

function text(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(match => {
    try { return [...inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1').matchAll(/<([0-9a-f]+)>/gi)]
      .map(part => Buffer.from(part[1]!, 'hex').toString('latin1')); }
    catch { return []; }
  }).join('');
}

describe('cash PDF integration preserves canonical read policy and closing observations', () => {
  const data = {
    business: { name: 'Isolated business', currency: 'COP', logoUrl: 'https://invalid.example/no-fetch' },
    period: { start: '2026-11-05', end: '2026-11-05' },
    journey: { status: 'CERRADA' },
    cash: { openingAmount: 10000, expectedAmount: 45000, actualAmount: 45000, difference: 0 },
    sales: { total: 35000, count: 1, byProduct: [
      { productId: 'test', productName: 'Catalog product', quantity: 1, total: 35000 },
    ] },
    observations: 'Observacion exacta del cierre\nSegunda linea conservada',
    purchases: { details: [{ supplierName: 'private-supplier-marker' }] },
    metrics: { netProfit: 99999999 },
  };

  it('renders the canonical closure when optional profile and operator lookups fail', async () => {
    const findUnique = jest.fn().mockRejectedValue(new Error('optional data unavailable'));
    const service = new ReportsService({ setting: { findUnique }, cashSession: { findUnique } } as never, {} as never, {} as never);
    jest.spyOn(service, 'getDailyClosure').mockResolvedValue({
      ...data, journey: { ...data.journey, currentSessionId: 'session' },
    } as never);
    const pdf = await service.generateDailyClosurePdf('closure-id', ['reports.read', 'reports.pdf']);
    expect(findUnique).toHaveBeenCalledTimes(2);
    expect(text(pdf)).toContain('Catalog product');
  });

  it.each(['operational', 'closure', 'daily'] as const)('uses the compact PDF for %s without changing read permissions or financial data', async mode => {
    const service = new ReportsService({} as never, {} as never, {} as never);
    const operational = jest.spyOn(service, 'getOperational').mockResolvedValue(data as never);
    const closure = jest.spyOn(service, 'getDailyClosure').mockResolvedValue(data as never);
    const daily = jest.spyOn(service, 'getDaily').mockResolvedValue(data as never);
    const before = JSON.stringify(data);
    const permissions = ['reports.read', 'reports.pdf'];
    const pdf = mode === 'closure' ? await service.generateDailyClosurePdf('closure-id', permissions)
      : mode === 'daily' ? await service.generateDailyPdf('2026-11-05', permissions)
        : await service.generateOperationalPdf(permissions);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    const content = text(pdf);
    expect(content).toContain('CIERRE DE CAJA');
    expect(content).toContain('Catalog product');
    expect(content).toContain('Observacion exacta del cierre');
    expect(content).toContain('Segunda linea conservada');
    expect(content).not.toMatch(/private-supplier-marker|99999999|no-fetch/);
    expect(JSON.stringify(data)).toBe(before);
    if (mode === 'closure') {
      expect(closure).toHaveBeenCalledWith('closure-id', permissions);
      expect(operational).not.toHaveBeenCalled();
      expect(daily).not.toHaveBeenCalled();
    } else if (mode === 'daily') {
      expect(daily).toHaveBeenCalledWith('2026-11-05', permissions);
      expect(operational).not.toHaveBeenCalled();
      expect(closure).not.toHaveBeenCalled();
    } else {
      expect(operational).toHaveBeenCalledWith(permissions);
      expect(closure).not.toHaveBeenCalled();
      expect(daily).not.toHaveBeenCalled();
    }
  });

  it('enriches legacy closure snapshots with the actual opener and public business identity without rewriting evidence', async () => {
    const closureData = {
      ...data,
      business: { ...data.business },
      journey: {
        status: 'CERRADA', currentSessionId: 'session-1',
        openedAt: '2026-11-05T15:00:00Z', closedAt: '2026-11-06T02:00:00Z',
      },
    };
    const before = JSON.stringify(closureData);
    const profileFind = jest.fn().mockResolvedValue({ value: {
      name: '2X1 Burger Co', nit: '902083395', phone: '3146465414',
      email: '2x1bugerco@gmail.com', address: 'Cra 22 # 8A SUR - 04 Local 3',
    } });
    const sessionFind = jest.fn().mockResolvedValue({
      openedBy: { fullName: 'Operador de apertura' },
      closedBy: { fullName: 'Operador de cierre' },
    });
    const service = new ReportsService({ setting: { findUnique: profileFind }, cashSession: { findUnique: sessionFind } } as never,
      {} as never, {} as never);
    jest.spyOn(service, 'getDailyClosure').mockResolvedValue(closureData as never);

    const pdf = await service.generateDailyClosurePdf('closure-id', ['reports.read', 'reports.pdf']);
    const content = text(pdf);

    for (const value of ['NIT 902083395', 'Domicilios 3146465414', '2x1bugerco@gmail.com',
      'Cra 22 # 8A SUR - 04 Local 3', 'Abrió: Operador de apertura', 'Cerró: Operador de cierre']) {
      expect(content).toContain(value);
    }
    expect(sessionFind).toHaveBeenCalledWith({
      where: { id: 'session-1' },
      select: { openedBy: { select: { fullName: true } }, closedBy: { select: { fullName: true } } },
    });
    expect(JSON.stringify(closureData)).toBe(before);
  });
});
