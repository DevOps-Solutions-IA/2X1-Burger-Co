import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCurrency } from './format';
import {
  buildReceiptWhatsAppMessage,
  printThermalReceipt,
  type ThermalReceiptData,
} from './thermal-receipt';

const base: ThermalReceiptData = {
  saleId: 'synthetic-sale', businessName: 'Receipt test', address: '', phone: '',
  whatsappUrl: null, receiptFooter: '', saleNumber: 'V-0001',
  issuedAt: '2026-11-01T18:00:00Z', channelLabel: 'Mostrador', referenceLabel: null,
  customerLabel: null, notes: null,
  items: [{ name: 'Product', quantity: 1, unitPrice: 35000, total: 35000 }],
  payments: [], subtotal: 68000, discount: 0, total: 68000,
};

async function printHtml(data: ThermalReceiptData) {
  let html = '';
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { open: () => ({
      document: { open() {}, write(value: string) { html = value; }, close() {} },
      focus() {}, onload: null,
    }) },
  });
  try {
    await printThermalReceipt(data);
    return html;
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

test('charge receipt shows unchanged products and a separate charge, never subtotal plus charge twice', async () => {
  const data = { ...base, manualCharge: 33000 };
  const html = await printHtml(data);
  assert.ok(html.includes(`<span>Subtotal productos</span><strong>${formatCurrency(35000)}</strong>`));
  assert.ok(html.includes(`<span>Recargo manual</span><strong>${formatCurrency(33000)}</strong>`));
  assert.ok(html.includes(`<span>Total</span><strong>${formatCurrency(68000)}</strong>`));
  assert.ok(html.includes(`1 x ${formatCurrency(35000)}`));
  assert.ok(!html.includes(formatCurrency(101000)));
});

test('delivery fee is separated from products and charge without recomputing the persisted total', async () => {
  const html = await printHtml({ ...base, deliveryFee: 6000, manualCharge: 27000 });
  assert.ok(html.includes(`<span>Subtotal productos</span><strong>${formatCurrency(35000)}</strong>`));
  assert.ok(html.includes(`<span>Tarifa de domicilio</span><strong>${formatCurrency(6000)}</strong>`));
  assert.ok(html.includes(`<span>Recargo manual</span><strong>${formatCurrency(27000)}</strong>`));
  assert.ok(html.includes(`<span>Total</span><strong>${formatCurrency(68000)}</strong>`));
});

test('legacy callers retain prediscount subtotal even when items were already discounted', async () => {
  const html = await printHtml({
    ...base, items: [{ name: 'Legacy', quantity: 1, unitPrice: 60000, total: 60000 }],
    discount: 8000, total: 60000,
  });
  assert.ok(html.includes(`<span>Subtotal base</span><strong>${formatCurrency(68000)}</strong>`));
  assert.ok(html.includes(`<span>Ajuste aplicado</span><strong>${formatCurrency(8000)}</strong>`));
  assert.ok(html.includes(`<span>Total</span><strong>${formatCurrency(60000)}</strong>`));
  assert.ok(!html.includes('Recargo manual'));
  assert.ok(!html.includes('Subtotal productos'));
});

test('explicit zero charge preserves legacy discount semantics', async () => {
  const html = await printHtml({ ...base, manualCharge: 0, discount: 8000, total: 60000 });
  assert.ok(html.includes(`<span>Subtotal base</span><strong>${formatCurrency(68000)}</strong>`));
  assert.ok(!html.includes('Recargo manual'));
});

test('discount-only adjustment preserves unchanged product prices and the saved final total', async () => {
  const html = await printHtml({
    ...base, manualCharge: 0, deliveryFee: 0,
    items: [{ name: 'Product', quantity: 1, unitPrice: 68000, total: 68000 }],
    discount: 8000, total: 60000,
  });
  assert.ok(html.includes(`1 x ${formatCurrency(68000)}`));
  assert.ok(html.includes(`<span>Subtotal base</span><strong>${formatCurrency(68000)}</strong>`));
  assert.ok(html.includes(`<span>Ajuste aplicado</span><strong>${formatCurrency(8000)}</strong>`));
  assert.ok(html.includes(`<span>Total</span><strong>${formatCurrency(60000)}</strong>`));
});

test('WhatsApp receipt text discloses positive charge without changing the final total', () => {
  const text = buildReceiptWhatsAppMessage({ ...base, manualCharge: 33000 });
  assert.ok(text.includes(`Recargo manual: ${formatCurrency(33000)}`));
  assert.ok(text.includes(`Total: ${formatCurrency(68000)}`));
  assert.ok(!text.includes(formatCurrency(101000)));
});

for (const scenario of [
  { name: 'unchanged products', itemTotal: 68000, fields: { manualCharge: 0, deliveryFee: 0 } },
  { name: 'legacy discounted items', itemTotal: 60000, fields: {} },
]) {
  test(`discount-only WhatsApp text retains saved base, discount and final total with ${scenario.name}`, () => {
    const text = buildReceiptWhatsAppMessage({
      ...base, ...scenario.fields,
      items: [{ name: 'Product', quantity: 1, unitPrice: scenario.itemTotal, total: scenario.itemTotal }],
      discount: 8000, total: 60000,
    });
    assert.ok(text.includes(`Subtotal base: ${formatCurrency(68000)}`));
    assert.ok(text.includes(`Ajuste aplicado: ${formatCurrency(8000)}`));
    assert.ok(text.includes(`Total: ${formatCurrency(60000)}`));
    assert.ok(!text.includes(formatCurrency(52000)));
    assert.ok(!text.includes('Recargo manual'));
    assert.ok(!text.includes('Tarifa de domicilio'));
  });
}

test('legacy WhatsApp receipt text does not acquire zero-valued financial rows', () => {
  const text = buildReceiptWhatsAppMessage(base);
  assert.ok(!text.includes('Recargo manual'));
  assert.ok(!text.includes('Tarifa de domicilio'));
});

test('thermal HTML and WhatsApp text retain cents for products, fees, adjustments and final totals', async () => {
  const data: ThermalReceiptData = {
    ...base,
    items: [{ name: 'Product', quantity: 1, unitPrice: 35000.1, total: 35000.1 }],
    deliveryFee: 6000.15, manualCharge: 0.25, discount: 0.1, subtotal: 41000.5, total: 41000.4,
    payments: [{ name: 'Cash', amount: 41000.4, receivedAmount: 42000.5, changeAmount: 1000.1 }],
  };
  const html = await printHtml(data);
  assert.ok(html.includes('1 x COP\u00a035.000,1'));
  for (const row of [
    '<span>Subtotal productos</span><strong>COP\u00a035.000,1</strong>',
    '<span>Tarifa de domicilio</span><strong>COP\u00a06.000,15</strong>',
    '<span>Recargo manual</span><strong>COP\u00a00,25</strong>',
    '<span>Subtotal base</span><strong>COP\u00a041.000,5</strong>',
    '<span>Ajuste aplicado</span><strong>COP\u00a00,1</strong>',
    '<span>Total</span><strong>COP\u00a041.000,4</strong>',
  ]) assert.ok(html.includes(row), row);
  assert.ok(html.includes('COP\u00a042.000,5'));
  assert.ok(html.includes('COP\u00a01.000,1'));

  const text = buildReceiptWhatsAppMessage(data);
  assert.ok(text.includes('Subtotal productos: COP\u00a035.000,1'));
  assert.ok(text.includes('Tarifa de domicilio: COP\u00a06.000,15'));
  assert.ok(text.includes('Recargo manual: COP\u00a00,25'));
  assert.ok(text.includes('Subtotal base: COP\u00a041.000,5'));
  assert.ok(text.includes('Ajuste aplicado: COP\u00a00,1'));
  assert.ok(text.includes('Total: COP\u00a041.000,4'));
});

test('discount-only WhatsApp text retains a fractional discount and fractional final total', () => {
  const text = buildReceiptWhatsAppMessage({
    ...base, items: [{ name: 'Product', quantity: 1, unitPrice: 35000.1, total: 35000.1 }],
    subtotal: 35000.1, discount: 0.25, total: 34999.85,
  });
  assert.ok(text.includes('Subtotal base: COP\u00a035.000,1'));
  assert.ok(text.includes('Ajuste aplicado: COP\u00a00,25'));
  assert.ok(text.includes('Total: COP\u00a034.999,85'));
});
