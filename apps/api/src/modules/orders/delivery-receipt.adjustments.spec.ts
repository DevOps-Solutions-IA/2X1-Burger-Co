import { inflateSync } from 'node:zlib';
import { renderDeliveryReceiptPdf, type DeliveryReceiptRenderData } from './delivery-receipt.renderer';

function pdfText(pdf: Buffer) {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .flatMap((match) => {
      try {
        const stream = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
        return [...stream.matchAll(/<([0-9a-f]+)>/gi)].map((part) => Buffer.from(part[1]!, 'hex').toString('latin1'));
      } catch {
        return [];
      }
    }).join('');
}

describe('Delivery receipt financial adjustments (pure renderer)', () => {
  const base: DeliveryReceiptRenderData = {
    businessName: 'Synthetic receipt', updated: true, orderNumber: 'TEST-1', version: 2,
    generatedAt: new Date('2026-11-01T18:00:00Z'),
    items: [{ name: 'Product', quantity: 1, unitPrice: 35000, totalPrice: 35000 }],
    itemsSubtotal: 35000, deliveryFee: 6000, total: 68000,
  };

  it('prints charge separately while preserving products, frozen fee, final total and version', async () => {
    const data = { ...base, manualCharge: 27000 };
    const pdf = await renderDeliveryReceiptPdf(data);
    const text = pdfText(pdf);
    expect(text).toContain('Subtotal productos$\u00a035.000');
    expect(text).toContain('Tarifa de domicilio$\u00a06.000');
    expect(text).toContain('Recargo manual$\u00a027.000');
    expect(text).toContain('TOTAL A PAGAR$\u00a068.000');
    expect(text).toContain('VERSIÓN 2');
    expect(text).toContain('VIGENTE');
    expect(text).toContain('Esta cuenta reemplaza las versiones anteriores del pedido.');
    expect((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? [])).toHaveLength(1);
    expect(base.items[0]!.unitPrice).toBe(35000);
  });

  it('prints discount separately and never subtracts it a second time from total', async () => {
    const data = { ...base, discount: 8000, total: 33000 };
    const text = pdfText(await renderDeliveryReceiptPdf(data));
    expect(text).toContain('Descuento-$\u00a08.000');
    expect(text).toContain('TOTAL A PAGAR$\u00a033.000');
    expect(text).not.toContain('$\u00a025.000');
    expect(text).not.toContain('Recargo manual');
  });

  it('leaves optional legacy and explicit zero adjustments invisible', async () => {
    for (const data of [base, { ...base, manualCharge: 0, discount: 0 }]) {
      const text = pdfText(await renderDeliveryReceiptPdf(data));
      expect(text).not.toContain('Recargo manual');
      expect(text).not.toContain('Descuento');
      expect(text).toContain('Tarifa de domicilio$\u00a06.000');
    }
  });

  it('retains monetary cents on products, frozen fee, charge, discount and final total', async () => {
    const text = pdfText(await renderDeliveryReceiptPdf({
      ...base,
      items: [{ name: 'Product', quantity: 2, unitPrice: 17500.05, totalPrice: 35000.1 }],
      itemsSubtotal: 35000.1, deliveryFee: 6000.15, manualCharge: 0.25, discount: 0.1, total: 41000.4,
    }));
    expect(text).toContain('$\u00a017.500,05 c/u');
    expect(text).toContain('Subtotal productos$\u00a035.000,1');
    expect(text).toContain('Tarifa de domicilio$\u00a06.000,15');
    expect(text).toContain('Recargo manual$\u00a00,25');
    expect(text).toContain('Descuento-$\u00a00,1');
    expect(text).toContain('TOTAL A PAGAR$\u00a041.000,4');
  });
});
