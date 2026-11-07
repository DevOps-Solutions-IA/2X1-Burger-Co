import PDFDocument from 'pdfkit';

type Amount = number | null | undefined;
type ProductRow = {
  productId?: string;
  productName: string;
  categoryName?: string | null;
  quantity: number;
  total: number;
};
type TableRow = string[];
type PdfDocument = InstanceType<typeof PDFDocument>;

export interface CashCloseReportData {
  business: {
    name: string;
    currency?: string;
    taxId?: string | null;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
  };
  period: { start: string; end: string };
  journey: {
    status: string;
    openedAt?: string | null;
    closedAt?: string | null;
    openedByName?: string | null;
    closedByName?: string | null;
    responsibleUser?: string | null;
  };
  cash: {
    openingAmount: number;
    expectedAmount: number;
    actualAmount: Amount;
    difference: Amount;
    physical?: {
      openingCash: number;
      cashRevenue: number;
      cashExpenses: number;
      cashPurchases: number;
      expectedPhysicalCash: number;
      countedPhysicalCash: Amount;
      cashDifference: Amount;
    };
    digital?: { revenue: number };
    totalRevenue?: number;
    totalExpenses?: number;
    operationalResult?: number;
    reconciliation?: {
      manualCash?: { otherIncome: number; otherExpense: number; adjustment: number };
      delivery?: { totalFee: number };
    };
  };
  sales: {
    total: number;
    count: number;
    itemsSold?: number;
    byProduct: ProductRow[];
    byPaymentMethod?: { paymentMethod: string; total: number }[];
    adjustments?: { total: number };
    manualCharges?: { total: number };
  };
  observations?: string;
  settings?: { timezone?: string };
}

export interface CashCloseReportAssets {
  logo?: Buffer;
}

const MARGIN = 36;
const LINE_HEIGHT = 12;
const COLORS = {
  orange: '#ff9f1c',
  ink: '#0b0b0b',
  pale: '#fff3d6',
  line: '#e7e5e4',
  white: '#ffffff',
  stripe: '#f8f8f8',
};
const REDACTED = '[dato personal omitido]';

export function reportProfileText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || /^(?:no configurad[oa]|pendiente|sin (?:registro|configurar|datos)|n\/?a|[-\s]+)$/i.test(text)
    || /^0+$/.test(text.replace(/[\s()+.-]/g, ''))) return undefined;
  return text;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clean(value: string) {
  return [...value.replace(/\r\n?/g, '\n')]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return (code >= 32 && code !== 127) || character === '\n' || character === '\t';
    })
    .join('');
}

/**
 * Observations retain their text and line order, except recognizable emails, URLs, labelled
 * contact/identity values and explicitly labelled addresses are replaced. "Domicilio" is not
 * treated as an address label. Unlabelled numbers are retained because they may be financial
 * evidence, not identifiers. This is
 * deterministic mitigation, not anonymization: unlabelled names or free-form addresses may remain.
 * Closing PDFs remain internal records and should not be forwarded externally as PII-free documents.
 */
function redactObservation(value: string) {
  return clean(value)
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, REDACTED)
    .replace(/\b(?:https?:\/\/|www\.)[^\s]+/gi, '[enlace omitido]')
    .replace(/\bdirecci[oó]n\s*[:#-]\s*[^\n,;]+/gi, `Dirección: ${REDACTED}`)
    .replace(/\b((?:cc|c\.c\.|c[eé]dula|documento(?: de identidad)?|identificaci[oó]n)\s*[:#-]?\s*)(?:\d[. -]*){5,}\d/gi, `$1${REDACTED}`)
    // Spaces may join phone digit groups, but cannot bridge " - " into an amount.
    .replace(/\b((?:tel[eé]fono|celular|whatsapp)\s*[:#-]?\s*)\+?\(?\d(?:[\d().-]|[ \t]+(?=[\d(])){5,}\d/gi, (match, label: string) => {
      const digits = match.replace(/\D/g, '');
      return digits.length >= 7 && digits.length <= 15 ? `${label}${REDACTED}` : match;
    });
}

function dateLabel(value: string, timezone = 'America/Bogota') {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Sin registro';
  try {
    return date.toLocaleString('es-CO', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return date.toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' });
  }
}

function numberLabel(value: Amount) {
  return finite(value) ? value.toLocaleString('es-CO', { maximumFractionDigits: 3 }) : 'No disponible';
}

class CashCloseLayout {
  private y = MARGIN;
  private readonly width: number;
  private readonly bottom: number;

  constructor(private readonly doc: PdfDocument) {
    this.width = doc.page.width - MARGIN * 2;
    this.bottom = doc.page.height - 58;
  }

  private text(
    value: string,
    x: number,
    y: number,
    width: number,
    bold = false,
    size = 9,
    align: 'left' | 'right' = 'left',
  ) {
    this.doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(COLORS.ink)
      .text(value, x, y, { width, lineBreak: false, align });
  }

  private wrap(value: string, width: number, bold = false, size = 9): string[] {
    this.doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const lines: string[] = [];
    for (const paragraph of clean(value).split('\n')) {
      let line = '';
      for (const word of paragraph.split(/[ \t]+/).filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (this.doc.widthOfString(candidate) <= width) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        line = '';
        for (const character of [...word]) {
          if (this.doc.widthOfString(line + character) > width && line) {
            lines.push(line);
            line = '';
          }
          line += character;
        }
      }
      lines.push(line);
    }
    return lines.length ? lines : [''];
  }

  private newPage() {
    this.doc.addPage();
    this.text('CIERRE DE CAJA', MARGIN, MARGIN, this.width, true, 9);
    this.doc.rect(MARGIN, MARGIN + 17, this.width, 2).fill(COLORS.orange);
    this.y = MARGIN + 30;
  }

  private ensure(height: number) {
    if (this.y + height > this.bottom) this.newPage();
  }

  private drawLines(value: string, width: number, options: { bold?: boolean; size?: number; x?: number } = {}) {
    const { bold = false, size = 9, x = MARGIN } = options;
    const lines = this.wrap(value, width, bold, size);
    const lineHeight = Math.max(LINE_HEIGHT, size * 1.35);
    let offset = 0;
    while (offset < lines.length) {
      if (this.y + lineHeight > this.bottom) this.newPage();
      const capacity = Math.max(1, Math.floor((this.bottom - this.y) / lineHeight));
      const take = Math.min(lines.length - offset, capacity);
      for (let index = 0; index < take; index += 1) {
        this.text(lines[offset + index]!, x, this.y, width, bold, size);
        this.y += lineHeight;
      }
      offset += take;
    }
  }

  private field(label: string, value: string, width = this.width) {
    const labelWidth = 118;
    const valueWidth = width - labelWidth - 8;
    const lines = this.wrap(value, valueWidth, true, 8.5);
    const lineHeight = 12;
    let offset = 0;
    while (offset < lines.length) {
      if (this.y + lineHeight > this.bottom) this.newPage();
      const capacity = Math.max(1, Math.floor((this.bottom - this.y) / lineHeight));
      const take = Math.min(lines.length - offset, capacity);
      this.text(offset ? `${label} (cont.):` : `${label}:`, MARGIN, this.y, labelWidth, true, 8.5);
      for (let index = 0; index < take; index += 1) {
        this.text(lines[offset + index]!, MARGIN + labelWidth + 8, this.y + index * lineHeight, valueWidth, true, 8.5);
      }
      this.y += take * lineHeight;
      offset += take;
    }
  }

  header(data: CashCloseReportData, logo?: Buffer) {
    const initialY = this.y;
    let contentX = MARGIN;
    let contentWidth = this.width;
    let logoBottom = initialY;
    if (logo) {
      try {
        this.doc.image(logo, MARGIN, initialY, { fit: [88, 88], align: 'center', valign: 'center' });
        contentX += 102;
        contentWidth -= 102;
        logoBottom = initialY + 88;
      } catch {
        // Logo bytes are optional; a corrupt asset must not prevent rendering the report.
      }
    }
    this.drawLines(data.business.name || 'Negocio', contentWidth, { bold: true, size: 15, x: contentX });
    const contacts = [
      data.business.taxId?.trim() ? `NIT ${clean(data.business.taxId.trim())}` : '',
      data.business.phone?.trim() ? `Teléfono ${clean(data.business.phone.trim())}` : '',
      data.business.email?.trim() ? clean(data.business.email.trim()) : '',
      data.business.address?.trim() ? clean(data.business.address.trim()) : '',
    ].filter(Boolean);
    for (const contact of contacts) this.drawLines(contact, contentWidth, { size: 8, x: contentX });
    this.y = Math.max(this.y, logoBottom) + 7;

    this.ensure(30);
    this.doc.rect(MARGIN, this.y, this.width, 23).fill(COLORS.orange);
    this.text('CIERRE DE CAJA', MARGIN + 10, this.y + 7, this.width - 20, true, 10);
    this.y += 31;

    const status = data.journey.status === 'CERRADA'
      ? 'Cerrada'
      : data.journey.status === 'ABIERTA' ? 'Abierta' : 'Pendiente de apertura';
    const range = data.period.end === data.period.start ? data.period.start : `${data.period.start} / ${data.period.end}`;
    this.drawLines(`${range}  |  ${status}`, this.width, { bold: true, size: 8.5 });
    if (data.journey.openedAt) {
      this.field('Apertura', dateLabel(data.journey.openedAt, data.settings?.timezone));
      if (data.journey.openedByName?.trim()) this.field('Abrió', clean(data.journey.openedByName.trim()));
    }
    if (data.journey.closedAt) {
      this.field('Cierre', dateLabel(data.journey.closedAt, data.settings?.timezone));
      if (data.journey.closedByName?.trim()) this.field('Cerró', clean(data.journey.closedByName.trim()));
    }
    if (!data.journey.openedByName?.trim() && !data.journey.closedByName?.trim() && data.journey.responsibleUser?.trim()) {
      this.field('Responsable histórico', clean(data.journey.responsibleUser.trim()));
    }
    this.y += 8;
  }

  summary(data: CashCloseReportData, money: (value: Amount) => string) {
    this.ensure(47);
    const columns = [
      ['VENTAS REGISTRADAS', money(data.sales.total)],
      ['OPERACIONES', numberLabel(data.sales.count)],
      ['UNIDADES', numberLabel(data.sales.itemsSold)],
    ];
    const width = this.width / columns.length;
    columns.forEach(([label, value], index) => {
      const x = MARGIN + index * width;
      this.doc.rect(x, this.y, width - 5, 39).fill(COLORS.pale);
      this.text(label!, x + 7, this.y + 6, width - 18, true, 7);
      this.text(value!, x + 7, this.y + 20, width - 18, true, 11);
    });
    this.y += 48;
  }

  private tableHeader(title: string, headers: string[], widths: number[], continuation: boolean) {
    if (this.y + 48 > this.bottom) this.newPage();
    this.text(`${title}${continuation ? ' (continuación)' : ''}`, MARGIN, this.y, this.width, true, 10.5);
    this.y += 18;
    this.doc.rect(MARGIN, this.y, this.width, 19).fill(COLORS.pale);
    let x = MARGIN;
    headers.forEach((header, index) => {
      this.text(header, x + 6, this.y + 6, widths[index]! - 12, true, 7.5);
      x += widths[index]!;
    });
    this.y += 19;
  }

  table(title: string, headers: string[], fractions: number[], rows: TableRow[], numericColumns: number[] = []) {
    const widths = fractions.map((fraction) => fraction * this.width);
    this.tableHeader(title, headers, widths, false);
    const displayedRows = rows.length ? rows : [headers.length === 3
      ? ['Sin registros', '-', '-']
      : headers.map((_, index) => index === 0 ? 'Sin registros' : '-')];
    displayedRows.forEach((row, rowIndex) => {
      const wrapped = row.map((cell, index) => this.wrap(cell, widths[index]! - 12));
      const lineCount = Math.max(1, ...wrapped.map((cell) => cell.length));
      let offset = 0;
      while (offset < lineCount) {
        const lineHeight = 12;
        if (this.y + lineHeight + 6 > this.bottom) {
          this.newPage();
          this.tableHeader(title, headers, widths, true);
        }
        const capacity = Math.max(1, Math.floor((this.bottom - this.y - 6) / lineHeight));
        const take = Math.min(lineCount - offset, capacity);
        const height = take * lineHeight + 6;
        if (rowIndex % 2 === 0) this.doc.rect(MARGIN, this.y, this.width, height).fill(COLORS.stripe);
        let x = MARGIN;
        wrapped.forEach((cell, cellIndex) => {
          cell.slice(offset, offset + take).forEach((line, lineIndex) => {
            this.text(line, x + 6, this.y + 3 + lineIndex * lineHeight, widths[cellIndex]! - 12,
              false, 8.5, numericColumns.includes(cellIndex) ? 'right' : 'left');
          });
          x += widths[cellIndex]!;
        });
        this.y += height;
        offset += take;
      }
    });
    this.y += 10;
  }

  observations(value: string | undefined) {
    this.ensure(48);
    this.text('Observaciones de cierre', MARGIN, this.y, this.width, true, 10.5);
    this.y += 17;
    this.drawLines('Uso interno. Redacción parcial de datos reconocibles; puede contener datos personales. No garantiza ausencia de PII.',
      this.width, { size: 7 });
    const notes = value?.trim() ? redactObservation(value) : 'Sin observaciones.';
    this.drawLines(notes, this.width, { size: 8.5 });
  }

  footer() {
    const range = this.doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index += 1) {
      this.doc.switchToPage(index);
      const y = this.doc.page.height - 44;
      this.doc.moveTo(MARGIN, y - 7).lineTo(MARGIN + this.width, y - 7).strokeColor(COLORS.line).stroke();
      this.text('Cierre de caja', MARGIN, y, this.width, false, 7.5);
      this.text(`Página ${index - range.start + 1} de ${range.count}`, MARGIN, y, this.width, false, 7.5, 'right');
    }
  }
}

/** Presentation only: every monetary figure is printed from its supplied snapshot field unchanged. */
export function renderCashCloseReportPdf(
  data: CashCloseReportData,
  assets: CashCloseReportAssets = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: 'A4',
      margin: MARGIN,
      bufferPages: true,
      info: { Title: 'Cierre de caja' },
    });
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    try {
      let formatter: Intl.NumberFormat;
      try {
        formatter = new Intl.NumberFormat('es-CO', {
          style: 'currency', currency: data.business.currency || 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2,
        });
      } catch {
        formatter = new Intl.NumberFormat('es-CO', {
          style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2,
        });
      }
      const money = (value: Amount) => finite(value) ? formatter.format(value) : 'No disponible';
      const layout = new CashCloseLayout(document);
      layout.header(data, assets.logo);
      layout.summary(data, money);

      const categories = data.sales.byProduct.some((product) => product.categoryName?.trim());
      const productRows = data.sales.byProduct.map((product) => categories
        ? [product.productName, product.categoryName?.trim() || '-', numberLabel(product.quantity), money(product.total)]
        : [product.productName, numberLabel(product.quantity), money(product.total)]);
      layout.table('Subtotal productos', categories ? ['Producto', 'Categoría', 'Cant.', 'Importe'] : ['Producto', 'Cant.', 'Importe'],
        categories ? [0.42, 0.26, 0.12, 0.20] : [0.66, 0.12, 0.22], productRows,
        categories ? [2, 3] : [1, 2]);

      const physical = data.cash.physical;
      const counted = physical ? physical.countedPhysicalCash : data.cash.actualAmount;
      const difference = physical ? physical.cashDifference : data.cash.difference;
      const reconciliation: TableRow[] = [
        ['Dinero inicial', money(physical?.openingCash ?? data.cash.openingAmount)],
      ];
      if (physical) reconciliation.push(
        ['Ventas en efectivo', money(physical.cashRevenue)],
        ['Gastos en efectivo', money(physical.cashExpenses)],
        ['Compras en efectivo', money(physical.cashPurchases)],
      );
      const manual = data.cash.reconciliation?.manualCash;
      if (manual) {
        for (const [label, amount] of [
          ['Otros ingresos en efectivo', manual.otherIncome],
          ['Otros egresos en efectivo', manual.otherExpense],
          ['Ajustes de caja', manual.adjustment],
        ] as const) {
          if (finite(amount) && amount !== 0) reconciliation.push([label, money(amount)]);
        }
      }
      reconciliation.push(
        ['Efectivo esperado', money(physical?.expectedPhysicalCash ?? data.cash.expectedAmount)],
        ['Efectivo contado', finite(counted) ? money(counted) : 'Sin conteo'],
        ['Diferencia de efectivo', finite(counted) ? money(difference) : 'Pendiente de conteo'],
      );
      if (data.cash.digital) reconciliation.push(['Recaudo digital', money(data.cash.digital.revenue)]);
      if (data.cash.totalRevenue !== undefined) reconciliation.push(['Total recaudado', money(data.cash.totalRevenue)]);
      if (data.cash.totalExpenses !== undefined) reconciliation.push(['Total egresos', money(data.cash.totalExpenses)]);
      if (data.cash.operationalResult !== undefined) reconciliation.push(['Resultado operativo', money(data.cash.operationalResult)]);
      if (data.sales.adjustments) reconciliation.push(['Descuentos registrados', money(data.sales.adjustments.total)]);
      if (data.sales.manualCharges) reconciliation.push(['Recargos manuales', money(data.sales.manualCharges.total)]);
      const deliveryFee = data.cash.reconciliation?.delivery?.totalFee;
      if (finite(deliveryFee)) reconciliation.push(['Tarifa de domicilios', money(deliveryFee)]);
      layout.table('Conciliación', ['Concepto', 'Importe'], [0.70, 0.30], reconciliation, [1]);

      const payments = data.sales.byPaymentMethod ?? [];
      if (payments.length) {
        layout.table('Recaudo por método de pago', ['Método', 'Importe'], [0.70, 0.30],
          payments.map((payment) => [payment.paymentMethod, money(payment.total)]), [1]);
      }
      layout.observations(data.observations);
      layout.footer();
      document.end();
    } catch (error) {
      reject(error);
      document.end();
    }
  });
}
