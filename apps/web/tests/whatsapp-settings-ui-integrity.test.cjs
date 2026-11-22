'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '../..');
const load = path => readFileSync(resolve(root, path), 'utf8');

test('Configuración de WhatsApp no muestra el diagnóstico interno de avisos operativos', () => {
  const panel = load('web/src/features/settings/WhatsAppSettingsPanel.tsx');
  assert.doesNotMatch(panel, /WhatsAppOperationalReadiness/);
  assert.match(panel, /<WhatsAppSystemChannel\s*\/>/);
  assert.match(panel, /<TransactionalWhatsappApprovals\s*\/>/);
});

test('el selector de grupo se sitúa inmediatamente debajo de Cierre de caja', () => {
  const panel = load('web/src/features/settings/WhatsAppSettingsPanel.tsx');
  assert.match(panel, /cashClose:\s*'Cierre de caja'/);
  assert.match(panel, /usage\s*===\s*'cashClose'\s*\?\s*<WhatsAppClosingGroupSelector\s*\/>/);
  assert.match(panel, /whatsappUsageKeys\.map\(usage/);
});

test('el selector solo expone identificadores opacos y no promete envío', () => {
  const selector = load('web/src/features/settings/WhatsAppClosingGroupSelector.tsx');
  assert.match(selector, /id:\s*z\.string\(\)\.regex\(\/\^\[0-9a-f\]\{64\}\$\//);
  assert.match(selector, /sendingAuthorized:\s*z\.literal\(false\)/);
  assert.match(selector, /Seleccionar grupo del cierre de caja/);
  assert.match(selector, /no se ha autorizado ni realizado ningún envío/i);
});

test('la API de grupos solo lee para administradores o supervisores y escribe con permiso admin', () => {
  const controller = load('api/src/modules/whatsapp-channel/whatsapp-closing-group.controller.ts');
  assert.match(controller, /@Controller\('settings\/whatsapp\/channel\/closing-group'\)/);
  assert.match(controller, /@Roles\('admin', 'supervisor'\)/);
  assert.match(controller, /@Permissions\('settings.read'\)/);
  assert.match(controller, /@Roles\('admin'\)/);
  assert.match(controller, /@Permissions\('settings.update'\)/);
});

test('el backend comprueba grupo real de la cuenta, versión de CAS y no autoriza envíos', () => {
  const service = load('api/src/modules/whatsapp-channel/whatsapp-closing-group.service.ts');
  assert.match(service, /listConnectedGroupsReadOnly\(\)/);
  assert.match(service, /GROUP_NOT_IN_CONNECTED_ACCOUNT/);
  assert.match(service, /GROUP_SELECTION_REVISION_CONFLICT/);
  assert.match(service, /sendingAuthorized:\s*false/);
});
