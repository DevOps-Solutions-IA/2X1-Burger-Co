import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const root = new URL('../src/', import.meta.url);
function load(file, overrides = {}) {
  const record = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(dependency => {
    if (Object.hasOwn(overrides, dependency)) return overrides[dependency];
    if (dependency === './operations') return load('features/sofia/validation/operations.ts', overrides);
    if (dependency === './labels') return load('features/sofia/validation/labels.ts', overrides);
    return require(dependency);
  }, record, record.exports);
  return record.exports;
}
const labels = () => load('features/sofia/validation/labels.ts');
const operations = () => load('features/sofia/validation/operations.ts');

test('known statuses translate and unknown values never leak implementation text or imply completion', () => {
  const l = labels();
  assert.equal(l.secureCommandStatusLabel('APPROVAL_REQUIRED'), 'Pendiente de aprobación');
  assert.equal(l.secureCommandStatusLabel('CLAIMED'), 'En proceso');
  assert.equal(l.secureCommandStatusLabel('FUTURE_STATUS'), 'Estado no reconocido');
  assert.equal(l.secureCommandTypeLabel('FUTURE_COMMAND'), 'Acción por revisar');
  assert.equal(l.caseStatusLabel('FUTURE_CASE'), 'Estado no reconocido');
  assert.equal(l.formatCaseCategory('DELIVERY_PROBLEM'), 'Problema con el domicilio');
  assert.equal(l.formatCaseCategory('INTERNAL_PRIVATE_DETAIL'), 'Otra consulta');
});

test('case state authority remains linear and unknown statuses cannot transition', () => {
  const l = labels();
  for (const [from, to] of [['OPEN', 'HUMAN_REQUIRED'], ['HUMAN_REQUIRED', 'HUMAN_TAKEN'],
    ['HUMAN_TAKEN', 'RESOLVED'], ['RESOLVED', 'CLOSED'], ['CLOSED', null], ['UNKNOWN', null]]) {
    assert.equal(l.nextCaseStatus(from), to);
  }
  for (const status of ['RECEIVED', 'APPROVED', 'CLAIMED', 'EXECUTING', 'SUCCEEDED', 'FAILED', 'REJECTED', 'EXPIRED']) {
    assert.equal(l.isSecureCommandActionable(status), false);
  }
  assert.equal(l.isSecureCommandActionable('APPROVAL_REQUIRED'), true);
});

test('operational reason, origin and event labels have safe truthful fallbacks', () => {
  const o = operations();
  assert.equal(o.operationCodeLabel('SOFIA_COMMAND_POLICY_BLOCKED'), 'Acción bloqueada por los controles de seguridad');
  assert.equal(o.operationCodeLabel('UNKNOWN_RESULT'), 'Resultado sin confirmar');
  assert.equal(o.operationCodeLabel('UNKNOWN_PRODUCT'), 'Producto sin identificar');
  assert.equal(o.operationCodeLabel('PASS_ALL_RULES'), 'Revisión de reglas aprobada');
  assert.equal(o.operationCodeLabel('PRIVATE_INTERNAL_CODE'), 'Detalle disponible en el registro técnico');
  assert.equal(o.operationSourceLabel('WHATSAPP'), 'WhatsApp');
  assert.equal(o.operationSourceLabel('PRIVATE_SOURCE'), 'Origen registrado');
  assert.equal(o.caseEventLabel('HUMAN_TAKEOVER'), 'Atención asumida');
  assert.equal(o.caseEventLabel('PRIVATE_EVENT'), 'Actualización del caso');
});

test('mutation errors translate policy, stale data and permissions without exposing raw server errors', () => {
  const o = operations();
  assert.match(o.operationErrorMessage(new Error('SOFIA_COMMAND_APPROVAL_INVALID')), /aprobación/i);
  assert.match(o.operationErrorMessage({ status: 403 }), /permisos/i);
  assert.match(o.operationErrorMessage({ status: 401 }), /sesión/i);
  assert.match(o.operationErrorMessage({ status: 409 }), /actualiz/i);
  assert.equal(o.operationErrorMessage(new Error('secret token=private')), 'No se pudo confirmar la acción. Revisa el estado antes de volver a intentarlo.');
});

test('case identifiers match server validation; no invented resolution or financial action', () => {
  const { isCaseAuditCode } = operations();
  for (const value of ['OPERATOR_TOOK_CASE', 'REVISION_OPERADOR', 'case/review:v1', 'a'.repeat(200)]) assert.equal(isCaseAuditCode(value), true);
  for (const value of ['', ' ', 'dos palabras', 'resolución', '<script>', 'a'.repeat(201)]) assert.equal(isCaseAuditCode(value), false);
});

test('performance uses operational reasons and never advertises approval as successful execution', () => {
  const source = readFileSync(new URL('app/(app)/sofia/performance/page.tsx', root), 'utf8');
  assert.match(source, /operationCodeLabel\(reason.key\)/);
  assert.doesNotMatch(source, /Tasa de éxito|tasa de éxito real|title="Inbound"|title="Outbound"/);
  assert.match(source, /no confirma envíos/i);
  assert.match(source, /puede incluir pruebas y operación/);
});

function harness({ kind = 'commands', status, pending = false, selected = true, listState = {}, detailState = {} } = {}) {
  let state = [];
  const calls = [];
  const messages = [];
  const command = { id: 'command-1', commandType: 'SOFIA_SEND_WHATSAPP', status: status ?? 'APPROVAL_REQUIRED',
    scope: 'PRIVATE_SCOPE', source: 'WHATSAPP', actorId: 'actor-123456789', actorType: 'SYSTEM',
    targetType: 'PRIVATE_TARGET', targetId: 'reference-123456789', claimedAt: null, completedAt: null,
    expiresAt: '2999-01-01T00:00:00Z', version: 7, result: null };
  const serviceCase = { id: 'case-1', status: status ?? 'HUMAN_TAKEN', version: 9, category: 'DELIVERY_PROBLEM',
    source: 'WHATSAPP', updatedAt: '2026-11-16T12:00:00Z', customer: null, assignedActor: null, events: [] };
  const mutation = name => ({ isPending: pending, mutate: (input, options) => calls.push({ name, input, options }) });
  const block = tag => function TestBlock({ children, ...props }) { return React.createElement(tag, props, children); };
  class ApiError extends Error { constructor(message, code) { super(message); this.status = code; } }
  const overrides = {
    react: { ...React, useState: initial => [state.length ? state.shift() : initial, () => {}] },
    sonner: { toast: Object.fromEntries(['success', 'info', 'error'].map(tone => [tone, text => messages.push({ tone, text })])) },
    '@/lib/api': { ApiError },
    '@tanstack/react-query': { useQueryClient: () => ({ refetchQueries: async () => {} }) },
    '@/lib/format': { formatDateTime: value => value ?? 'Sin fecha' },
    '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
    '@/components/ui/card': { Card: block('section') },
    '@/components/ui/button': { Button: block('button') },
    '@/components/ui/input': { Input: block('input') },
    '@/components/ui/select': { Select: block('select') },
    '@/components/ui/badge': { Badge: ({ children }) => React.createElement('span', null, children) },
    '@/components/ui/skeleton': { Skeleton: () => null },
    '@/features/sofia/contracts': { secureCommandStatusSchema: { options: ['APPROVAL_REQUIRED', 'APPROVED'] },
      secureCommandTypeSchema: { options: ['SOFIA_SEND_WHATSAPP'] } },
    '@/features/sofia/queries': {
      useSecureCommands: input => { calls.push({ name: 'list', input }); return { data: { items: [command], total: 1, page: 1, limit: 10 }, ...listState }; },
      useSecureCommand: () => ({ data: { command, approvals: [] }, ...detailState }),
      useSecureCommandApprove: () => mutation('approve'), useSecureCommandReject: () => mutation('reject'),
      useSofiaCustomerServiceCases: input => { calls.push({ name: 'list', input }); return { data: { items: [serviceCase], total: 1, page: 1, limit: 10 }, ...listState }; },
      useSofiaCustomerServiceCase: () => ({ data: serviceCase, ...detailState }),
      useSofiaCustomerServiceTransition: () => mutation('transition'),
    },
  };
  const boundary = load('components/sofia/QueryStateBoundary.tsx', overrides).QueryStateBoundary;
  overrides['@/components/sofia'] = {
    QueryStateBoundary: boundary, toneFromCommandStatus: () => 'pending',
    EmptyStrip: ({ title, description }) => React.createElement('p', null, title, description),
    StatusBadge: ({ label }) => React.createElement('span', null, label), Pager: () => null,
  };
  const panels = load(`features/sofia/validation/${kind === 'commands' ? 'CommandsPanel' : 'CasesPanel'}.tsx`, overrides);
  state = kind === 'commands' ? [1, '', '', selected ? command.id : null] : [1, '', '', selected ? serviceCase.id : null];
  const tree = (panels.CommandsPanel ?? panels.CasesPanel)();
  function find(node, predicate) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) { for (const item of node) { const found = find(item, predicate); if (found) return found; } return null; }
    if (predicate(node)) return node;
    return find(node.props?.children, predicate);
  }
  const detail = find(tree, node => node.type?.name === (kind === 'commands' ? 'CommandDetail' : 'CaseDetail'));
  return { tree, calls, messages, command, serviceCase,
    form(testId, values) {
      state = values;
      const card = detail.type(detail.props);
      const boundaryNode = card.props.children;
      const content = boundaryNode.props.children(boundaryNode.props.data);
      return find(content, node => node.props?.['data-testid'] === testId);
    },
    render: () => renderToStaticMarkup(tree),
  };
}
const submit = form => form.props.onSubmit({ preventDefault() {} });

test('approval and rejection retain canonical payloads; only server-confirmed approvals show success', () => {
  const h = harness();
  submit(h.form('sofia-validation-command-approve-form', [' REVIEWED ', ' POLICY_V1 ', '']));
  const approve = h.calls.find(call => call.name === 'approve');
  assert.deepEqual(approve.input, { id: 'command-1', reasonCode: 'REVIEWED', policyReference: 'POLICY_V1' });
  approve.options.onSuccess({ status: 'APPROVED' });
  assert.match(h.messages[0].text, /no se ejecuta/);
  approve.options.onSuccess({ status: 'REJECTED' });
  assert.equal(h.messages[1].tone, 'info');
  submit(h.form('sofia-validation-command-reject-form', ['', '', ' NOT_ALLOWED ']));
  assert.deepEqual(h.calls.find(call => call.name === 'reject').input, { id: 'command-1', reasonCode: 'NOT_ALLOWED' });
  approve.options.onError(new Error('SOFIA_COMMAND_POLICY_BLOCKED'));
  assert.equal(h.messages.at(-1).tone, 'error');
  assert.match(h.messages.at(-1).text, /bloqueada/);
});

test('pending requests block both approval and rejection and nonactionable statuses have no forms', () => {
  const h = harness({ pending: true });
  submit(h.form('sofia-validation-command-approve-form', ['REVIEWED', 'POLICY', '']));
  submit(h.form('sofia-validation-command-reject-form', ['', '', 'REJECTED']));
  assert.equal(h.calls.filter(call => call.name === 'approve' || call.name === 'reject').length, 0);
  for (const status of ['APPROVED', 'EXECUTING', 'SUCCEEDED', 'FAILED', 'REJECTED', 'EXPIRED']) {
    assert.equal(harness({ status }).form('sofia-validation-command-approve-form', ['', '', '']), null);
  }
  const expired = harness();
  expired.command.expiresAt = '2000-01-01T00:00:00Z';
  assert.equal(expired.form('sofia-validation-command-approve-form', ['', '', '']), null);
});

test('case transition preserves authoritative version/status and UUID; resolution does not claim financial effects', () => {
  const h = harness({ kind: 'cases' });
  submit(h.form('sofia-validation-case-transition-form', [' OPERATOR_REVIEW ', ' VERIFIED_RESOLUTION ']));
  const request = h.calls.find(call => call.name === 'transition');
  assert.deepEqual({ ...request.input, idempotencyKey: 'UUID' }, { caseId: 'case-1', expectedVersion: 9,
    fromStatus: 'HUMAN_TAKEN', toStatus: 'RESOLVED', idempotencyKey: 'UUID', reasonCode: 'OPERATOR_REVIEW', resolutionCode: 'VERIFIED_RESOLUTION' });
  assert.match(request.input.idempotencyKey, /^[a-f0-9-]{36}$/i);
  request.options.onSuccess({ state: 'DETERMINISTIC_REPLAY', serviceCase: { status: 'RESOLVED' } });
  assert.equal(h.messages[0].tone, 'info');
  assert.match(h.messages[0].text, /ya registrado/);
  request.options.onError({ status: 409 });
  assert.equal(h.messages.at(-1).tone, 'error');
});

test('case pending, invalid codes and missing resolution cannot submit; closed case has no mutation form', () => {
  for (const setup of [{ pending: true, values: ['REVIEW', 'RESOLVED'] },
    { values: ['two words', 'RESOLVED'] }, { values: ['REVIEW', ''] }]) {
    const h = harness({ kind: 'cases', pending: setup.pending });
    submit(h.form('sofia-validation-case-transition-form', setup.values));
    assert.equal(h.calls.filter(call => call.name === 'transition').length, 0);
  }
  assert.equal(harness({ kind: 'cases', status: 'CLOSED' }).form('sofia-validation-case-transition-form', ['', '']), null);
});

test('list loading/error/empty states are truthful and hide raw server diagnostics', () => {
  for (const kind of ['commands', 'cases']) {
    const loading = harness({ kind, selected: false, listState: { isLoading: true } }).render();
    assert.match(loading, /role="status"/);
    const error = harness({ kind, selected: false, listState: { isError: true, error: new Error('PRIVATE_BACKEND_MESSAGE') } }).render();
    assert.match(error, /role="alert"/);
    assert.doesNotMatch(error, /PRIVATE_BACKEND_MESSAGE/);
    const empty = harness({ kind, selected: false, listState: { data: { items: [], total: 0, page: 1, limit: 10 } } }).render();
    assert.match(empty, /Sin solicitudes|No hay casos/);
    assert.doesNotMatch(empty, /PRIVATE_SCOPE/);
  }
});

test('selected records remount independent forms and primary rows use operational labels', () => {
  for (const kind of ['commands', 'cases']) {
    const html = harness({ kind }).render();
    const primary = html.replace(/<details[\s\S]*?<\/details>/g, '').replace(/<[^>]*>/g, '');
    assert.doesNotMatch(primary, /PRIVATE_SCOPE|PRIVATE_TARGET|HUMAN_TAKEN|APPROVAL_REQUIRED|DELIVERY_PROBLEM|reasonCode|policyReference/);
    const source = readFileSync(new URL(`features/sofia/validation/${kind === 'commands' ? 'CommandsPanel' : 'CasesPanel'}.tsx`, root), 'utf8');
    assert.match(source, /key=\{selectedId\}/);
  }
});
