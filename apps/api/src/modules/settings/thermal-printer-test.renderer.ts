import PDFDocument from 'pdfkit';
import { sanitizeForReceipt } from '../orders/delivery-receipt.renderer';
import type { resolveReceiptBusinessProfile } from '../orders/receipt-business-profile';
import type { ThermalPrinterSettings } from './thermal-printer-settings';

export type ThermalPrinterTestRenderData = {
  businessProfile: ReturnType<typeof resolveReceiptBusinessProfile>;
  settings: ThermalPrinterSettings;
  logoBuffer?: Buffer | null;
};

/** Pure PDF generation: no settings reads, printer I/O, QR, sales or operational side effects. */
export async function renderThermalPrinterTestPdf(data: ThermalPrinterTestRenderData): Promise<Buffer> {
  const width = data.settings.paperWidthMm * 72 / 25.4;
  const margin = 11;
  const contentWidth = width - margin * 2;
  const profile = data.businessProfile;
  const lines = [
    { text: profile.name, size: 11, bold: true },
    { text: 'PRUEBA DE IMPRESION', size: 10, bold: true },
    { text: 'Sin venta ni movimiento de caja', size: 8 },
    { text: `${data.settings.paperWidthMm} mm / browser`, size: 8 },
    { text: 'DRIVER_NOT_VERIFIED', size: 8 },
    { text: `NIT: ${profile.taxId}`, size: 8 },
    { text: profile.email, size: 8 },
    { text: profile.address, size: 8 },
    { text: `Tel: ${profile.phone}`, size: 8 },
  ].map(line => ({ ...line, text: sanitizeForReceipt(line.text) }));
  const logoSize = data.logoBuffer ? Math.min(85, contentWidth) : 0;
  const startY = margin + (logoSize ? logoSize + 10 : 0);
  const measure = new PDFDocument({ size: [width, 4000], margin });
  const heights = lines.map(line => measure.font(line.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(line.size)
    .heightOfString(line.text, { width: contentWidth, align: 'center' }));
  measure.end();
  const height = Math.max(280, startY + heights.reduce((sum, value) => sum + value + 8, 0) + margin);
  const doc = new PDFDocument({ size: [width, height], margin });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.fillColor('#000000');
  if (data.logoBuffer) {
    doc.image(data.logoBuffer, (width - logoSize) / 2, margin, { fit: [logoSize, logoSize], align: 'center' });
  }
  let y = startY;
  lines.forEach((line, index) => {
    doc.font(line.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(line.size)
      .text(line.text, margin, y, { width: contentWidth, align: 'center' });
    y += heights[index]! + 8;
  });
  doc.end();
  return result;
}
