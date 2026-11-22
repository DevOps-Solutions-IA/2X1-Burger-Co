import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = path.resolve(import.meta.dirname, '../src');
const empty = { data: [], pagination: { page: 1, limit: 10, total: 0, pages: 0 } };
function harness(queryOverrides = {}) {
  const state = [];
  const calls = [];
  let cursor = 0;
  const query = { data: empty, isLoading: false, isError: false, isFetching: false, refetch() { calls.push(['refetch']); } };
  const mutation = { isPending: false, isError: false, isSuccess: false, mutate(...args) { calls.push(args); } };
  const queries = new Proxy({}, { get: (_, key) => queryOverrides[key] ?? (() => /Create|Update|Assign|Grant|Revoke|Record|Transition|Attempt/.test(String(key)) ? mutation : query) });
  const hooks = { ...React, useEffect() {}, useMemo: fn => fn(), useRef: value => ({ current: value }),
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
  };
  const cache = new Map();
  const shared = {
    QueryStateBoundary: ({ data, isError, isLoading, children }) => isError || isLoading || !data ? React.createElement('p', null, 'No disponible') : children(data),
    StatusBadge: ({ label }) => React.createElement('span', null, label),
    StatCard: ({ label, value, hint }) => React.createElement('div', null, `${label}: ${value}`, hint),
    Pager: props => React.createElement('nav', { 'data-testid': props['data-testid'] }, React.createElement('button', { onClick: props.onNext }, 'Siguiente')),
  };
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    const require = createRequire(file);
    const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(name => {
      if (name === 'react') return hooks;
      if (name === '@/features/sofia/queries') return queries;
      if (name === '@/components/sofia') return shared;
      if (name === '@tanstack/react-query') return { useQueryClient: () => ({ invalidateQueries: input => calls.push(['invalidate', input]) }) };
      if (name === '@/lib/api') return { ApiError: class ApiError extends Error {} };
      if (name === 'sonner') return { toast: { success() {}, error() {} } };
      if (name === 'next/link') return ({ children, ...props }) => React.createElement('a', props, children);
      if (!name.startsWith('.') && !name.startsWith('@/')) return require(name);
      const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : path.resolve(path.dirname(file), name);
      return load(['.ts', '.tsx'].map(ext => base + ext).find(existsSync) ?? base);
    }, module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  }
  function tree(relative, name, props = {}) { cursor = 0; return load(path.join(root, relative))[name](props); }
  return { calls, state, tree, html: (relative, name, props) => renderToStaticMarkup(tree(relative, name, props)), load };
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  return [node.props?.children].flat(Infinity).map(child => find(child, predicate)).find(Boolean);
}
const byId = (node, id) => find(node, item => item.props?.['data-testid'] === id);
const submit = tree => find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} });
const crm = 'features/sofia/crm/';

test('task and campaign KPIs distinguish unavailable data from a genuine zero', () => {
  for (const [hook, component] of [['useSofiaCrmTasks', 'tasks/TasksView'], ['useSofiaCrmCampaigns', 'campaigns/CampaignsView']]) {
    const h = harness({ [hook]: () => ({ data: undefined, isError: true, isLoading: false }) });
    const html = h.html(`${crm}${component}.tsx`, component.split('/')[1]);
    assert.match(html, /No disponible/);
    assert.doesNotMatch(html, /totales: 0/);
  }
});

test('task creation uses a real customer picker and a stable uppercase source reference across retries', () => {
  const h = harness();
  let tree = h.tree(`${crm}tasks/CreateTaskForm.tsx`, 'CreateTaskForm');
  const picker = find(tree, node => node.type?.name === 'CustomerPicker');
  assert.ok(picker, 'must select an existing masked CRM customer');
  picker.props.onSelect('customer-existing', 'Cliente');
  byId(tree, 'sofia-crm-tasks-input-title').props.onChange({ target: { value: 'Seguimiento' } });
  tree = h.tree(`${crm}tasks/CreateTaskForm.tsx`, 'CreateTaskForm');
  submit(tree); submit(tree);
  const [first, second] = h.calls;
  assert.equal(first[0].customerId, 'customer-existing');
  assert.match(first[0].source, /^[A-Z][A-Z0-9_]+$/);
  assert.equal(first[0].sourceReference, second[0].sourceReference);
  assert.ok(first[0].sourceReference);
});

test('each saved note gets a new reference, while retrying the same draft preserves its reference', () => {
  const h = harness();
  let tree = h.tree(`${crm}customer-360/NotesPanel.tsx`, 'NotesPanel', { customerId: 'customer-existing' });
  byId(tree, 'sofia-customer360-note-input').props.onChange({ target: { value: 'Primera nota' } });
  tree = h.tree(`${crm}customer-360/NotesPanel.tsx`, 'NotesPanel', { customerId: 'customer-existing' });
  submit(tree); submit(tree);
  const first = h.calls[0];
  assert.notEqual(first[0].sourceReference, 'customer-existing');
  assert.equal(first[0].sourceReference, h.calls[1][0].sourceReference);
  first[1].onSuccess();
  tree = h.tree(`${crm}customer-360/NotesPanel.tsx`, 'NotesPanel', { customerId: 'customer-existing' });
  byId(tree, 'sofia-customer360-note-input').props.onChange({ target: { value: 'Segunda nota' } });
  tree = h.tree(`${crm}customer-360/NotesPanel.tsx`, 'NotesPanel', { customerId: 'customer-existing' });
  submit(tree);
  const latest = h.calls.filter(call => call[0]?.sourceReference).at(-1);
  assert.notEqual(latest[0].sourceReference, first[0].sourceReference);
});

test('Spanish transition reasons are encoded to the actual uppercase DTO contract', () => {
  const h = harness();
  const props = { lead: { id: 'lead-1', currentStageId: 'stage-1', status: 'NEW', version: 4 }, stages: [], onClose() {} };
  let tree = h.tree(`${crm}pipeline/TransitionLeadForm.tsx`, 'TransitionLeadForm', props);
  byId(tree, 'sofia-crm-pipeline-transition-stage').props.onChange({ target: { value: 'stage-2' } });
  byId(tree, 'sofia-crm-pipeline-transition-reason').props.onChange({ target: { value: 'Cliente confirmó interés' } });
  tree = h.tree(`${crm}pipeline/TransitionLeadForm.tsx`, 'TransitionLeadForm', props);
  submit(tree);
  assert.equal(h.calls[0][0].reasonCode, 'CLIENTE_CONFIRMO_INTERES');
  assert.equal(h.calls[0][0].expectedVersion, 4);
  assert.ok(h.calls[0][0].idempotencyKey);
});

test('campaign cards require actual blocked/no-send evidence instead of equating HTTP success with blocked', () => {
  const campaign = { id: 'campaign-1', name: 'Campaña', status: 'DRAFT', channel: 'WHATSAPP', segment: null,
    messageTemplate: 'Mensaje de prueba', _count: { deliveries: 0 }, createdAt: '2026-11-16T12:00:00Z', blockedReason: 'BAILEYS_PROACTIVE_OUTREACH_DISABLED' };
  for (const data of [{ sent: true, status: 'SENT' }, undefined]) {
    const h = harness({ useSofiaCrmAttemptCampaignSend: () => ({ isSuccess: true, variables: campaign.id, data }) });
    const html = h.html(`${crm}campaigns/CampaignCard.tsx`, 'CampaignCard', { campaign });
    assert.doesNotMatch(html, /Intento bloqueado/);
    assert.match(html, /No se pudo confirmar/);
    assert.doesNotMatch(html, /BAILEYS_PROACTIVE/);
  }
  const h = harness({ useSofiaCrmAttemptCampaignSend: () => ({ isSuccess: true, variables: campaign.id, data: { campaignId: campaign.id, status: 'BLOCKED', sent: false, reason: 'BAILEYS_PROACTIVE_OUTREACH_DISABLED' } }) });
  assert.match(h.html(`${crm}campaigns/CampaignCard.tsx`, 'CampaignCard', { campaign }), /Intento bloqueado/);
});

test('activity renders the actual sanitized note body and human labels, never raw external facts', () => {
  const h = harness({ useSofiaCrmUnifiedTimeline: () => ({ data: { ...empty, data: [
    { id: 'private-event-reference', type: 'CRM_NOTE', occurredAt: '2026-11-16T12:00:00Z', facts: { body: 'Nota segura registrada' } },
    { id: 'private-checkout-reference', type: 'ORDER_CHECKOUT', occurredAt: '2026-11-16T12:00:00Z', facts: { status: 'UNKNOWN_RESULT', body: 'MUST_NOT_RENDER', total: '123456' } },
  ], readModel: { potentiallyTruncated: false } } }) });
  const html = h.html(`${crm}customer-360/ActivityPanel.tsx`, 'ActivityPanel', { customerId: 'customer-existing' });
  assert.match(html, /Nota segura registrada/);
  assert.doesNotMatch(html, /UNKNOWN_RESULT|MUST_NOT_RENDER|private-checkout/);
});

test('customer picker preserves masked identity without showing its technical customer ID', () => {
  const h = harness();
  const html = h.html(`${crm}pipeline/CustomerPicker.tsx`, 'CustomerPicker', {
    selectedCustomerId: 'technical-customer-id', selectedCustomerLabel: 'Cliente seguro', onSelect() {}, onClear() {},
  });
  assert.match(html, /Cliente seguro/);
  assert.doesNotMatch(html, /technical-customer-id/);
});

test('pipeline paging sends the selected page and scopes stage counters to that page', () => {
  const requested = [];
  const data = { data: [], pagination: { page: 1, limit: 100, total: 140, pages: 2 } };
  const h = harness({ useSofiaCrmLeads: input => { requested.push(input); return { data }; } });
  const props = { pipeline: { id: 'pipeline-1', stages: [] } };
  const tree = h.tree(`${crm}pipeline/PipelineBoard.tsx`, 'PipelineBoard', props);
  const content = tree.props.children(data);
  const pager = find(content, node => node.props?.['data-testid'] === 'sofia-crm-pipeline-pagination');
  assert.ok(pager);
  pager.props.onNext();
  h.tree(`${crm}pipeline/PipelineBoard.tsx`, 'PipelineBoard', props);
  assert.equal(requested.at(-1).page, 2);
  assert.equal(requested.at(-1).pipelineId, 'pipeline-1');
  assert.match(renderToStaticMarkup(content), /esta página/);
});

test('lead form selects first stage by configured position and creates its own stable manual reference', () => {
  const h = harness();
  const stages = Object.freeze([Object.freeze({ id: 'later-stage', position: 3, name: 'Después' }), Object.freeze({ id: 'first-stage', position: 1, name: 'Inicio' })]);
  const props = { pipeline: { id: 'pipeline-existing', name: 'Ventas', stages }, onClose() {} };
  let tree = h.tree(`${crm}pipeline/CreateLeadForm.tsx`, 'CreateLeadForm', props);
  find(tree, node => node.type?.name === 'CustomerPicker').props.onSelect('customer-existing', 'Cliente');
  byId(tree, 'sofia-crm-pipeline-create-lead-title').props.onChange({ target: { value: 'Consulta catering' } });
  tree = h.tree(`${crm}pipeline/CreateLeadForm.tsx`, 'CreateLeadForm', props);
  submit(tree); submit(tree);
  assert.equal(h.calls[0][0].currentStageId, 'first-stage');
  assert.equal(h.calls[0][0].source, 'AUTHORIZED_OPERATOR');
  assert.equal(h.calls[0][0].sourceReference, h.calls[1][0].sourceReference);
  assert.ok(h.calls[0][0].sourceReference);
  assert.deepEqual(stages.map(stage => stage.id), ['later-stage', 'first-stage']);
});

test('a created tag is reused after assignment failure rather than created a second time', () => {
  const created = [];
  const assigned = [];
  const h = harness({
    useSofiaCrmCreateTag: () => ({ mutate: (...args) => created.push(args) }),
    useSofiaCrmAssignTag: () => ({ mutate: (...args) => assigned.push(args) }),
  });
  const props = { customer: { id: 'customer-existing', tags: [] } };
  let tree = h.tree(`${crm}customer-360/TagsPanel.tsx`, 'TagsPanel', props);
  byId(tree, 'sofia-customer360-tags-create-input').props.onChange({ target: { value: 'Frecuente' } });
  tree = h.tree(`${crm}customer-360/TagsPanel.tsx`, 'TagsPanel', props);
  byId(tree, 'sofia-customer360-tags-create').props.children.find(node => node?.type === 'form').props.onSubmit({ preventDefault() {} });
  created[0][1].onSuccess({ id: 'tag-created', name: 'Frecuente' });
  assigned[0][1].onError(new Error('Network unavailable'));
  tree = h.tree(`${crm}customer-360/TagsPanel.tsx`, 'TagsPanel', props);
  byId(tree, 'sofia-customer360-tags-create').props.children.find(node => node?.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(created.length, 1);
  assert.equal(assigned.at(-1)[0].tagId, 'tag-created');
});

test('pipeline parent gives the open lead form and board distinct stable sibling keys', () => {
  const pipeline = { id: 'pipeline-existing', name: 'Ventas', status: 'ACTIVE', stages: [], _count: { leads: 0 } };
  const data = { data: [pipeline], pagination: { page: 1, limit: 50, total: 1, pages: 1 } };
  const h = harness({ useSofiaCrmPipelines: () => ({ data }) });
  const page = 'app/(app)/sofia/crm/pipeline/page.tsx';
  const renderContent = () => {
    const tree = h.tree(page, 'default');
    return find(tree, node => node.type?.name === 'QueryStateBoundary').props.children(data);
  };
  byId(renderContent(), 'sofia-crm-pipeline-new-lead-toggle').props.onClick();
  const siblings = [renderContent().props.children].flat(Infinity).filter(node => node?.key != null);
  assert.equal(siblings.length, 2);
  assert.equal(new Set(siblings.map(node => node.key)).size, siblings.length);
  assert.equal(siblings.find(node => node.type?.name === 'CreateLeadForm').key, `create:${pipeline.id}`);
  assert.equal(siblings.find(node => node.type?.name === 'PipelineBoard').key, `board:${pipeline.id}`);
});
