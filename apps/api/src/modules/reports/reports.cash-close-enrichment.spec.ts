import { inflateSync } from 'node:zlib';
import { ReportsService } from './reports.service';
import { CashReconciliationService } from '../cash-register/cash-reconciliation.service';
import * as brandAssets from '../orders/delivery-receipt.renderer';
import { CashCloseReportData, renderCashCloseReportPdf } from './cash-close-report.renderer';

function internals(service: ReportsService) {
  return service as unknown as {
    enrichCashCloseReportData(value: CashCloseReportData): Promise<CashCloseReportData>;
    buildSummary(start: Date, end: Date): Promise<CashCloseReportData>;
  };
}

function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .flatMap((match) => {
      try {
        const stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
        return [...stream.matchAll(/BT([\s\S]*?)ET/g)].map((block) =>
          [...block[1]!.matchAll(/<([0-9a-f]+)>/gi)]
            .map((part) => Buffer.from(part[1]!, 'hex').toString('latin1')).join(''));
      } catch {
        return [];
      }
    })
    .join('\n');
}

function legacyClosure() {
  return {
    business: {
      name: 'Negocio histórico',
      currency: 'COP',
      phone: '0000000000',
      email: 'no configurado',
      address: 'Pendiente',
    },
    period: { start: '2026-11-05', end: '2026-11-05' },
    journey: {
      status: 'CERRADA',
      currentSessionId: 'cash-session-1',
      openedAt: '2026-11-05T15:00:00Z',
      closedAt: '2026-11-06T02:00:00Z',
      responsibleUser: 'Responsable histórico ambiguo',
    },
    cash: { openingAmount: 10000, expectedAmount: 45000, actualAmount: 44000, difference: -1000 },
    sales: {
      total: 35000,
      count: 1,
      byProduct: [{ productId: 'p1', productName: 'Producto histórico', quantity: 1, total: 35000 }],
    },
    observations: 'Observación histórica preservada.',
  };
}

describe('cash close PDF operator and business profile enrichment', () => {
  afterEach(() => jest.restoreAllMocks());

  it('records business identity and both session actors in new summaries rather than relying on future lookups', async () => {
    const reconciliation = await new CashReconciliationService({
      cashSession: { findFirst: jest.fn().mockResolvedValue(null) },
    } as never).buildCurrent(null);
    const session = {
      id: 'cash-session-1', status: 'CLOSED', openedAt: new Date('2026-11-05T15:00:00Z'),
      closedAt: new Date('2026-11-06T02:00:00Z'), openingAmount: 0, closingAmount: 0, difference: 0,
      openedBy: { fullName: 'Apertura snapshot' }, closedBy: { fullName: 'Cierre snapshot' }, notes: 'Observación',
    };
    const business = { name: 'Marca snapshot', taxId: '123456789', phone: '5551112222', email: 'snapshot@example.test' };
    const empty = () => ({ findMany: jest.fn().mockResolvedValue([]) });
    const service = new ReportsService({
      sale: { ...empty(), count: jest.fn().mockResolvedValue(0) }, purchase: empty(), expense: empty(),
      paymentMethod: empty(), product: empty(), cashSession: { findMany: jest.fn().mockResolvedValue([session]) },
      setting: { findMany: jest.fn().mockResolvedValue([{ key: 'business.profile', value: business }]) },
    } as never, {} as never, { buildForSession: jest.fn().mockResolvedValue(reconciliation) } as never);
    jest.spyOn(service, 'getSupplyAlerts').mockResolvedValue({ alerts: [], lowStockProducts: [], groupedBySupplier: [] } as never);
    const summary = await internals(service).buildSummary(new Date('2026-11-05'), new Date('2026-11-06'));
    expect(summary.business).toMatchObject(business);
    expect(summary.journey).toMatchObject({ openedByName: 'Apertura snapshot', closedByName: 'Cierre snapshot' });
  });

  it('still produces a closure PDF when loading the optional official logo throws', async () => {
    jest.spyOn(brandAssets, 'loadBrandLogo').mockImplementation(() => { throw new Error('asset unreadable'); });
    const service = new ReportsService({} as never, {} as never, {} as never);
    jest.spyOn(service, 'getDailyClosure').mockResolvedValue(legacyClosure() as never);
    const pdf = await service.generateDailyClosurePdf('closure-1', []);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfText(pdf)).toContain('35.000');
  });

  it.each(['profile', 'session'])('retains successful enrichment when the optional %s read fails', async (failure) => {
    const service = new ReportsService({
      setting: { findUnique: failure === 'profile' ? jest.fn().mockRejectedValue(new Error('profile'))
        : jest.fn().mockResolvedValue({ value: { phone: '5551112222' } }) },
      cashSession: { findUnique: failure === 'session' ? jest.fn().mockRejectedValue(new Error('session'))
        : jest.fn().mockResolvedValue({ openedBy: { fullName: 'Apertura resuelta' }, closedBy: null }) },
    } as never, {} as never, {} as never);
    const enriched = await internals(service).enrichCashCloseReportData(legacyClosure());
    expect(failure === 'profile' ? enriched.journey.openedByName : enriched.business.phone)
      .toBe(failure === 'profile' ? 'Apertura resuelta' : '5551112222');
    expect(enriched.cash).toEqual(legacyClosure().cash);
    expect(enriched.sales).toEqual(legacyClosure().sales);
  });

  it.each(['daily', 'operational'])('preserves the original detailed %s renderer', async (entry) => {
    const service = new ReportsService({} as never, {} as never, {} as never);
    const data = legacyClosure();
    jest.spyOn(service, 'getDaily').mockResolvedValue(data as never);
    jest.spyOn(service, 'getOperational').mockResolvedValue(data as never);
    const original = jest.spyOn(service as unknown as { renderDailyPdf(): Promise<Buffer> }, 'renderDailyPdf')
      .mockResolvedValue(Buffer.from('original-report'));
    const pdf = entry === 'daily' ? await service.generateDailyPdf('2026-11-05', [])
      : await service.generateOperationalPdf([]);
    expect(original).toHaveBeenCalledWith(data);
    expect(pdf.toString()).toBe('original-report');
  });

  it('replaces known seed contacts with configured business contacts', async () => {
    const data = legacyClosure();
    data.business.phone = '+57 3000000000';
    data.business.address = 'Bogota, Colombia';
    const service = new ReportsService({ setting: { findUnique: jest.fn().mockResolvedValue({
      value: { phone: '5551112222', address: 'Calle comercial verificada' },
    }) } } as never, {} as never, {} as never);
    const result = await internals(service).enrichCashCloseReportData(data);
    expect(result.business.phone).toBe('5551112222');
    expect(result.business.address).toBe('Calle comercial verificada');
    expect(data.business.address).toBe('Bogota, Colombia');
  });

  it.each(['closure'])('uses the cash-close renderer for the %s entry point without remote assets', async (entry) => {
    const service = new ReportsService({} as never, {} as never, {} as never);
    const data = legacyClosure();
    jest.spyOn(service, 'getDaily').mockResolvedValue(data as never);
    jest.spyOn(service, 'getOperational').mockResolvedValue(data as never);
    jest.spyOn(service, 'getDailyClosure').mockResolvedValue(data as never);
    const pdf = entry === 'daily' ? await service.generateDailyPdf('2026-11-05', [])
      : entry === 'operational' ? await service.generateOperationalPdf([])
      : await service.generateDailyClosurePdf('closure-1', []);
    const text = pdfText(pdf);
    expect(text).toContain('Subtotal productos');
    expect(text).toContain('35.000');
    expect(text).toContain('Observación histórica preservada.');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    expect(text).not.toContain('0000000000');
  });

  it('preserves valid snapshot identity and money even when current profile differs', async () => {
    const data = {
      ...legacyClosure(),
      business: { name: 'Marca histórica', taxId: '12345', phone: '5559998888', email: 'original@example.test', address: 'Calle original' },
      journey: { ...legacyClosure().journey, openedByName: 'Abrió histórico', closedByName: 'Cerró histórico' },
    };
    const service = new ReportsService({} as never, {} as never, {} as never);
    const enriched = await internals(service).enrichCashCloseReportData(data);
    expect(enriched).toEqual(data);
  });

  it.each([null, [], 'invalid', { phone: 123, email: {}, address: [], taxId: true }])(
    'ignores malformed optional profile values: %j', async (value) => {
      const service = new ReportsService({
        setting: { findUnique: jest.fn().mockResolvedValue({ value }) },
        cashSession: { findUnique: jest.fn(() => { throw new Error('sync lookup failure'); }) },
      } as never, {} as never, {} as never);
      const enriched = await internals(service).enrichCashCloseReportData(legacyClosure());
      const pdf = await renderCashCloseReportPdf!(enriched);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdfText(pdf)).not.toContain('0000000000');
      expect(pdfText(pdf)).toContain('45.000');
    },
  );

  it('replaces placeholder historical contacts and resolves the actual session opener and closer', async () => {
    const data = legacyClosure();
    const before = JSON.stringify(data);
    const findProfile = jest.fn().mockResolvedValue({ value: {
      name: 'Perfil comercial vigente',
      taxId: '123456789',
      phone: '5551112222',
      email: 'negocio@example.test',
      address: 'Dirección comercial vigente',
    } });
    const findSession = jest.fn().mockResolvedValue({
      openedBy: { fullName: 'Operadora real de apertura' },
      closedBy: { fullName: 'Operador real de cierre' },
    });
    const service = new ReportsService({
      setting: { findUnique: findProfile },
      cashSession: { findUnique: findSession },
    } as never, {} as never, {} as never);
    const enrich = (service as unknown as { enrichCashCloseReportData?: (value: CashCloseReportData) => Promise<CashCloseReportData> })
      .enrichCashCloseReportData;

    expect(enrich).toEqual(expect.any(Function));
    if (!enrich) return;
    const enriched = await enrich.call(service, data);
    expect(renderCashCloseReportPdf).toEqual(expect.any(Function));
    const pdf = await renderCashCloseReportPdf!(enriched);

    expect(pdf).toBeInstanceOf(Buffer);
    const text = pdfText(pdf!);
    expect(text).toContain('Negocio histórico');
    expect(text).toContain('5551112222');
    expect(text).toContain('negocio@example.test');
    expect(text).toContain('Operadora real de apertura');
    expect(text).toContain('Operador real de cierre');
    expect(text).not.toContain('0000000000');
    expect(text).not.toContain('Responsable histórico ambiguo');
    expect(JSON.stringify(data)).toBe(before);
    expect(findSession).toHaveBeenCalledWith({
      where: { id: 'cash-session-1' },
      select: { openedBy: { select: { fullName: true } }, closedBy: { select: { fullName: true } } },
    });
  });

  it('does not fail PDF generation when optional profile and operator lookups reject', async () => {
    const data = legacyClosure();
    const findProfile = jest.fn().mockRejectedValue(new Error('optional profile unavailable'));
    const findSession = jest.fn().mockRejectedValue(new Error('optional session unavailable'));
    const service = new ReportsService({
      setting: { findUnique: findProfile },
      cashSession: { findUnique: findSession },
    } as never, {} as never, {} as never);
    const enrich = (service as unknown as { enrichCashCloseReportData?: (value: CashCloseReportData) => Promise<CashCloseReportData> })
      .enrichCashCloseReportData;

    expect(enrich).toEqual(expect.any(Function));
    if (!enrich) return;
    const enriched = await enrich.call(service, data);
    expect(renderCashCloseReportPdf).toEqual(expect.any(Function));
    const pdf = await renderCashCloseReportPdf!(enriched);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdfText(pdf)).not.toContain('0000000000');
    expect(findProfile).toHaveBeenCalledTimes(1);
    expect(findSession).toHaveBeenCalledTimes(1);
  });
});
