import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { renderCashCloseReportPdf, type CashCloseReportData } from './cash-close-report.renderer';
import type { ReportsService } from './reports.service';

function streams(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(match => {
    try { return [inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1')]; }
    catch { return []; }
  });
}

function pdfText(pdf: Buffer) {
  return streams(pdf).flatMap(stream => [...stream.matchAll(/<([0-9a-f]+)>/gi)]
    .map(match => Buffer.from(match[1]!, 'hex').toString('latin1'))).join('');
}

function pages(pdf: Buffer) {
  return pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? [];
}

function assertA4Bounds(pdf: Buffer) {
  const boxes = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/g)];
  expect(boxes).toHaveLength(pages(pdf).length);
  for (const box of boxes) {
    expect(Number(box[1])).toBeCloseTo(595.28, 2);
    expect(Number(box[2])).toBeCloseTo(841.89, 2);
  }
  for (const stream of streams(pdf)) {
    for (const match of stream.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/g)) {
      expect(Number(match[1])).toBeGreaterThanOrEqual(36);
      expect(Number(match[1])).toBeLessThanOrEqual(559.28);
      expect(Number(match[2])).toBeGreaterThanOrEqual(20);
      expect(Number(match[2])).toBeLessThanOrEqual(821.89);
    }
  }
}

function fixture(): CashCloseReportData {
  return {
    business: {
      name: 'Synthetic business', currency: 'COP', taxId: '902083395', phone: '3146465414',
      email: '2x1bugerco@gmail.com', address: 'Cra 22 # 8A SUR - 04 Local 3',
    },
    period: { start: '2026-11-05', end: '2026-11-05' },
    journey: {
      status: 'CERRADA', openedAt: '2026-11-05T15:00:00Z', closedAt: '2026-11-06T02:00:00Z',
      openedByName: 'Operadora de apertura', closedByName: 'Operador de cierre',
    },
    cash: {
      openingAmount: 10000, expectedAmount: 61000, actualAmount: 60000, difference: -1000,
      physical: {
        openingCash: 10000, cashRevenue: 68000, cashExpenses: 7000, cashPurchases: 10000,
        expectedPhysicalCash: 61000, countedPhysicalCash: 60000, cashDifference: -1000,
      },
      digital: { revenue: 5000 }, totalRevenue: 73000, totalExpenses: 17000, operationalResult: 56000,
      reconciliation: { manualCash: { otherIncome: 0, otherExpense: 0, adjustment: 0 } },
    },
    sales: {
      total: 73000, count: 3, itemsSold: 4,
      byProduct: [
        { productId: 'burger', productName: 'Hamburguesa 2x1', quantity: 2, total: 35000 },
        { productId: 'maxy', productName: 'Maxy Family', quantity: 1, total: 28000 },
        { productId: 'drink', productName: 'Bebida catalogo', quantity: 1, total: 5000 },
      ],
      byPaymentMethod: [{ paymentMethod: 'Efectivo', total: 68000 }, { paymentMethod: 'Digital catalogo', total: 5000 }],
      adjustments: { total: 1000 }, manualCharges: { total: 6000 },
    },
    observations: 'Nota final de cierre sintetica.',
    settings: { timezone: 'America/Bogota' },
  };
}

describe('Cash close A4 report (pure renderer, no database)', () => {
  it('prints four truthful combo counts and preserves future drinks, additions and their amounts', async () => {
    const data = fixture();
    data.sales.byProduct.push(
      { productName: 'Hamburguesa Doble', quantity: 3, total: 45000 },
      { productName: 'Jugo Mango 600 ml', quantity: 4, total: 12000.35 },
      { productName: 'Adicion futura', quantity: 5, total: 2500 },
      { productName: 'Coca Cola 400 ml', quantity: 6, total: 18000 },
      { productName: 'Coca Cola 1.5 L', quantity: 7, total: 35000 },
    );
    const before = JSON.stringify(data);
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('COMBO 2X1DOBLE TODOMAXY FAMILYCOMBO 12310');
    expect(text).toContain('COMBO 2X12$\u00a035.000');
    expect(text).toContain('DOBLE TODO3$\u00a045.000');
    expect(text).not.toContain('Hamburguesa Doble');
    expect(text).toContain('Jugo Mango 600 ml4$\u00a012.000,35');
    expect(text).toContain('Adicion futura5$\u00a02.500');
    expect(text).toContain('Coca Cola 400 ml6$\u00a018.000');
    expect(text).toContain('Coca Cola 1.5 L7$\u00a035.000');
    expect(text).toContain('Total recaudado$\u00a073.000');
    expect(JSON.stringify(data)).toBe(before);
  });

  it('consumes recipe metadata without printing diagnostics or a PII notice and keeps notes last', async () => {
    const data = fixture();
    data.sales.soldComponents = {
      meat: 3, bread: 2, friesPortions: null, drinks: null,
      coverage: { meat: 'partial', bread: 'partial', friesPortions: 'unavailable', drinks: 'unavailable' },
      basis: 'current_recipe', warnings: Array.from({ length: 100 }, (_, i) => `Diagnostic ${i} verbose calculation`),
    };
    const before = JSON.stringify(data);
    const pdf = await renderCashCloseReportPdf(data);
    const text = pdfText(pdf);
    expect(text).toContain('Preparaci\u00f3n \u00b7 receta actual');
    // PDFKit's built-in fonts encode the em dash as WinAnsi 0x97.
    expect(text).toContain('Porciones de papas\x97');
    expect(text).not.toMatch(/Diagnostic|verbose calculation|Uso interno|datos personales|parcial/);
    expect(pages(pdf).length).toBeLessThan(3);
    expect(text.indexOf(data.observations!)).toBeGreaterThan(text.indexOf('Digital catalogo'));
    expect(JSON.stringify(data)).toBe(before);
  });

  it('accepts actual daily, operational and historical payload types without importing the service at runtime', () => {
    const daily = (data: Awaited<ReturnType<ReportsService['getDaily']>>): CashCloseReportData => data;
    const operational = (data: Awaited<ReturnType<ReportsService['getOperational']>>): CashCloseReportData => data;
    const historical = (data: Awaited<ReturnType<ReportsService['getDailyClosure']>>): CashCloseReportData => data;
    expect([daily, operational, historical]).toHaveLength(3);
  });

  it('renders a compact single A4 with all sold products, reconciliation and observations last', async () => {
    const pdf = await renderCashCloseReportPdf(fixture());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pages(pdf)).toHaveLength(1);
    expect(pdf.toString('latin1')).toMatch(/\/MediaBox\s*\[0 0 595\.28 841\.89\]/);
    const text = pdfText(pdf);
    for (const value of ['CIERRE DE CAJA', 'COMBO 2X1', 'MAXY FAMILY', 'Bebida catalogo',
      'Conciliaci\u00f3n', 'Efectivo esperado', 'Efectivo contado', 'Diferencia de efectivo',
      'Descuentos registrados', 'Recargos manuales', 'Digital catalogo', 'Observaciones de cierre']) {
      expect(text).toContain(value);
    }
    expect(text).toContain('$\u00a073.000');
    expect(text).toContain('$\u00a061.000');
    expect(text.indexOf('Nota final de cierre sintetica.')).toBeGreaterThan(text.indexOf('Conciliaci\u00f3n'));
    expect(text).not.toMatch(/Proveedor|Cliente|Utilidad|Margen|Costo de ventas|WhatsApp|Firma responsable/);
  });

  it('does not reinterpret item snapshots as final revenue or allocate charges/discounts to products', async () => {
    const data = fixture();
    const before = JSON.stringify(data);
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('$\u00a035.000');
    expect(text).toContain('$\u00a028.000');
    expect(text).toContain('$\u00a06.000');
    expect(text).toContain('$\u00a01.000');
    expect(text).toContain('Subtotal productos');
    expect(text).not.toContain('redistribuci\u00f3n');
    expect(JSON.stringify(data)).toBe(before);
  });

  it('prints the official business identity and the actual cash-session opener in the header', async () => {
    const text = pdfText(await renderCashCloseReportPdf(fixture()));
    for (const value of ['NIT 902083395', 'Domicilios 3146465414', '2x1bugerco@gmail.com',
      'Cra 22 # 8A SUR - 04 Local 3', 'Abrió: Operadora de apertura', 'Cerró: Operador de cierre']) {
      expect(text).toContain(value);
    }
    expect(text).not.toContain('responsable de cierre');
  });

  it('does not fabricate categories from 2x1/Maxy names or from partial rankings', async () => {
    const data = { ...fixture(), sales: { ...fixture().sales,
      leastSellers: [{ productId: 'burger', categoryName: 'Untrusted ranking category' }],
    } };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('ProductoCant.Importe');
    expect(text).not.toContain('Categor\u00eda');
    expect(text).not.toContain('Untrusted ranking category');
    expect(text).not.toContain('Sencillas');
    expect(text).not.toContain('Combos familiares');
  });

  it('prints only actual category names supplied on byProduct without classifying by name', async () => {
    const data = fixture();
    data.sales.byProduct = data.sales.byProduct.map((product, index) => ({
      ...product, categoryName: index === 2 ? 'Aguas del catalogo' : 'Especiales del catalogo',
    }));
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Categor\u00eda');
    expect(text).toContain('Aguas del catalogo');
    expect(text).toContain('Especiales del catalogo');
    expect(text).not.toContain('Categor\u00edas no disponibles');
    expect(text).not.toContain('Bebidas');
  });

  it('preserves cents and a real zero without showing missing counts/difference as a balanced till', async () => {
    const data = fixture();
    data.cash.physical!.countedPhysicalCash = null;
    data.cash.physical!.cashDifference = null;
    data.cash.actualAmount = 0;
    data.cash.difference = 0;
    data.sales.manualCharges = { total: 0.35 };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Sin conteo');
    expect(text).toContain('Pendiente de conteo');
    expect(text).toContain('$\u00a00,35');
    expect(text).not.toContain('Cuadre exacto');
    data.cash.physical!.countedPhysicalCash = 0;
    data.cash.physical!.cashDifference = -61000;
    const zeroText = pdfText(await renderCashCloseReportPdf(data));
    expect(zeroText).not.toContain('Sin conteo');
    expect(zeroText).toContain('-$\u00a061.000');
  });

  it('accepts historical snapshots without physical/reconciliation/adjustment extensions', async () => {
    const data = fixture();
    delete data.cash.physical;
    delete data.cash.reconciliation;
    delete data.sales.adjustments;
    delete data.sales.manualCharges;
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Efectivo esperado$\u00a061.000');
    expect(text).toContain('Efectivo contado$\u00a060.000');
    expect(text).not.toContain('Recargos manuales');
    expect(text).not.toContain('Descuentos registrados');
    expect(text).not.toContain('NaN');
  });

  it('prints nonzero manual cash movements separately without recalculating authoritative totals', async () => {
    const data = fixture();
    data.cash.reconciliation = { manualCash: { otherIncome: 1234, otherExpense: 567, adjustment: -89 } };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Otros ingresos en efectivo$\u00a01.234');
    expect(text).toContain('Otros egresos en efectivo$\u00a0567');
    expect(text).toContain('Ajustes de caja-$\u00a089');
    expect(text).toContain('Efectivo esperado$\u00a061.000');
  });

  it('prints the supplied delivery fee once without adding it to authoritative revenue or cash', async () => {
    const data = { ...fixture(),
      cash: {
        openingAmount: 0, expectedAmount: 41000, actualAmount: 41000, difference: 0,
        totalRevenue: 41000, totalExpenses: 0, operationalResult: 41000,
        reconciliation: { manualCash: { otherIncome: 0, otherExpense: 0, adjustment: 0 }, delivery: { totalFee: 6000 } },
      },
      sales: { total: 41000, count: 1, itemsSold: 1,
        byProduct: [{ productName: 'Producto real del catalogo', quantity: 1, total: 35000 }],
        byPaymentMethod: [{ paymentMethod: 'Efectivo', total: 41000 }],
      },
    };
    const before = JSON.stringify(data);
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Tarifa de domicilios$\u00a06.000');
    expect(text.match(/Tarifa de domicilios/g)).toHaveLength(1);
    expect(text).toContain('Total recaudado$\u00a041.000');
    expect(text).toContain('Efectivo esperado$\u00a041.000');
    expect(text).toContain('Resultado operativo$\u00a041.000');
    expect(text).toContain('Producto real del catalogo1$\u00a035.000');
    expect(text).not.toContain('47.000');
    expect(JSON.stringify(data)).toBe(before);
  });

  it.each([0, 0.35])('preserves the supplied delivery fee %s, including zero and cents', async totalFee => {
    const data = { ...fixture(), cash: { ...fixture().cash,
      reconciliation: { ...fixture().cash.reconciliation, delivery: { totalFee } },
    } };
    const text = pdfText(await renderCashCloseReportPdf(data));
    const amount = totalFee === 0 ? '$\u00a00' : '$\u00a00,35';
    expect(text).toContain(`Tarifa de domicilios${amount}`);
    expect(text).toContain('Total recaudado$\u00a073.000');
  });

  it.each([undefined, NaN, Infinity])('omits an unavailable or nonfinite delivery fee %s', async totalFee => {
    const data = { ...fixture(), cash: { ...fixture().cash,
      reconciliation: { ...fixture().cash.reconciliation,
        ...(totalFee === undefined ? {} : { delivery: { totalFee } }),
      },
    } };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).not.toContain('Tarifa de domicilios');
    expect(text).not.toMatch(/NaN|Infinity/);
  });

  it('preserves explicit confidential closing notes rather than claiming a PII-free export', async () => {
    const data = { ...fixture(), observations: 'Contacto sintetico operativo privacy-probe@example.invalid' };
    expect(pdfText(await renderCashCloseReportPdf(data))).toContain(data.observations);
  });

  it('handles empty sales, invalid monetary values and invalid optional formatting settings', async () => {
    const data = fixture();
    data.sales.byProduct = [];
    data.sales.byPaymentMethod = [];
    data.cash.totalRevenue = NaN;
    data.cash.totalExpenses = Infinity;
    data.settings = { timezone: 'invalid-timezone' };
    data.business.currency = 'invalid-currency';
    data.observations = '';
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Sin ventas registradas');
    expect(text).toContain('Total recaudadoNo disponible');
    expect(text).toContain('Total egresosNo disponible');
    expect(text).toContain('Sin observaciones.');
    expect(text).not.toMatch(/NaN|Infinity|Categor\u00edas no disponibles|redistribuci\u00f3n/);
  });

  it('does not render hidden costs, operational PII, suppliers or raw logo URLs from a full payload', async () => {
    const data = { ...fixture(), business: { ...fixture().business, phone: '3146465414', logoUrl: 'https://invalid.test/private-logo' },
      journey: { ...fixture().journey, responsibleUser: 'operator-marker' },
      metrics: { costOfSales: 12345678, grossProfit: 87654321, netProfit: 7777777 },
      sales: { ...fixture().sales, byDelivery: [{ customerName: 'customer-marker', reference: 'address-marker' }],
        details: [{ customerName: 'details-marker' }],
        byProduct: fixture().sales.byProduct.map(product => ({ ...product, cost: 22222222 })),
      },
      replenishment: { lowStock: [], groupedBySupplier: [{ supplierName: 'supplier-marker', supplierPhone: 'supplier-contact-marker' }] },
    };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).not.toMatch(/marker|12345678|87654321|7777777|22222222|private-logo|Utilidad|Margen|Proveedor|WhatsApp/);
  });

  it('embeds caller-provided trusted logo bytes and uses the existing UI brand palette', async () => {
    const logo = readFileSync(join(__dirname, '../../assets/brand-logo.png'));
    const pdf = await renderCashCloseReportPdf(fixture(), { logo });
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    expect(streams(pdf).some(stream => stream.includes('42 40 96 96 re'))).toBe(true);
    expect(streams(pdf).some(stream => /36 [\d.]+ 523\.28 24 re/.test(stream))).toBe(true);
    const fills = streams(pdf).flatMap(stream => [...stream.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) scn/g)]
      .map(match => match.slice(1).map(Number)));
    expect(fills.some(rgb => rgb.every((value, index) => Math.abs(value - [1, 159 / 255, 28 / 255][index]!) < 0.00001))).toBe(true);
    expect(fills.some(rgb => rgb.every(value => Math.abs(value - 11 / 255) < 0.00001))).toBe(true);
    expect(pdfText(await renderCashCloseReportPdf(fixture(), { logo: Buffer.from('invalid image') })))
      .toContain('CIERRE DE CAJA');
  });

  it('shows only finite supplied stock alerts, never forecasts, suppliers or reorder suggestions', async () => {
    const data = { ...fixture(), replenishment: {
      outOfStock: [{ ingredientName: 'Insumo agotado', currentStock: 0, stockMin: 3, unit: 'kg', suggestedReorderLabel: 'forecast-marker' }],
      productOutOfStock: [{ productName: 'Producto agotado', currentStock: -1, stockMin: 2, unit: 'und' }],
      criticalStock: [{ ingredientName: 'Insumo bajo', currentStock: 1, stockMin: 3, unit: 'kg' }],
      productLowStock: [{ productName: 'Producto bajo', currentStock: 2, stockMin: 3, unit: 'und' }],
      lowStock: [
        { ingredientName: 'invalid-stock-marker', currentStock: NaN, stockMin: 3 },
        { ingredientName: 'missing-threshold-marker', currentStock: 2, stockMin: null },
        { ingredientName: 'healthy-marker', currentStock: 20, stockMin: 3 },
      ],
    } };
    const text = pdfText(await renderCashCloseReportPdf(data));
    expect(text).toContain('Stock registrado');
    for (const value of ['Insumo agotado', 'Producto agotado', 'Insumo bajo', 'Producto bajo', 'Agotado', 'Pr\u00f3ximo al m\u00ednimo']) {
      expect(text).toContain(value);
    }
    expect(text).not.toMatch(/marker|Pedido sugerido|Proveedor|Pron\u00f3stico/);
    expect(text.indexOf('Observaciones de cierre')).toBeGreaterThan(text.indexOf('Producto bajo'));
  });

  it('omits stock when absent or unusable rather than declaring no shortages', async () => {
    expect(pdfText(await renderCashCloseReportPdf(fixture()))).not.toContain('Stock registrado');
    const data = { ...fixture(), replenishment: { productLowStock: [{ productName: 'Invalid', currentStock: Infinity, stockMin: 3 }] } };
    expect(pdfText(await renderCashCloseReportPdf(data))).not.toContain('Stock registrado');
  });

  it('paginates all products beyond top-ten with repeated headers, A4 bounds and final observations', async () => {
    const data = fixture();
    data.sales.byProduct = Array.from({ length: 100 }, (_, index) => ({
      productId: `product-${index}`, productName: `Producto ${index + 1} ${'descripcion extensa '.repeat(8)}`,
      quantity: 1, total: 1000,
    }));
    const pdf = await renderCashCloseReportPdf(data);
    const text = pdfText(pdf);
    expect(pages(pdf).length).toBeGreaterThan(2);
    expect(text.includes('Producto 100')).toBe(true);
    expect(text.match(/ProductoCant\.Importe/g)!.length).toBeGreaterThan(1);
    expect(text.indexOf('Nota final de cierre sintetica.')).toBeGreaterThan(text.indexOf('Producto 100'));
    expect(text).toContain(`de ${pages(pdf).length}`);
    assertA4Bounds(pdf);
  });

  it('splits a single oversized product/observation without losing text or overflowing pages', async () => {
    const data = fixture();
    data.sales.byProduct = [{ productId: 'long', productName: `${'Palabra '.repeat(1500)}FINPRODUCTO`, quantity: 1, total: 0.25 }];
    data.observations = `${'NotaLarga '.repeat(2000)}FINOBSERVACIONES`;
    const pdf = await renderCashCloseReportPdf(data);
    const text = pdfText(pdf);
    expect(text.includes('FINPRODUCTO')).toBe(true);
    expect(text.includes('FINOBSERVACIONES')).toBe(true);
    expect(text.includes('$\u00a00,25')).toBe(true);
    expect(text.match(/Palabra/g)).toHaveLength(1500);
    expect(text.match(/NotaLarga/g)).toHaveLength(2000);
    expect(pages(pdf).length).toBeGreaterThan(3);
    assertA4Bounds(pdf);
  });
});
