import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('POS reads sale notices by committed sale ID and keeps printing independent', () => {
  const pos = read('../src/app/(app)/pos/page.tsx');
  assert.match(pos, /const completedReceipt = !activeOrderId && !selectedPaidOrderId && cart.length === 0 \? lastReceipt : null/);
  assert.match(pos, /<PosSaleNoticeStatus saleId=\{completedReceipt.saleId\}/);
  assert.match(pos, /openSaleReceiptPdf\(receipt.saleId\)/);
  assert.doesNotMatch(pos, /canonicalReceiptPhone|<PosWhatsappReceiptModal|<PosCustomerNotificationButton|send-receipt/);
});

test('POS offers a separate reminder only after provider acceptance and cooldown', () => {
  const notices = read('../src/features/pos/PosAutomaticNotice.tsx');
  assert.match(notices, /\['ACCEPTED', 'DELIVERED'\].includes\(original.status\)/);
  assert.match(notices, /5 \* 60_000/);
  assert.match(notices, /Enviar recordatorio/);
  assert.match(notices, /body: JSON.stringify\(\{\}\)/);
});

test('Settings offers automatic policy and read-only history without mounting message approvals', () => {
  const settings = read('../src/features/settings/WhatsAppSettingsPanel.tsx');
  const automatic = read('../src/features/settings/AutomaticWhatsappNotices.tsx');
  assert.match(settings, /!canRead[\s\S]*<AutomaticWhatsappNotices scope=\{scope\} canWrite=\{canWrite\}/);
  assert.doesNotMatch(settings, /TransactionalWhatsappApprovals/);
  assert.match(automatic, /settings\/whatsapp\/approvals\/history/);
  assert.doesNotMatch(automatic, /\/approve\b|Aprobar solicitud/);
  assert.match(automatic, /method: 'PATCH'.*expectedRevision: revision/s);
});
