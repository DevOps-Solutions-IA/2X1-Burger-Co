import { inflateSync } from 'node:zlib';
import PDFDocument from 'pdfkit';
import { loadBrandLogo } from '../orders/delivery-receipt.renderer';
import * as renderer from './cash-close-report.renderer';

type CashCloseReportData = {
  business: { name: string; currency?: string; taxId?: string; phone?: string; email?: string; address?: string };
  period: { start: string; end: string };
  journey: {
    status: string; openedAt?: string | null; closedAt?: string | null;
    openedByName?: string | null; closedByName?: string | null; responsibleUser?: string | null;
  };
  cash: {
    openingAmount: number; expectedAmount: number; actualAmount: number | null; difference: number | null;
    physical?: {
      openingCash: number; cashRevenue: number; cashExpenses: number; cashPurchases: number;
      expectedPhysicalCash: number; countedPhysicalCash: number | null; cashDifference: number | null;
    };
    digital?: { revenue: number };
    totalRevenue?: number; totalExpenses?: number; operationalResult?: number;
  };
  sales: {
    total: number; count: number; itemsSold?: number;
    byProduct: { productId?: string; productName: string; quantity: number; total: number }[];
    byPaymentMethod?: { paymentMethod: string; total: number }[];
    adjustments?: { total: number }; manualCharges?: { total: number };
  };
  observations?: string;
  settings?: { timezone?: string };
};

function renderCashCloseReportPdf(data: CashCloseReportData) {
  return renderer.renderCashCloseReportPdf(data);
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

function fixture(): CashCloseReportData {
  return {
    business: {
      name: 'Negocio de prueba',
      currency: 'COP',
      taxId: '123456789',
      phone: '5551112222',
      email: 'negocio@example.test',
      address: 'Calle comercial 123',
    },
    period: { start: '2026-11-05', end: '2026-11-05' },
    journey: {
      status: 'CERRADA',
      openedAt: '2026-11-05T15:00:00Z',
      closedAt: '2026-11-06T02:00:00Z',
      openedByName: 'Operadora de apertura',
      closedByName: 'Operador de cierre',
    },
    cash: {
      openingAmount: 10000,
      expectedAmount: 61000,
      actualAmount: 60000,
      difference: -1000,
      physical: {
        openingCash: 10000,
        cashRevenue: 68000,
        cashExpenses: 7000,
        cashPurchases: 10000,
        expectedPhysicalCash: 61000,
        countedPhysicalCash: 60000,
        cashDifference: -1000,
      },
      digital: { revenue: 5000 },
      totalRevenue: 73000,
      totalExpenses: 17000,
      operationalResult: 56000,
    },
    sales: {
      total: 73000,
      count: 3,
      itemsSold: 4,
      byProduct: [
        { productId: 'burger', productName: 'Hamburguesa snapshot', quantity: 2, total: 35000 },
        { productId: 'drink', productName: 'Bebida snapshot', quantity: 1, total: 28000 },
      ],
      byPaymentMethod: [{ paymentMethod: 'Efectivo', total: 68000 }],
      adjustments: { total: 1000 },
      manualCharges: { total: 6000 },
    },
    observations: 'Cierre revisado.',
    settings: { timezone: 'America/Bogota' },
  };
}

describe('cash close PDF renderer', () => {
  afterEach(() => jest.restoreAllMocks());

  it('embeds the official logo at a larger readable size and tolerates corrupt optional bytes', async () => {
    const logo = loadBrandLogo();
    expect(logo).toBeInstanceOf(Buffer);
    const image = jest.spyOn(PDFDocument.prototype, 'image');
    await renderer!.renderCashCloseReportPdf(fixture(), { logo: logo! });
    const options = image.mock.calls[0]![3] as { fit: number[] };
    expect(options.fit[0]).toBeGreaterThanOrEqual(80);
    expect(options.fit[1]).toBeGreaterThanOrEqual(80);
    expect((await renderer!.renderCashCloseReportPdf(fixture(), { logo: Buffer.from('invalid') }))
      .subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('keeps every drawn text line within its column and page, including multi-page unbroken names', async () => {
    const lines: { text: string; x: number; y: number; width: number; measured: number }[] = [];
    const original = PDFDocument.prototype.text;
    jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
      this: PDFKit.PDFDocument, value: string, x: number, y: number, options: PDFKit.Mixins.TextOptions,
    ) {
      lines.push({ text: value, x, y, width: options.width!, measured: this.widthOfString(value) });
      return original.call(this, value, x, y, options);
    } as typeof original);
    const data = fixture();
    data.business.name = 'N'.repeat(4500);
    data.journey.openedByName = 'A'.repeat(2500);
    data.journey.closedByName = 'C'.repeat(2500);
    data.sales.byProduct[0]!.productName = 'P'.repeat(5000);
    await renderer!.renderCashCloseReportPdf(data, { logo: loadBrandLogo()! });
    for (const line of lines) {
      expect({ text: line.text, fits: line.measured <= line.width + 0.01 }).toEqual({ text: line.text, fits: true });
      expect(line.x).toBeGreaterThanOrEqual(36);
      expect(line.x + line.width).toBeLessThanOrEqual(559.29);
      expect(line.y).toBeGreaterThanOrEqual(36);
      expect(line.y).toBeLessThan(810);
    }
  });

  it('places observations after all financial sections and preserves zero and unknown counted cash', async () => {
    const data = fixture();
    data.cash.physical!.countedPhysicalCash = null;
    data.cash.physical!.cashDifference = null;
    data.sales.byProduct[0]!.total = 0;
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Sin conteo');
    expect(text).toContain('Pendiente de conteo');
    expect(text).not.toContain('60.000');
    expect(text).toContain('$\u00a00');
    expect(text.indexOf('Observaciones de cierre')).toBeGreaterThan(text.indexOf('Recaudo por método de pago'));
  });
  it('prints monetary snapshots without reallocating product totals or mutating the payload', async () => {
    const data = fixture();
    const before = JSON.stringify(data);

    const pdf = await renderCashCloseReportPdf(data);
    const text = pdfText(pdf);

    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(text).toContain('73.000');
    expect(text).toContain('35.000');
    expect(text).toContain('28.000');
    expect(text).toContain('Efectivo esperado');
    expect(text).toContain('Subtotal productos');
    expect(JSON.stringify(data)).toBe(before);
  });

  it('preserves closing observations while redacting recognizable personal contact and identity data', async () => {
    const data = fixture();
    data.observations = [
      'Línea operativa uno: llamar a cliente@example.invalid o al celular +57 300 123 4567.',
      'Línea operativa dos: CC 1.234.567.890. Monto reportado 73.000.',
    ].join('\n');

    const text = pdfText(await renderCashCloseReportPdf(data));

    expect(text).toContain('Línea operativa uno');
    expect(text).toContain('Línea operativa dos');
    expect(text).toContain('Monto reportado 73.000');
    expect(text).toContain('dato personal omitido');
    expect(text).not.toContain('cliente@example.invalid');
    expect(text).not.toContain('300 123 4567');
    expect(text).not.toContain('1.234.567.890');
  });

  it.each(['Faltante 2000000 COP', 'Faltante 2.000.000 COP'])('preserves financial observation: %s', async (note) => {
    const data = fixture();
    data.observations = note;
    expect(pdfText(await renderCashCloseReportPdf(data))).toContain(note);
  });

  it('preserves delivery collection evidence rather than treating domicilio as an address label', async () => {
    const data = fixture();
    data.observations = 'Domicilio: faltan 2000000 COP del cobro';
    const before = JSON.stringify(data);

    const text = pdfText(await renderCashCloseReportPdf(data));

    expect(text).toContain('Domicilio: faltan 2000000 COP del cobro');
    expect(text).not.toContain('[dato personal omitido]');
    expect(JSON.stringify(data)).toBe(before);
  });

  it.each(['Teléfono', 'Celular', 'WhatsApp'])('redacts only the %s before a separated pending amount', async (label) => {
    const data = fixture();
    data.observations = `${label}: 5559876543 - 2000000 COP pendientes`;

    const text = pdfText(await renderCashCloseReportPdf(data));

    expect(text).not.toContain('5559876543');
    expect(text).toContain(`${label}: [dato personal omitido] - 2000000 COP pendientes`);
  });

  it('redacts an explicit address label but warns that internal observations may still contain personal data', async () => {
    const data = fixture();
    data.observations = 'Dirección: Calle sintética 123; Responsable: Persona sintética.';

    const text = pdfText(await renderCashCloseReportPdf(data));

    expect(text).toContain('Dirección: [dato personal omitido]');
    expect(text).not.toContain('Calle sintética 123');
    expect(text).toContain('Responsable: Persona sintética.');
    expect(text).toContain('Uso interno');
    expect(text).toContain('Redacción parcial');
    expect(text).toContain('puede contener datos personales');
    expect(text).toContain('No garantiza');
  });

  it('wraps long business and operator names across available page width without truncating attribution', async () => {
    const data = fixture();
    data.business.name = `Nombre comercial ${'muy extenso '.repeat(24)}MARCADOR-NEGOCIO-FINAL`;
    data.journey.openedByName = `Operador de apertura ${'nombre largo '.repeat(18)}MARCADOR-APERTURA-FINAL`;
    data.journey.closedByName = `Operador de cierre ${'nombre largo '.repeat(18)}MARCADOR-CIERRE-FINAL`;

    const pdf = await renderCashCloseReportPdf(data);
    const text = pdfText(pdf);

    expect(text).toContain('MARCADOR-NEGOCIO-FINAL');
    expect(text).toContain('MARCADOR-APERTURA-FINAL');
    expect(text).toContain('MARCADOR-CIERRE-FINAL');
    expect(text).toContain('Abrió');
    expect(text).toContain('Cerró');
    expect(pdf.toString('latin1')).toMatch(/\/MediaBox\s*\[0 0 595\.28 841\.89\]/);
  });

  it('renders historical snapshots that lack newer identity and reconciliation fields', async () => {
    const historical = fixture();
    delete historical.business.taxId;
    delete historical.business.phone;
    delete historical.business.email;
    delete historical.business.address;
    delete historical.journey.openedByName;
    delete historical.journey.closedByName;
    delete historical.cash.physical;
    delete historical.cash.digital;
    delete historical.sales.adjustments;
    delete historical.sales.manualCharges;
    historical.journey.responsibleUser = 'Responsable histórico';

    const text = pdfText(await renderCashCloseReportPdf(historical));

    expect(text).toContain('Responsable histórico');
    expect(text).toContain('61.000');
    expect(text).toContain('60.000');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Recargos manuales');
  });
});
