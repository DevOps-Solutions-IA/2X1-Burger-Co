import { inflateSync } from 'node:zlib';
import { loadBrandLogo } from '../orders/delivery-receipt.renderer';
import { resolveReceiptBusinessProfile } from '../orders/receipt-business-profile';
import { renderThermalPrinterTestPdf } from './thermal-printer-test.renderer';

function contentStreams(pdf: Buffer): string[] {
  return [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(match => {
    try { return [inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1')]; }
    catch { return []; }
  });
}

function pdfText(pdf: Buffer): string {
  return contentStreams(pdf).flatMap(stream => [...stream.matchAll(/<([0-9a-f]+)>/gi)]
    .map(part => Buffer.from(part[1]!, 'hex').toString('latin1'))).join('');
}

describe('thermal printer test PDF (no operational receipt)', () => {
  it.each([58, 80] as const)('renders a single black %s mm sheet with the existing logo and public owner contact', async paperWidthMm => {
    const profile = resolveReceiptBusinessProfile({});
    const pdf = await renderThermalPrinterTestPdf({
      businessProfile: profile,
      settings: { enabled: true, paperWidthMm, mode: 'browser' },
      logoBuffer: loadBrandLogo(),
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
    const width = Number(pdf.toString('latin1').match(/\/MediaBox \[0 0 ([\d.]+)/)?.[1]);
    expect(width).toBeCloseTo(paperWidthMm * 72 / 25.4, 3);
    const text = pdfText(pdf);
    expect(text).toContain('PRUEBA DE IMPRESION');
    expect(text).toContain('Sin venta ni movimiento de caja');
    for (const value of Object.values(profile)) expect(text).toContain(value);
    expect(text).toContain('DRIVER_NOT_VERIFIED');
    expect(text).not.toMatch(/TOTAL|SUBTOTAL|PAGO|\$|\bCOP\b|QR|https?:|PASS|CONECTADA/i);
    const drawing = contentStreams(pdf).filter(stream => stream.includes('BT')).join('');
    expect(drawing).toContain('0 0 0 scn');
  });

  it('handles a missing logo and long public contact without losing content or adding pages', async () => {
    const profile = { name: 'Long business '.repeat(12), address: 'Address '.repeat(30), phone: 'contact', taxId: 'test-id', email: 'office@example.invalid' };
    const pdf = await renderThermalPrinterTestPdf({
      businessProfile: profile, settings: { enabled: false, paperWidthMm: 58, mode: 'browser' }, logoBuffer: null,
    });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
    expect(pdfText(pdf)).toContain('office@example.invalid');
    expect(pdfText(pdf)).toContain('Sin venta ni movimiento de caja');
  });
});
