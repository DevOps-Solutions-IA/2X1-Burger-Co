import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { renderCashCloseReportPdf, type CashCloseReportData } from './cash-close-report.renderer';

function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(match => {
    try {
      const stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
      return [...stream.matchAll(/<([0-9a-f]+)>/gi)].map(value => Buffer.from(value[1]!, 'hex').toString('latin1'));
    } catch { return []; }
  }).join('');
}

function fixture(): CashCloseReportData {
  return {
    business: { name: 'Negocio sintetico', taxId: '900000001', phone: '3000000001' },
    period: { start: '2026-11-08', end: '2026-11-08' },
    journey: { status: 'CERRADA', openedAt: '2026-11-08T12:00:00Z', closedAt: '2026-11-09T02:00:00Z',
      openedByName: 'Actor apertura', closedByName: 'Actor cierre' },
    cash: { openingAmount: 10, expectedAmount: 20, actualAmount: 18, difference: -2 },
    sales: { total: 10, count: 1, itemsSold: 1,
      byProduct: [{ productName: 'Producto sintetico', quantity: 1, total: 10 }], manualCharges: { total: 0.35 } },
    replenishment: { outOfStock: [{ ingredientId: 'i', ingredientName: 'Insumo sintetico', currentStock: 0 }] },
    observations: 'Nota interna final',
  };
}

describe('Owner parity and selective cashclose40a renderer improvements (no DB)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('embeds the supplied official logo at 88pt without changing identity or financial data', async () => {
    const image = jest.spyOn(PDFDocument.prototype, 'image');
    const logo = readFileSync(join(__dirname, '../../assets/brand-logo.png'));
    const text = pdfText(await renderCashCloseReportPdf(fixture(), { logo }));
    expect(image).toHaveBeenCalledWith(logo, expect.any(Number), expect.any(Number),
      expect.objectContaining({ fit: [88, 88] }));
    expect(text).toContain('NIT 900000001');
    expect(text).toContain('Domicilios 3000000001');
    expect(text).toContain('Recargos manuales$\u00a00,35');
    expect(text).toContain('Insumo sintetico');
  });

  it('keeps complete long business names and actors within measured text widths and page bounds', async () => {
    const data = fixture();
    data.business.name = `${'Negocio extenso '.repeat(70)}FINNEGOCIO`;
    data.journey.openedByName = `${'Actor de apertura '.repeat(90)}FINAPERTURA`;
    data.journey.closedByName = `${'Actor de cierre '.repeat(90)}FINCIERRE`;
    const originalText = PDFDocument.prototype.text;
    const overflow: string[] = [];
    jest.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (this: PDFKit.PDFDocument,
      ...args: Parameters<typeof originalText>) {
      const [value, x, y, options] = args as [string, number, number, PDFKit.Mixins.TextOptions | undefined];
      if (typeof x === 'number' && typeof y === 'number' && options?.width) {
        if (this.widthOfString(value) > options.width + 0.1 || y < 36 || y > this.page.height - 44) overflow.push(value);
      }
      return originalText.apply(this, args);
    });
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('FINNEGOCIO');
    expect(text).toContain('FINAPERTURA');
    expect(text).toContain('FINCIERRE');
    expect(overflow).toEqual([]);
    expect(text).toContain('NIT 900000001');
    expect(text).toContain('Stock registrado');
    expect(text.indexOf('Nota interna final')).toBeGreaterThan(text.indexOf('Insumo sintetico'));
  });

  it('uses a supplied historical responsible actor only when named session actors are absent', async () => {
    const data = { ...fixture(), journey: { status: 'CERRADA', responsibleUser: 'Actor historico' } };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Responsable hist\u00f3rico: Actor historico');
    expect(text).not.toContain('Abri\u00f3: Actor historico');
    expect(text).not.toContain('Cerr\u00f3: Actor historico');
    const named = { ...data, journey: { ...fixture().journey, responsibleUser: 'Actor historico' } };
    expect(pdfText(await renderCashCloseReportPdf(named))).not.toContain('Actor historico');
  });

  it.each([
    'Saldo 1234567890 - ajuste 3000000000; total $1.234.567,89',
    'Domicilio 3000000000; referencia 900000001; diferencia -1234567890',
    'Telefono: 3000000001 - importe 1234567890; correo: operador@example.invalid',
  ])('preserves internal financial evidence and contextual PII: %s', async observations => {
    const data = { ...fixture(), observations };
    const before = JSON.stringify(data);
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain(observations);
    expect(text).not.toMatch(/dato personal omitido|enlace omitido|anonimizado|libre de PII/i);
    expect(text).not.toContain('Uso interno');
    expect(JSON.stringify(data)).toBe(before);
  });

  it.each(['ABIERTA', 'CERRADA', 'SIN_APERTURA'])('preserves owner sections for journey state %s', async status => {
    const data = fixture();
    data.journey.status = status;
    const text = pdfText(await renderCashCloseReportPdf(data));
    for (const value of ['Subtotal productos', 'Producto sintetico', 'Conciliaci\u00f3n',
      'Efectivo esperado$\u00a020', 'Recargos manuales$\u00a00,35', 'Stock registrado',
      'Insumo sintetico', 'Nota interna final', 'Abri\u00f3: Actor apertura', 'Cerr\u00f3: Actor cierre']) {
      expect(text).toContain(value);
    }
  });
});
