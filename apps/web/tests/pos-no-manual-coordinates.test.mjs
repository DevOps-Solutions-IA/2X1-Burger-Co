import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the POS address form has no operator coordinate menu or manual latitude/longitude fields', () => {
  const panel = readFileSync(new URL('../src/features/pos/PosDeliveryPanel.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../src/app/(app)/pos/page.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(panel, /Usar coordenadas confirmadas|pos-delivery-latitude|pos-delivery-longitude|pos-delivery-confirm-point/);
  assert.doesNotMatch(panel + page, /onConfirmDeliveryCoordinates/);
  assert.match(panel, /onSelectDeliverySuggestion/);
});
