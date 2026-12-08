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
  assert.doesNotMatch(panel, /<TransactionalWhatsappApprovals/);
  assert.match(panel, /<AutomaticWhatsappNotices /);
});

test('el grupo, la política y el historial aparecen en los avisos automáticos', () => {
  const panel = load('web/src/features/settings/AutomaticWhatsappNotices.tsx');
  assert.match(panel, /<WhatsAppClosingGroupSelector /);
  assert.match(panel, /noticeServices/);
  assert.match(panel, /Historial de avisos/);
  assert.doesNotMatch(panel, /Aprobar solicitud/);
});

test('el selector solo expone identificadores opacos y no promete envío', () => {
  const selector = load('web/src/features/settings/WhatsAppClosingGroupSelector.tsx');
  assert.match(selector, /id:\s*z\.string\(\)\.regex\(\/\^\[0-9a-f\]\{64\}\$\//);
  assert.match(selector, /sendingAuthorized:\s*z\.literal\(false\)/);
  assert.match(selector, /Seleccionar grupo del cierre de caja/);
  assert.match(selector, /No se ha realizado ningún envío/i);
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


test('el grupo pendiente no muestra nombres de selecciones históricas y requiere confirmación', () => {
  const selector = load('web/src/features/settings/WhatsAppClosingGroupSelector.tsx');
  assert.doesNotMatch(selector, /Selección anterior:/);
  assert.match(selector, /Confirma el grupo de cierres de la cuenta conectada/);
  assert.match(selector, /status\?\.connected && status.selectedGroupId && !status.needsReverification/);
  assert.match(selector, /setSaved\(data.connected && !data.needsReverification && Boolean\(data.selectedGroupId\)\)/);
});

test('las secciones de configuración conservan accesos directos y cinco servicios comerciales separados del agente', () => {
  const settings = load('web/src/app/(app)/settings/page.tsx');
  const panel = load('web/src/features/settings/WhatsAppSettingsPanel.tsx');
  for (const id of ['negocio','operacion','proteccion']) assert.match(settings,new RegExp(`id="${id}"`));
  assert.match(settings, /Secciones de configuración/);
  assert.match(panel, /<AutomaticWhatsappNotices /);
  assert.match(panel, /Guardar preferencia de SOFIA/);
  const services = load('web/src/features/settings/automatic-whatsapp-notices.ts');
  for (const service of ['PURCHASE', 'PAYMENT', 'TAKEAWAY_SERVED', 'DELIVERY_KITCHEN_EXIT', 'CASH_CLOSED']) {
    assert.match(services, new RegExp(service));
  }
});


test('la respuesta incierta al guardar reconcilia con lectura y nunca repite la escritura', () => {
  const selector = load('web/src/features/settings/WhatsAppClosingGroupSelector.tsx');
  const recovery = selector.slice(selector.indexOf('onError: async'), selector.indexOf('if (!canRead)'));
  assert.match(recovery, /await query.refetch/);
  assert.match(recovery, /fresh.isSuccess/);
  assert.match(recovery, /data.selectedGroupId === input.groupId/);
  assert.match(recovery, /data.revision > input.expectedRevision/);
  assert.match(recovery, /!data.needsReverification/);
  assert.doesNotMatch(recovery, /select.mutate|method: 'POST'/);
  assert.match(selector, /saved && verified && !draftId/);
});

test('los historiales están paginados sin eliminar registros y la configuración técnica es secundaria', () => {
  const panel = load('web/src/features/settings/AutomaticWhatsappNotices.tsx');
  assert.match(panel, /const HISTORY_PAGE_SIZE = 5/);
  assert.match(panel, /history\.slice\(activeHistoryPage \* HISTORY_PAGE_SIZE/);
  assert.match(panel, /rows\.slice\(active \* HISTORY_PAGE_SIZE/);
  assert.match(panel, /recent\.map/);
  assert.doesNotMatch(panel, /query\.data\.history\.map/);
  assert.match(panel, /<HistoryPager count=\{history\.length\}/);
  assert.match(panel, /<HistoryPager count=\{rows\.length\}/);
  assert.match(panel, /Configuración avanzada/);
  assert.match(panel, /No requieren aprobación individual/);
  assert.doesNotMatch(panel, /Política de destinatarios|Destinatarios y límites/);
  assert.match(panel, /al número de WhatsApp del pedido o la venta, aunque no exista un chat previo/);
  assert.doesNotMatch(panel, /Alcance de los avisos|IDs de clientes autorizados/);
  const group = load('web/src/features/settings/WhatsAppClosingGroupSelector.tsx');
  assert.doesNotMatch(group, /Pendiente de autorización de envío/);
  assert.match(group, /Envío automático al cerrar caja/);
});

test('CRM customer detail has no affirmative permission workflow for service notifications', () => {
  const navigation = load('web/src/features/sofia/navigation.ts');
  const detail = load('web/src/app/(app)/sofia/crm/customers/[customerId]/page.tsx');
  const preferences = load('web/src/features/sofia/crm/customer-360/ContactPreferences.tsx');
  assert.doesNotMatch(navigation, /label: 'Consentimientos'/);
  assert.doesNotMatch(detail, /ConsentsPanel/);
  assert.doesNotMatch(preferences, /GrantOptIn|Otorgar consentimiento/);
  assert.match(preferences, /solicitud expresa/);
  assert.match(preferences, /useSofiaCrmRevokeOptIn/);
});
