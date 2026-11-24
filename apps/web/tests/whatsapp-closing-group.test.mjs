import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../src/features/settings/', import.meta.url);
const settings = readFileSync(new URL('WhatsAppSettingsPanel.tsx', root), 'utf8');
const selector = readFileSync(new URL('WhatsAppClosingGroupSelector.tsx', root), 'utf8');

test('selector de grupo aparece inmediatamente debajo del uso Cierre de caja', () => {
  assert.match(settings, /cashClose: 'Cierre de caja'/);
  assert.match(settings, /usage === 'cashClose' \? <WhatsAppClosingGroupSelector/);
  assert.ok(settings.indexOf("usage === 'cashClose'") > settings.indexOf('whatsappUsageKeys.map'));
  assert.match(selector, /data-testid="whatsapp-cash-close-group-selector"/);
  assert.match(selector, /Grupo para cierre de caja/);
  assert.doesNotMatch(settings, /<WhatsAppOperationalReadiness/);
});

test('selector solo configura destino; no envía ni activa SOFIA', () => {
  assert.match(selector, /sendingAuthorized: z.literal\(false\)/);
  assert.match(selector, /expectedRevision: status.revision/);
  assert.match(selector, /canWrite && status\?\.connected/);
  assert.match(selector, /Seleccionar grupo del cierre de caja/);
  assert.doesNotMatch(selector, /sendTextMessage|sendApproved|test-send|sofia\/activate|groupAcceptInvite|whatsapp\/daily-close\/.*send/);
});
