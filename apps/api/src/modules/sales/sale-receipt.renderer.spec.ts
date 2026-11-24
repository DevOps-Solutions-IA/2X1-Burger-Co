import { inflateSync } from 'node:zlib';
import * as renderer from '../orders/delivery-receipt.renderer';

function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .flatMap(match => {
      try {
        const stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
        return [...stream.matchAll(/<([0-9a-f]+)>/gi)].map(part => Buffer.from(part[1]!, 'hex').toString('latin1'));
      } catch { return []; }
    }).join('');
}

describe('SOFIA thermal identity reused by sale receipts', () => {
  const sale: renderer.SaleReceiptRenderData = {
    businessName: 'Synthetic business', businessAddress: 'Verified business address',
    businessPhone: 'controlled-contact', businessTaxId: 'verified-tax-identity', businessEmail: 'receipts@example.invalid',
    documentNumber: 'POS-001', channelLabel: 'Mostrador', saleStatus: 'PAID',
    generatedAt: new Date('2026-11-04T17:00:00Z'),
    items: [{ name: 'Original product', quantity: 1, unitPrice: 35000, totalPrice: 35000 }],
    itemsSubtotal: 35000, deliveryFee: 0, manualCharge: 33000, discount: 0,
    total: 68000, baseSubtotal: 68000, basis: 'ITEMS',
    payments: [{ name: 'Efectivo', amount: 68000, receivedAmount: 70000, changeAmount: 2000 }],
  };
  const render = (data = sale) => renderer.renderSaleReceiptPdf(data);

  it('orders operational identity before customer and purchase details', async () => {
    const text = pdfText(await render({ ...sale, referenceLabel: 'Mesa 4', customerName: 'Cliente de prueba',
      operator: { label: 'Cajero', name: 'Operador de prueba' } }));
    const labels = ['Comprobante', 'Estado', 'Canal', 'Fecha', 'Cajero', 'Referencia', 'Cliente', 'DETALLE'];
    for (let index = 1; index < labels.length; index++) {
      expect(text.indexOf(labels[index]!)).toBeGreaterThan(text.indexOf(labels[index - 1]!));
    }
  });

  it('omits internal notes and modifiers only from the document and preserves canonical reference', async () => {
    const data = { ...sale, referenceLabel: 'Mesa 4', notes: 'Reapertura por incidencia interna',
      items: [{ ...sale.items[0]!, notes: 'Sin cebolla; modificador interno' }] };
    const before = structuredClone(data);
    const text = pdfText(await render(data));
    expect(text).not.toContain(data.notes);
    expect(text).not.toContain('Sin cebolla');
    expect(text).not.toContain('modificador interno');
    expect(text).toContain('ReferenciaMesa 4');
    expect(text).toContain('Original product');
    expect(data).toEqual(before);
  });

  it('keeps delivery version, current state, address and mandatory notices while omitting internal notes', async () => {
    const data: renderer.DeliveryReceiptRenderData = { ...sale, orderNumber: 'DOM-TEST',
      updated: true, version: 3, deliveryReference: 'Direccion de entrega',
      notes: 'Restaurada desde venta: incidencia interna',
      items: [{ ...sale.items[0]!, notes: 'Sin cebolla' }] };
    const before = structuredClone(data);
    const text = pdfText(await renderer.renderDeliveryReceiptPdf(data));
    expect(text).not.toContain(data.notes);
    expect(text).not.toContain('Sin cebolla');
    expect(text).toContain('VERSIÓN 3');
    expect(text).toContain('VIGENTE');
    expect(text).toContain('Direccion de entrega');
    expect(text).toContain('La tarifa de domicilio');
    expect(text).toContain('únicamente para facilitar la entrega');
    expect(text).toContain('reemplaza las versiones anteriores');
    expect(data).toEqual(before);
  });

  it('prints the serving staff in the first receipt block, before products and totals', async () => {
    const text = pdfText(await render({ ...sale, operator: { label: 'Mesero', name: 'Staff identity' } }));
    expect(text).toContain('MeseroStaff identity');
    expect(text.indexOf('MeseroStaff identity')).toBeLessThan(text.indexOf('DETALLE'));
    expect(text.indexOf('MeseroStaff identity')).toBeGreaterThan(text.indexOf('Comprobante'));
    expect(text).toContain('TOTAL$\u00a068.000');
  });

  it('sanitizes staff metadata and omits absent staff instead of fabricating attribution', async () => {
    const text = pdfText(await render({ ...sale, operator: { label: 'Cajero', name: 'Staff\n\u0000\ud83d\ude00 Person' } }));
    expect(text).toContain('CajeroStaff Person');
    expect(text).not.toContain('\u0000');
    const missing = pdfText(await render());
    expect(missing).not.toContain('Cajero');
    expect(missing).not.toContain('Mesero');
  });

  it('uses the real logo, single continuous page and separate persisted charge', async () => {
    const pdf = await render();
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
    const text = pdfText(pdf);
    expect(text).toContain('COMPROBANTE OPERATIVO POS');
    expect(text).toContain('Subtotal productos$\u00a035.000');
    expect(text).toContain('Recargo manual$\u00a033.000');
    expect(text).toContain('TOTAL$\u00a068.000');
    expect(text).toContain('Recibido$\u00a070.000');
    expect(text).toContain('Cambio$\u00a02.000');
    expect(text).not.toContain('TOTAL A PAGAR');
    expect(text).not.toContain('CUENTA DE DOMICILIO');
    expect(text).not.toContain('VERSIÓN');
    expect(text.indexOf('NIT: verified-tax-identity')).toBeGreaterThan(text.indexOf('TOTAL'));
    expect(text.indexOf('receipts@example.invalid')).toBeGreaterThan(text.indexOf('TOTAL'));
    expect(text.indexOf('Verified business address')).toBeGreaterThan(text.indexOf('TOTAL'));
    expect(text.indexOf('Domicilios: controlled-contact')).toBeGreaterThan(text.indexOf('TOTAL'));
  });

  it('never presents a reversed receipt as a paid/completed sale', async () => {
    const text = pdfText(await render({ ...sale, saleStatus: 'CANCELLED' }));
    expect(text).toContain('ANULADO');
    expect(text).not.toContain('Venta registrada');
  });

  it.each(['PENDING', 'REFUNDED'] as const)('does not print %s as registered payment', async status => {
    const text = pdfText(await render({ ...sale, saleStatus: status }));
    expect(text).toContain(status === 'PENDING' ? 'PENDIENTE' : 'REEMBOLSADO');
    expect(text).not.toContain('Venta registrada');
  });

  it('supports long product names and notes without page breaks or losing the footer', async () => {
    const pdf = await render({ ...sale, items: Array.from({ length: 24 }, () => ({
      name: 'Producto con nombre extenso y varias opciones para verificar la impresion',
      quantity: 2, unitPrice: 1000, totalPrice: 2000,
    })) });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
    expect(pdfText(pdf)).toContain('Domicilios: controlled-contact');
    const box = pdf.toString('latin1').match(/\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/);
    expect(box).not.toBeNull();
    for (const match of pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      let stream: string;
      try { stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1'); } catch { continue; }
      for (const position of stream.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/g)) {
        expect(Number(position[1])).toBeGreaterThanOrEqual(0);
        expect(Number(position[1])).toBeLessThan(Number(box![1]));
        expect(Number(position[2])).toBeGreaterThanOrEqual(0);
        expect(Number(position[2])).toBeLessThan(Number(box![2]));
      }
    }
  });

  it.each([58, 80] as const)('uses the configured %s mm paper without changing totals or logo identity', async paperWidthMm => {
    const pdf = await render({ ...sale, paperWidthMm });
    const match = pdf.toString('latin1').match(/\/MediaBox\s*\[0 0 ([\d.]+)/);
    expect(Number(match?.[1])).toBeCloseTo(paperWidthMm * 2.83465, 3);
    expect(pdfText(pdf)).toContain('TOTAL$\u00a068.000');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
  });

  it.each([58, 80] as const)('measures beyond 4000 points without pagination on %s mm continuous paper', async paperWidthMm => {
    const pdf = await render({ ...sale, paperWidthMm, items: Array.from({ length: 120 }, (_, index) => ({
      name: `Linea ${index + 1} con descripcion extensa y multiples opciones de preparacion`,
      quantity: 2, unitPrice: 1000, totalPrice: 2000,
    })) });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
    expect(pdfText(pdf)).toContain('Linea 120');
    expect(pdfText(pdf)).toContain('Domicilios: controlled-contact');
  });
});
