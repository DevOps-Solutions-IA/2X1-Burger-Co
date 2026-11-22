import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const page = readFileSync(new URL('../src/app/(app)/pos/page.tsx', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../src/features/settings/WhatsAppSettingsPanel.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('page.tsx', page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(predicate, node = ast) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, child => find(predicate, child));
}
function evaluate(expression, context = {}) {
  const source = ts.transpileModule(`globalThis.result = (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, context);
  return context.result;
}
function canonical(lastReceipt, data, extra = {}) {
  const declaration = find(node => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'canonicalReceiptPhone');
  assert.ok(declaration?.initializer, 'POS must bind the canonical receipt phone explicitly');
  return evaluate(declaration.initializer.getText(ast), { lastReceipt, checkoutOrder: { data }, ...extra });
}

test('receipt canonical phone comes only from the matching completed sale, never the current draft or business', () => {
  const receipt = { saleId: 'sale-1' };
  const data = { sale: { id: 'sale-1', customerPhone: ' 3000001999 ' } };
  assert.equal(canonical(receipt, data), '3000001999');
  for (const value of [undefined, {}, { sale: null }, { sale: { id: 'another-sale', customerPhone: '3000001999' } },
    { sale: { id: 'sale-1' } }, { sale: { id: 'sale-1', customerPhone: null } },
    { sale: { id: 'sale-1', customerPhone: '' } }, { sale: { id: 'sale-1', customerPhone: 3000001999 } },
    { sale: { id: 'sale-1', customerPhone: '   ' } }]) {
    assert.equal(canonical(receipt, value, { customerPhone: '3000001888', receiptSettings: { phone: '3000001777' } }), null);
  }
  assert.equal(canonical(null, data), null);
});

test('POS mounts the sale-keyed modal and its single existing hook, never sends or changes checkout on opening', () => {
  assert.match(page, /import \{ PosWhatsappReceiptModal \} from '@\/features\/pos\/PosWhatsappReceiptModal'/);
  const modal = find(node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'PosWhatsappReceiptModal');
  assert.ok(modal, 'POS must mount the existing receipt modal');
  const source = modal.getText(ast);
  assert.match(source, /key=\{lastReceipt.saleId\}/);
  assert.match(source, /lastReceipt=\{lastReceipt\}/);
  assert.match(source, /canonicalCustomerPhone=\{canonicalReceiptPhone\}/);
  assert.match(source, /receiptWhatsappPhone=\{receiptWhatsappPhone\}/);
  assert.match(source, /onReceiptWhatsappPhoneChange=\{setReceiptWhatsappPhone\}/);
  assert.match(page, /lastReceipt && receiptWhatsappSaleId === lastReceipt.saleId/);
  assert.doesNotMatch(page, /usePosWhatsappReceipt\(|\/whatsapp\/sales\/|send-receipt|whatsapp\/session/);
  const receiptModal = readFileSync(new URL('../src/features/pos/PosWhatsappReceiptModal.tsx', import.meta.url), 'utf8');
  assert.equal((receiptModal.match(/usePosWhatsappReceipt\(/g) ?? []).length, 1);
  const button = find(node => ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'Button' &&
    node.openingElement.attributes.properties.some(attr => ts.isJsxAttribute(attr) && attr.name.getText(ast) === 'data-testid' &&
      attr.initializer?.getText(ast) === '"pos-whatsapp-receipt-open"'));
  assert.ok(button, 'receipt request must be explicitly operator-opened');
  const attribute = name => button.openingElement.attributes.properties.find(attr => attr.name?.getText(ast) === name).initializer.expression.getText(ast);
  for (const phone of [null, '3000001999']) {
    const changes = [];
    const context = { lastReceipt: { saleId: 'sale-1' }, canonicalReceiptPhone: phone,
      setReceiptWhatsappPhone: value => changes.push(['phone', value]), setReceiptWhatsappSaleId: value => changes.push(['sale', value]) };
    assert.equal(evaluate(attribute('disabled'), context), phone === null);
    evaluate(attribute('onClick'), context)();
    assert.deepEqual(changes, phone ? [['phone', phone], ['sale', 'sale-1']] : []);
  }
  assert.match(page, /No hay teléfono canónico en la venta actual[\s\S]*solicitud de WhatsApp está bloqueada/);
});

test('settings mounts approvals under read permission, outside preference form; approval contract stays PATCH and CAS', () => {
  assert.match(settings, /import \{ TransactionalWhatsappApprovals \} from '\.\/TransactionalWhatsappApprovals'/);
  assert.match(settings, /!canRead[\s\S]*<WhatsAppSystemChannel\s*\/>[\s\S]*<\/form>[\s\S]*<TransactionalWhatsappApprovals\s*\/>[\s\S]*<\/>\}/);
  const component = readFileSync(new URL('../src/features/settings/TransactionalWhatsappApprovals.tsx', import.meta.url), 'utf8');
  assert.match(component, /\/settings\/whatsapp\/approvals\/\$\{encodeURIComponent\(row.id\)\}\/approve/);
  assert.match(component, /method: 'PATCH'/);
  assert.match(component, /expectedVersion: row.version, confirmed: true/);
  assert.doesNotMatch(component, /method: 'POST'|features\/sofia|sendTextMessage|test-send/);
});
