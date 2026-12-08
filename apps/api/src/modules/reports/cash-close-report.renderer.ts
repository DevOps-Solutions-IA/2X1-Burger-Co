import PDFDocument from 'pdfkit';
import type { SoldComponents } from './sold-components';
import type { ClosingInventory, ClosingStockRow } from './cash-close-inventory';
import { orderReportPayments } from './report-payment-order';
import { summarizeReportProducts, type ReportProductRow } from './report-product-summary';

type Amount = number | null;
type ProductRow = ReportProductRow;
type StockRow = { currentStock: number; stockMin?: number | null; unit?: string };
type IngredientAlert = StockRow & { ingredientId?: string; ingredientName: string };
type ProductAlert = StockRow & { productId?: string; productName: string };

// Structural subset of buildSummary: only explicit business identity and session actors, never costs or supplier details.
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
      openingCash: number; cashRevenue: number; cashExpenses: number; cashPurchases: number;
      expectedPhysicalCash: number; countedPhysicalCash: Amount; cashDifference: Amount;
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
    soldComponents?: SoldComponents;
    byPaymentMethod?: { paymentMethod: string; code?: string; total: number }[];
    adjustments?: { total: number };
    manualCharges?: { total: number };
  };
  // Internal admin/supervisor notes are preserved; this PDF is not guaranteed PII-free.
  // External/group delivery needs a separate recipient and redaction policy, never auto-send here.
  closingInventory?: ClosingInventory;
  observations?: string;
  replenishment?: {
    outOfStock?: IngredientAlert[]; criticalStock?: IngredientAlert[]; lowStock?: IngredientAlert[];
    productOutOfStock?: ProductAlert[]; productCriticalStock?: ProductAlert[]; productLowStock?: ProductAlert[];
  };
  settings?: { timezone?: string };
}

export interface CashCloseReportAssets {
  // Trusted official logo bytes. No filesystem or remote URL access in the renderer.
  logo?: Buffer;
}

const BRAND = { orange: '#ff9f1c', ink: '#0b0b0b', pale: '#fff3d6', line: '#e7e5e4', white: '#ffffff' };
const MARGIN = 36;
const LINE_HEIGHT = 12;
type Doc = InstanceType<typeof PDFDocument>;
type TableRow = string[];

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clean(value: string) {
  return [...value.normalize('NFC').replace(/\p{Extended_Pictographic}|[\uFE0E\uFE0F\u200D]/gu, '').replace(/\r\n?/g, '\n')].filter(character => {
    const code = character.charCodeAt(0);
    return (code >= 32 && code !== 127) || character === '\n' || character === '\t';
  }).join('').trim();
}

class ReportLayout {
  private y = MARGIN;
  private readonly width: number;
  private readonly bottom: number;

  constructor(private readonly doc: Doc) {
    this.width = doc.page.width - MARGIN * 2;
    this.bottom = doc.page.height - 58;
  }

  private text(value: string, x: number, y: number, width: number, bold = false, size = 9, align: 'left' | 'right' = 'left') {
    this.doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(BRAND.ink)
      .text(value, x, y, { width, lineBreak: false, align });
  }

  private wrap(value: string, width: number, bold = false, size = 9): string[] {
    this.doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const result: string[] = [];
    for (const paragraph of clean(value).split('\n')) {
      let line = '';
      for (const word of paragraph.split(/[ \t]+/)) {
        if (this.doc.widthOfString(line ? `${line} ${word}` : word) <= width) {
          line = line ? `${line} ${word}` : word;
          continue;
        }
        if (line) result.push(line);
        line = '';
        // Even an unbroken identifier must fit without clipping or truncating sold items.
        for (const character of word) {
          if (this.doc.widthOfString(line + character) > width && line) {
            result.push(line);
            line = '';
          }
          line += character;
        }
      }
      result.push(line);
    }
    return result.length ? result : [''];
  }

  private newPage() {
    this.doc.addPage();
    this.text('CIERRE DE CAJA', MARGIN, MARGIN, this.width, true, 9);
    this.doc.rect(MARGIN, MARGIN + 17, this.width, 2).fill(BRAND.orange);
    this.y = MARGIN + 30;
  }

  private ensure(height: number) {
    if (this.y + height > this.bottom) this.newPage();
  }

  private drawLines(value: string, width: number, bold = false, size = 9, x = MARGIN) {
    const lineHeight = Math.max(LINE_HEIGHT, size * 1.125);
    for (const line of this.wrap(value, width, bold, size)) {
      this.ensure(lineHeight);
      this.text(line, x, this.y, width, bold, size);
      this.y += lineHeight;
    }
  }

  header(data: CashCloseReportData, assets: CashCloseReportAssets) {
    let offset = 14;
    let logoBottom = this.y;
    if (assets.logo) {
      try {
        this.doc.rect(MARGIN + 6, this.y + 4, 96, 96).fill(BRAND.white);
        this.doc.image(assets.logo, MARGIN + 10, this.y + 8, { fit: [88, 88], align: 'center', valign: 'center' });
        offset = 112;
        logoBottom = this.y + 100;
      } catch {
        // A corrupt optional logo must not prevent downloading the closing report.
      }
    }
    const detailX = MARGIN + offset;
    const detailWidth = this.width - offset - 12;
    this.y += 8;
    this.drawLines(data.business.name || 'Negocio', detailWidth, true, 16, detailX);
    const legalDetails = [
      data.business.taxId?.trim() ? `NIT ${clean(data.business.taxId)}` : '',
      data.business.phone?.trim() ? `Domicilios ${clean(data.business.phone)}` : '',
    ].filter(Boolean).join('   |   ');
    if (legalDetails) {
      this.drawLines(legalDetails, detailWidth, true, 8.5, detailX);
    }
    const contactDetails = [data.business.email, data.business.address]
      .filter((value): value is string => Boolean(value?.trim()))
      .map(value => clean(value.trim()));
    for (const detail of contactDetails) {
      this.drawLines(detail, detailWidth, false, 8, detailX);
    }
    this.y = Math.max(logoBottom, this.y) + 6;
    this.ensure(57);
    const titleY = this.y;
    this.doc.rect(MARGIN, titleY, this.width, 24).fill(BRAND.orange);
    this.text('CIERRE DE CAJA', MARGIN + 12, titleY + 7, this.width - 24, true, 10);
    this.y = titleY + 33;
    const status = data.journey.status === 'CERRADA' ? 'Cerrada' : data.journey.status === 'ABIERTA' ? 'Abierta' : 'Pendiente de apertura';
    this.drawLines(`${data.period.start}${data.period.end !== data.period.start ? ` / ${data.period.end}` : ''}  |  ${status}`,
      this.width, true, 8.5);
    this.y += 3;
    const events = [
      data.journey.openedAt
        ? `Apertura: ${dateLabel(data.journey.openedAt, data.settings?.timezone)}  |  Abrió: ${clean(data.journey.openedByName?.trim() || 'No registrado')}`
        : '',
      data.journey.closedAt
        ? `Cierre: ${dateLabel(data.journey.closedAt, data.settings?.timezone)}  |  Cerró: ${clean(data.journey.closedByName?.trim() || 'No registrado')}`
        : '',
    ].filter(Boolean);
    for (const event of events) {
      this.drawLines(event, this.width, true, 8.5);
      this.y += 6;
    }
    if (!data.journey.openedByName?.trim() && !data.journey.closedByName?.trim() && data.journey.responsibleUser?.trim()) {
      this.drawLines(`Responsable hist\u00f3rico: ${clean(data.journey.responsibleUser)}`, this.width, true, 8.5);
      this.y += 6;
    }
  }

  summary(data: CashCloseReportData, money: (value: Amount | undefined) => string) {
    const columns = [
      ['VENTAS REGISTRADAS', money(data.sales.total)],
      ['OPERACIONES', numberLabel(data.sales.count)],
      ['UNIDADES', numberLabel(data.sales.itemsSold)],
    ];
    this.ensure(48);
    const width = this.width / columns.length;
    columns.forEach(([label, value], index) => {
      const x = MARGIN + index * width;
      this.doc.rect(x, this.y, width - 5, 39).fill(BRAND.pale);
      this.text(label!, x + 8, this.y + 6, width - 21, true, 7);
      this.text(value!, x + 8, this.y + 19, width - 21, true, 12);
    });
    this.y += 48;
  }

  combos(rows: ReturnType<typeof summarizeReportProducts>['combos']) {
    this.ensure(32);
    const width = this.width / rows.length;
    rows.forEach((row, index) => {
      const x = MARGIN + index * width;
      this.text(row.label, x + 6, this.y, width - 12, true, 8);
    });
    rows.forEach((row, index) => {
      this.text(numberLabel(row.quantity), MARGIN + index * width + 6, this.y + 14, width - 12, true, 10);
    });
    this.y += 32;
  }

  table(title: string, headers: string[], fractions: number[], rows: TableRow[], numericColumns: number[] = []) {
    const widths = fractions.map(fraction => fraction * this.width);
    const tableHeader = (continuation = false) => {
      this.ensure(64);
      this.text(`${title}${continuation ? ' (continuaci\u00f3n)' : ''}`, MARGIN, this.y, this.width, true, 11);
      this.y += 21;
      this.doc.rect(MARGIN, this.y, this.width, 20).fill(BRAND.pale);
      let x = MARGIN;
      headers.forEach((header, index) => {
        this.text(header, x + 6, this.y + 6, widths[index]! - 12, true, 8, numericColumns.includes(index) ? 'right' : 'left');
        x += widths[index]!;
      });
      this.y += 20;
    };
    tableHeader();
    rows.forEach((row, rowIndex) => {
      const lines = row.map((cell, index) => this.wrap(cell, widths[index]! - 12));
      const count = Math.max(...lines.map(cell => cell.length));
      let offset = 0;
      while (offset < count) {
        const remainingHeight = (count - offset) * LINE_HEIGHT + 6;
        const pageCapacity = this.bottom - (MARGIN + 30 + 41);
        // Keep ordinary rows whole; split only a row taller than a complete page.
        if (this.y + Math.min(remainingHeight, pageCapacity) > this.bottom) {
          this.newPage();
          tableHeader(true);
        }
        const take = Math.min(count - offset, Math.floor((this.bottom - this.y - 6) / LINE_HEIGHT));
        const height = take * LINE_HEIGHT + 6;
        if (rowIndex % 2 === 0) this.doc.rect(MARGIN, this.y, this.width, height).fill('#f8f8f8');
        let x = MARGIN;
        lines.forEach((cell, index) => {
          cell.slice(offset, offset + take).forEach((line, lineIndex) => {
            this.text(line, x + 6, this.y + 3 + lineIndex * LINE_HEIGHT, widths[index]! - 12, false, 9,
              numericColumns.includes(index) ? 'right' : 'left');
          });
          x += widths[index]!;
        });
        this.y += height;
        offset += take;
      }
    });
    this.y += 8;
  }

  inventoryNote(value: string) {
    this.ensure(44);
    this.drawLines(value, this.width, false, 8);
    this.y += 8;
  }

  observations(value?: string) {
    this.ensure(34);
    this.text('Observaciones de cierre', MARGIN, this.y, this.width, true, 11);
    this.y += 22;
    for (const line of this.wrap(value?.trim() || 'Sin observaciones.', this.width)) {
      this.ensure(LINE_HEIGHT);
      this.text(line, MARGIN, this.y, this.width);
      this.y += LINE_HEIGHT;
    }
  }

  footer() {
    const range = this.doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index++) {
      this.doc.switchToPage(index);
      const y = this.doc.page.height - 48;
      this.doc.moveTo(MARGIN, y - 8).lineTo(MARGIN + this.width, y - 8).strokeColor(BRAND.line).stroke();
      this.text('Cierre de caja', MARGIN, y, this.width, false, 8);
      this.text(`P\u00e1gina ${index - range.start + 1} de ${range.count}`, MARGIN, y, this.width, false, 8, 'right');
    }
  }
}

function dateLabel(value: string, timezone = 'America/Bogota') {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Sin registro';
  try { return date.toLocaleString('es-CO', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }); }
  catch { return date.toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }); }
}

function numberLabel(value: Amount | undefined) {
  return finite(value) ? value.toLocaleString('es-CO', { maximumFractionDigits: 3 }) : '\u2014';
}

function stockRows(supply: CashCloseReportData['replenishment']): TableRow[] {
  if (!supply) return [];
  const rows: TableRow[] = [];
  const seen = new Set<string>();
  const add = (alerts: (IngredientAlert | ProductAlert)[] | undefined, out: boolean) => {
    for (const alert of alerts ?? []) {
      const name = 'ingredientName' in alert ? alert.ingredientName : alert.productName;
      const kind = 'ingredientName' in alert ? 'Insumo' : 'Producto';
      const id = 'ingredientName' in alert ? alert.ingredientId : alert.productId;
      const key = `${kind}:${id ?? name}`;
      if (!name.trim() || seen.has(key) || !finite(alert.currentStock)) continue;
      if (out ? alert.currentStock > 0 : !(finite(alert.stockMin) && alert.stockMin > 0 && alert.currentStock > 0 && alert.currentStock <= alert.stockMin)) continue;
      rows.push([name, kind, out ? 'Agotado' : 'Pr\u00f3ximo al m\u00ednimo', `${numberLabel(alert.currentStock)}${alert.unit ? ` ${alert.unit}` : ''}`]);
      seen.add(key);
    }
  };
  add(supply.outOfStock, true);
  add(supply.productOutOfStock, true);
  add(supply.criticalStock, false);
  add(supply.productCriticalStock, false);
  add(supply.lowStock, false);
  add(supply.productLowStock, false);
  return rows;
}

/** Presentation only. Monetary snapshots are printed unchanged, never reallocated or reconciled here. */
export function renderCashCloseReportPdf(data: CashCloseReportData, assets: CashCloseReportAssets = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: MARGIN, bufferPages: true, info: { Title: 'Cierre de caja' } });
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));
    try {
      let formatter: Intl.NumberFormat;
      try { formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: data.business.currency ?? 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }); }
      catch { formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }); }
      const money = (value: Amount | undefined) => finite(value) ? formatter.format(value) : 'No disponible';
      const layout = new ReportLayout(document);
      layout.header(data, assets);
      layout.summary(data, money);

      const productSummary = summarizeReportProducts(data.sales.byProduct);
      layout.combos(productSummary.combos);
      const categories = productSummary.products.some(product => product.categoryName?.trim());
      const products = productSummary.products.map(product => {
        const name = product.presentation ? `${product.productName} \u00b7 ${product.presentation}` : product.productName;
        return categories
          ? [name, product.categoryName?.trim() || '-', numberLabel(product.quantity), money(product.total)]
          : [name, numberLabel(product.quantity), money(product.total)];
      });
      const renderProducts = () => layout.table('Subtotal productos', categories ? ['Producto', 'Categor\u00eda', 'Cant.', 'Importe'] : ['Producto', 'Cant.', 'Importe'],
        categories ? [0.43, 0.27, 0.1, 0.2] : [0.66, 0.12, 0.22],
        products.length ? products : [categories ? ['Sin ventas registradas', '-', '-', '-'] : ['Sin ventas registradas', '-', '-']],
        categories ? [2, 3] : [1, 2]);
      if (!data.closingInventory) renderProducts();

      const components = data.sales.soldComponents;
      if (data.closingInventory) {
        const inv = data.closingInventory;
        const rows = (items: ClosingStockRow[]) => items.map(r => [r.name + ' (' + (r.unit === 'unit' || r.unit === 'piece' ? 'und.' : r.unit) + ')', numberLabel(r.opening), numberLabel(r.entries), numberLabel(r.adjustments), numberLabel(r.consumed), numberLabel(r.waste), numberLabel(r.other), numberLabel(r.closing)]);
        const headers = ['Referencia', 'Inicio', 'Entradas', 'Ajustes', 'Ventas', 'Merma', 'Otros', 'Saldo'];
        const widths = [0.28, 0.10, 0.11, 0.11, 0.10, 0.10, 0.10, 0.10];
        layout.table('Inventario principal (movimientos registrados)', headers, widths, rows(inv.main), [1,2,3,4,5,6,7]);
        if (inv.beverages.length) layout.table('Bebidas: unidades descontadas, incluidos combos', ['Referencia','Unidades'], [0.76,0.24], [...inv.beverages.filter(r=>r.consumed>0).map(r=>[r.name,numberLabel(r.consumed)]),['TOTAL BEBIDAS',numberLabel(inv.beverages.reduce((sum,r)=>sum+r.consumed,0))]], [1]);
        const natural = inv.natural;
        layout.table('Jugos naturales y batidos vendidos', ['Referencia', 'Directos','En combo','Total','Venta directa'], [0.46,0.12,0.13,0.10,0.19],
          [...natural.map(r=>[r.name,numberLabel(r.directQuantity),numberLabel(r.bundleQuantity),numberLabel(r.quantity),money(r.total)]),
          ['TOTAL JUGOS Y BATIDOS',numberLabel(natural.reduce((sum,r)=>sum+r.directQuantity,0)),numberLabel(natural.reduce((sum,r)=>sum+r.bundleQuantity,0)),
            numberLabel(natural.reduce((sum,r)=>sum+r.quantity,0)),money(natural.reduce((sum,r)=>sum+r.total,0))]], [1,2,3,4]);
        const counts = [...inv.main,...inv.beverages.filter(r=>r.countedAt !== null)];
        if (counts.length) layout.table('Ultimo conteo fisico registrado durante el turno', ['Referencia','Conteo','Diferencia','Fecha'], [0.43,0.15,0.15,0.27], counts.map(r=>[r.name,numberLabel(r.counted),numberLabel(r.countDifference),r.countedAt ? dateLabel(r.countedAt, data.settings?.timezone) : 'Sin conteo']), [1,2]);
        layout.inventoryNote('Guion = sin evidencia de saldo. Inicio: stock contable capturado al abrir o ultimo movimiento anterior. Ventas: descuentos netos del turno. Otros movimientos: intervalo global; el saldo registrado no es un conteo fisico. Entradas incluyen compras, inicializaciones y devoluciones.');
      } else if (components) {
        const componentLabel = (key: 'meat' | 'bread' | 'friesPortions' | 'drinks') => {
          const value = components[key];
          return components.coverage?.[key] === 'unavailable' || !finite(value)
            ? '\u2014' : value.toLocaleString('es-CO', { maximumSignificantDigits: 15 });
        };
        layout.table('Preparaci\u00f3n \u00b7 receta actual', ['Componente', 'Cantidad'], [0.7, 0.3], [
          ['Carnes', componentLabel('meat')],
          ['Panes', componentLabel('bread')],
          ['Porciones de papas', componentLabel('friesPortions')],
          ['Bebidas', componentLabel('drinks')],
        ], [1]);
      }

      const cash = data.cash;
      const physical = cash.physical;
      const counted = physical ? physical.countedPhysicalCash : cash.actualAmount;
      const difference = physical ? physical.cashDifference : cash.difference;
      const finance: TableRow[] = [
        ['Dinero inicial', money(physical?.openingCash ?? cash.openingAmount)],
      ];
      if (physical) finance.push(['Ventas en efectivo', money(physical.cashRevenue)], ['Gastos en efectivo', money(physical.cashExpenses)], ['Compras en efectivo', money(physical.cashPurchases)]);
      const manual = cash.reconciliation?.manualCash;
      if (manual) {
        for (const [label, amount] of [['Otros ingresos en efectivo', manual.otherIncome], ['Otros egresos en efectivo', manual.otherExpense], ['Ajustes de caja', manual.adjustment]] as const) {
          if (finite(amount) && amount !== 0) finance.push([label, money(amount)]);
        }
      }
      finance.push(
        ['Efectivo esperado', money(physical?.expectedPhysicalCash ?? cash.expectedAmount)],
        ['Efectivo contado', finite(counted) ? money(counted) : 'Sin conteo'],
        ['Diferencia de efectivo', finite(counted) ? money(difference) : 'Pendiente de conteo'],
      );
      if (cash.digital) finance.push(['Recaudo digital', money(cash.digital.revenue)]);
      if (cash.totalRevenue !== undefined) finance.push(['Total recaudado', money(cash.totalRevenue)]);
      if (cash.totalExpenses !== undefined) finance.push(['Total egresos', money(cash.totalExpenses)]);
      if (cash.operationalResult !== undefined) finance.push(['Resultado operativo', money(cash.operationalResult)]);
      if (data.sales.adjustments) finance.push(['Descuentos registrados', money(data.sales.adjustments.total)]);
      if (data.sales.manualCharges) finance.push(['Recargos manuales', money(data.sales.manualCharges.total)]);
      const deliveryFee = cash.reconciliation?.delivery?.totalFee;
      if (finite(deliveryFee)) finance.push(['Tarifa de domicilios', money(deliveryFee)]);
      layout.table('Conciliaci\u00f3n', ['Concepto', 'Importe'], [0.7, 0.3], finance, [1]);

      const payments = orderReportPayments(data.sales.byPaymentMethod ?? []);
      if (payments.length) layout.table('Recaudo por m\u00e9todo de pago', ['M\u00e9todo', 'Importe'], [0.7, 0.3],
        payments.map(payment => [payment.paymentMethod, money(payment.total)]), [1]);
      if (data.closingInventory) renderProducts();
      const stock = stockRows(data.replenishment);
      if (stock.length) layout.table('Stock registrado', ['Nombre', 'Tipo', 'Estado', 'Existencia'], [0.4, 0.12, 0.29, 0.19], stock, [3]);
      if (data.closingInventory?.beverages.length) {
        const rows = data.closingInventory.beverages.map(r=>[r.name,numberLabel(r.opening),numberLabel(r.entries),numberLabel(r.adjustments),numberLabel(r.consumed),numberLabel(r.waste),numberLabel(r.other),numberLabel(r.closing)]);
        layout.table('Anexo: inventario de bebidas por referencia', ['Referencia','Inicio','Entradas','Ajustes','Ventas','Merma','Otros','Saldo'], [0.28,0.10,0.11,0.11,0.10,0.10,0.10,0.10], rows,[1,2,3,4,5,6,7]);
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
