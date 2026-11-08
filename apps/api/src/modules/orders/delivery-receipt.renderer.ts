import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import type { SaleStatus } from '@prisma/client';
import type { ReceiptOperator } from './receipt-operator';

/**
 * Renderer puro de la cuenta de domicilio (térmica 58 mm, impresión negra).
 * No consulta base de datos: recibe datos planos y devuelve el PDF como Buffer.
 * Esto permite generar muestras e inspecciones visuales sin tocar órdenes reales.
 */

export type DeliveryReceiptItem = {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  notes?: string | null;
};

export type DeliveryReceiptRenderData = {
  businessName: string;
  businessAddress?: string | null;
  businessPhone?: string | null;
  businessTaxId?: string | null;
  businessEmail?: string | null;
  paperWidthMm?: 58 | 80;
  receiptFooter?: string | null;
  operator?: ReceiptOperator | null;
  updated: boolean;
  orderNumber: string;
  version: number;
  generatedAt: Date;
  customerName?: string | null;
  deliveryReference?: string | null;
  notes?: string | null;
  paymentMethodLabel?: string | null;
  paymentTarget?: string | null;
  items: DeliveryReceiptItem[];
  itemsSubtotal: number;
  deliveryFee: number;
  manualCharge?: number;
  discount?: number;
  total: number;
  qrBuffer?: Buffer | null;
  logoBuffer?: Buffer | null;
};

export type SaleReceiptRenderData = Omit<DeliveryReceiptRenderData,
  'updated' | 'orderNumber' | 'version' | 'paymentMethodLabel' | 'paymentTarget'> & {
  documentNumber: string;
  channelLabel: string;
  referenceLabel?: string | null;
  customerPhone?: string | null;
  saleStatus: SaleStatus;
  basis: 'ITEMS' | 'LEGACY_BASE' | 'RECORDED_REVIEW';
  baseSubtotal: number;
  referenceProductsSubtotal?: number;
  payments: Array<{ name: string; amount: number; receivedAmount?: number | null; changeAmount?: number | null }>;
};

const PAGE_WIDTH = 58 * 2.83465; // 58 mm térmico
const MARGIN = 11;
const BLACK = '#000000';
const PLACEHOLDER_BUSINESS_ADDRESSES = new Set(['bogota, colombia', 'bogotá, colombia']);
const PLACEHOLDER_BUSINESS_PHONE_DIGITS = new Set(['573000000000', '3000000000']);
const BRAND_LOGO_FILE_NAME = 'brand-logo.png';
const MAX_BRAND_LOGO_BYTES = 2 * 1024 * 1024;

/* Helvetica usa WinAnsi: cualquier carácter fuera del set (emoji, símbolos
   exóticos) rompería o ensuciaría la impresión. Se eliminan de forma segura. */
const WIN_ANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160,
  0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

export function sanitizeForReceipt(value: string | null | undefined): string {
  if (!value) return '';
  let result = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRAS.has(code)) {
      result += char;
    }
  }
  return result.replace(/\s+/g, ' ').trim();
}

export function normalizeReceiptBusinessAddress(value: string | null | undefined): string {
  const normalized = sanitizeForReceipt(value);
  return PLACEHOLDER_BUSINESS_ADDRESSES.has(normalized.toLocaleLowerCase('es-CO')) ? '' : normalized;
}

export function normalizeReceiptBusinessPhone(value: string | null | undefined): string {
  const normalized = sanitizeForReceipt(value);
  const digits = normalized.replace(/\D/g, '');
  return PLACEHOLDER_BUSINESS_PHONE_DIGITS.has(digits) ? '' : normalized;
}

function formatCop(value: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(value);
}

let cachedLogo: Buffer | null | undefined;

export function loadBrandLogo(): Buffer | null {
  if (cachedLogo !== undefined) return cachedLogo;
  const candidates = [
    path.join(__dirname, '../../assets/brand-logo.png'),
    path.join(__dirname, '../../../src/assets/brand-logo.png'),
  ];
  for (const candidate of candidates) {
    const logo = readBrandLogoCandidate(candidate);
    if (logo) {
      cachedLogo = logo;
      return cachedLogo;
    }
  }
  cachedLogo = null;
  return cachedLogo;
}

function readBrandLogoCandidate(candidate: string): Buffer | null {
  const resolved = path.resolve(candidate);
  if (path.basename(resolved) !== BRAND_LOGO_FILE_NAME) return null;

  let descriptor: number;
  try {
    // Candidates are internal, filename-restricted assets; O_NOFOLLOW rejects substituted symlinks.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    descriptor = openSync(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }

  try {
    const stats = fstatSync(descriptor);
    if (!stats.isFile() || stats.size > MAX_BRAND_LOGO_BYTES) return null;
    // The descriptor is the bounded regular asset validated immediately above.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function isMissingFileError(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) return false;
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

export async function renderDeliveryReceiptPdf(data: DeliveryReceiptRenderData): Promise<Buffer> {
  return renderReceiptPdf(data);
}

export async function renderSaleReceiptPdf(sale: SaleReceiptRenderData): Promise<Buffer> {
  return renderReceiptPdf({ ...sale, orderNumber: sale.documentNumber, version: 0, updated: false }, sale);
}

async function renderReceiptPdf(data: DeliveryReceiptRenderData, sale?: SaleReceiptRenderData): Promise<Buffer> {
  const pageWidth = data.paperWidthMm === 80 ? 80 * 2.83465 : PAGE_WIDTH;
  /* Página única alta: el papel térmico es continuo, no debe haber saltos. */
  const measure = new PDFDocument({ size: [pageWidth, 4000], margin: MARGIN });
  // Measure text without drawing/paginating: native text() resets y at a page break.
  measure.text = ((text: string, xOrOptions?: number | PDFKit.Mixins.TextOptions,
    yOrOptions?: number | PDFKit.Mixins.TextOptions, options?: PDFKit.Mixins.TextOptions) => {
    const x = typeof xOrOptions === 'number' ? xOrOptions : measure.x;
    const y = typeof yOrOptions === 'number' ? yOrOptions : measure.y;
    const opts = typeof xOrOptions === 'object' ? xOrOptions
      : typeof yOrOptions === 'object' ? yOrOptions : options ?? {};
    measure.x = x;
    measure.y = y;
    const height = measure.heightOfString(text, opts);
    measure.y = opts.lineBreak === false ? y : y + height;
    if (opts.lineBreak === false) measure.x = x + measure.widthOfString(text, opts);
    return measure;
  }) as PDFKit.PDFDocument['text'];
  measure.resume();
  const estimatedHeight = layoutReceipt(measure, data, true, sale);
  measure.end();

  const document = new PDFDocument({
    size: [pageWidth, Math.max(360, estimatedHeight + 26)],
    margin: MARGIN,
  });
  const chunks: Buffer[] = [];
  document.on('data', (chunk) => chunks.push(chunk));
  layoutReceipt(document, data, false, sale);
  document.end();
  return await new Promise<Buffer>((resolve) => {
    document.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function layoutReceipt(doc: PDFKit.PDFDocument, data: DeliveryReceiptRenderData, measureOnly: boolean, sale?: SaleReceiptRenderData): number {
  const CONTENT_WIDTH = doc.page.width - MARGIN * 2;
  const logo = data.logoBuffer ?? loadBrandLogo();
  const businessAddress = normalizeReceiptBusinessAddress(data.businessAddress);
  const businessPhone = normalizeReceiptBusinessPhone(data.businessPhone);

  doc.fillColor(BLACK);

  /* ---- Logo + encabezado ---- */
  if (logo) {
    const logoSize = 82;
    if (!measureOnly) {
      doc.image(logo, MARGIN + (CONTENT_WIDTH - logoSize) / 2, doc.y, { fit: [logoSize, logoSize] });
    }
    doc.y += logoSize + 2;
  } else {
    doc.font('Helvetica-Bold').fontSize(13).text(sanitizeForReceipt(data.businessName).toUpperCase(), MARGIN, doc.y, {
      width: CONTENT_WIDTH,
      align: 'center',
    });
  }

  doc.font('Helvetica-Bold').fontSize(8.4).text(
    sale ? 'COMPROBANTE OPERATIVO POS' : data.updated ? 'CUENTA ACTUALIZADA DE DOMICILIO' : 'CUENTA DE DOMICILIO',
    MARGIN,
    doc.y + 1,
    { width: CONTENT_WIDTH, align: 'center', characterSpacing: 0.3 },
  );

  doc.moveDown(0.5);
  rule(doc, measureOnly);

  /* ---- Datos del pedido ---- */
  doc.moveDown(0.4);
  metaRow(doc, sale ? 'Comprobante' : 'Pedido', sanitizeForReceipt(data.orderNumber), true);
  if (sale) {
    metaRow(doc, 'Canal', sanitizeForReceipt(sale.channelLabel));
    metaRow(doc, 'Estado', ({ PAID: 'Venta registrada', PENDING: 'PENDIENTE',
      CANCELLED: 'ANULADO', REFUNDED: 'REEMBOLSADO' })[sale.saleStatus], true);
    if (sale.referenceLabel) metaRow(doc, 'Referencia', sanitizeForReceipt(sale.referenceLabel));
  } else {
    metaRow(doc, 'Versión', `VERSIÓN ${data.version}`, true);
    metaRow(doc, 'Estado', 'VIGENTE', true);
  }
  metaRow(doc, 'Fecha', formatDateTime(data.generatedAt));
  if (data.operator && sanitizeForReceipt(data.operator.name)) {
    metaRow(doc, data.operator.label, sanitizeForReceipt(data.operator.name));
  }
  if (data.customerName) metaRow(doc, 'Cliente', sanitizeForReceipt(data.customerName));
  if (sale?.customerPhone) metaRow(doc, 'Telefono', sanitizeForReceipt(sale.customerPhone));
  if (data.deliveryReference) metaRow(doc, 'Dirección', sanitizeForReceipt(data.deliveryReference));
  if (data.notes) metaRow(doc, 'Referencia', sanitizeForReceipt(data.notes));
  if (data.paymentMethodLabel) {
    metaRow(doc, 'Pago', sanitizeForReceipt(`${data.paymentMethodLabel}${data.paymentTarget ? ` ${data.paymentTarget}` : ''}`));
  }

  doc.moveDown(0.4);
  rule(doc, measureOnly);

  /* ---- Detalle de productos ---- */
  doc.moveDown(0.4);
  doc.font('Helvetica-Bold').fontSize(7).text('DETALLE', MARGIN, doc.y, {
    width: CONTENT_WIDTH,
    characterSpacing: 0.5,
  });
  doc.moveDown(0.25);

  for (const item of data.items) {
    const nameColumn = CONTENT_WIDTH * 0.66;
    const priceColumn = CONTENT_WIDTH * 0.34;
    const label = `${item.quantity} x ${sanitizeForReceipt(item.name) || 'Producto'}`;
    const rowY = doc.y;
    doc.font('Helvetica-Bold').fontSize(7.1);
    const nameHeight = doc.heightOfString(label, { width: nameColumn });
    doc.text(label, MARGIN, rowY, { width: nameColumn });
    doc.text(formatCop(item.totalPrice), MARGIN + nameColumn, rowY, { width: priceColumn, align: 'right' });
    doc.y = rowY + Math.max(nameHeight, 8);

    if (item.quantity > 1) {
      doc.font('Helvetica').fontSize(6.2).text(`${formatCop(item.unitPrice)} c/u`, MARGIN + 6, doc.y, {
        width: nameColumn - 6,
      });
    }
    if (item.notes) {
      doc.font('Helvetica').fontSize(6.2).text(`· ${sanitizeForReceipt(item.notes)}`, MARGIN + 6, doc.y, {
        width: CONTENT_WIDTH - 6,
      });
    }
    doc.moveDown(0.18);
  }

  doc.moveDown(0.3);
  rule(doc, measureOnly);

  /* ---- Totales ---- */
  const manualCharge = data.manualCharge ?? 0;
  const discount = data.discount ?? 0;
  doc.moveDown(0.4);
  metaRow(doc, sale && sale.basis !== 'ITEMS' ? 'Subtotal base registrado' : 'Subtotal productos',
    formatCop(sale?.referenceProductsSubtotal ?? data.itemsSubtotal));
  if (!sale || data.deliveryFee > 0) metaRow(doc, 'Tarifa de domicilio', formatCop(data.deliveryFee));
  if (manualCharge > 0) metaRow(doc, 'Recargo manual', formatCop(manualCharge));
  if (discount > 0) metaRow(doc, 'Descuento', formatCop(-discount));
  if (sale?.basis === 'LEGACY_BASE') {
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(6.3).text('El descuento ya esta incluido en los precios del detalle.', MARGIN, doc.y, { width: CONTENT_WIDTH });
  }
  if (sale?.basis === 'RECORDED_REVIEW') {
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(6.3).text('Importes registrados: diferencia con el detalle pendiente de revision.', MARGIN, doc.y, { width: CONTENT_WIDTH });
  }

  doc.moveDown(0.3);
  rule(doc, measureOnly, 1.4);
  doc.moveDown(0.35);

  const totalY = doc.y;
  doc.font('Helvetica-Bold').fontSize(8.8);
  doc.text(sale ? 'TOTAL' : 'TOTAL A PAGAR', MARGIN, totalY + 1, { width: CONTENT_WIDTH * 0.56, lineBreak: false });
  doc.fontSize(10.2).text(formatCop(data.total), MARGIN + CONTENT_WIDTH * 0.56, totalY, {
    width: CONTENT_WIDTH * 0.44,
    align: 'right',
    lineBreak: false,
  });
  doc.y = totalY + 13;
  rule(doc, measureOnly, 1.4);

  /* ---- Notas logísticas ---- */
  if (sale) {
    doc.moveDown(0.4);
    doc.font('Helvetica-Bold').fontSize(7).text('PAGOS', MARGIN, doc.y, { width: CONTENT_WIDTH });
    for (const payment of sale.payments) {
      metaRow(doc, sanitizeForReceipt(payment.name), formatCop(payment.amount));
      if (payment.receivedAmount != null && payment.receivedAmount !== payment.amount) {
        metaRow(doc, 'Recibido', formatCop(payment.receivedAmount));
      }
      if (payment.changeAmount != null && payment.changeAmount > 0) metaRow(doc, 'Cambio', formatCop(payment.changeAmount));
    }
  } else {
  doc.moveDown(0.5);
  doc.font('Helvetica').fontSize(6.3).text(
    'La tarifa de domicilio corresponde al valor calculado por el sistema para esta orden.',
    MARGIN,
    doc.y,
    { width: CONTENT_WIDTH, align: 'center' },
  );
  doc.moveDown(0.2);
  doc.text('La ubicación compartida se utiliza únicamente para facilitar la entrega.', MARGIN, doc.y, {
    width: CONTENT_WIDTH,
    align: 'center',
  });

  if (data.updated) {
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(6.5).text(
      'Esta cuenta reemplaza las versiones anteriores del pedido.',
      MARGIN,
      doc.y,
      { width: CONTENT_WIDTH, align: 'center' },
    );
  }
  }

  /* ---- QR de contacto ---- */
  if (data.qrBuffer) {
    doc.moveDown(0.55);
    doc.font('Helvetica').fontSize(6.3).text('Escanea para escribir al WhatsApp del negocio', MARGIN, doc.y, {
      width: CONTENT_WIDTH,
      align: 'center',
    });
    const qrSize = 66;
    doc.moveDown(0.25);
    if (!measureOnly) {
      doc.image(data.qrBuffer, MARGIN + (CONTENT_WIDTH - qrSize) / 2, doc.y, { fit: [qrSize, qrSize] });
    }
    doc.y += qrSize + 4;
  }

  /* ---- Pie ---- */
  doc.moveDown(0.35);
  doc.font('Helvetica').fontSize(6.3).text(sanitizeForReceipt(data.receiptFooter) || 'Gracias por tu pedido', MARGIN, doc.y, {
    width: CONTENT_WIDTH,
    align: 'center',
  });
  doc.moveDown(0.4);
  rule(doc, measureOnly);
  const contacts = [
    data.businessTaxId ? `NIT: ${sanitizeForReceipt(data.businessTaxId)}` : '',
    sanitizeForReceipt(data.businessEmail), businessAddress,
    businessPhone ? `Domicilios: ${businessPhone}` : '',
  ].filter(Boolean);
  for (const line of contacts) {
    doc.font('Helvetica').fontSize(6.3).text(line, MARGIN, doc.y + 2, { width: CONTENT_WIDTH, align: 'center' });
  }

  return doc.y;
}

function metaRow(doc: PDFKit.PDFDocument, label: string, value: string, bold = false) {
  const CONTENT_WIDTH = doc.page.width - MARGIN * 2;
  const labelWidth = CONTENT_WIDTH * 0.42;
  const valueWidth = CONTENT_WIDTH * 0.58;
  const rowY = doc.y;
  doc.font('Helvetica').fontSize(6.8);
  const labelHeight = doc.heightOfString(label, { width: labelWidth });
  doc.text(label, MARGIN, rowY, { width: labelWidth });
  doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(6.8);
  const valueHeight = doc.heightOfString(value, { width: valueWidth });
  doc.text(value, MARGIN + labelWidth, rowY, { width: valueWidth, align: 'right' });
  doc.y = rowY + Math.max(labelHeight, valueHeight, 8.4);
}

function rule(doc: PDFKit.PDFDocument, measureOnly: boolean, thickness = 0.7) {
  if (!measureOnly) {
    doc
      .moveTo(MARGIN, doc.y)
      .lineTo(doc.page.width - MARGIN, doc.y)
      .lineWidth(thickness)
      .strokeColor(BLACK)
      .stroke();
  }
  doc.y += thickness + 1;
}
