import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const root = path.resolve(import.meta.dirname, '../src');
const signals = { humanRequired: false, paymentSensitive: false, unknownProduct: false,
  blocked: false, aiSuggestion: false, allowlistPending: false, pendingReview: false };
const conversation = (id, patch = {}) => ({ id, scope: 'internal_validation', customerLabel: `Contacto ${id}`,
  phoneMasked: '***0042', provider: 'qr_gateway', mode: 'receive_only', status: 'ACTIVE', humanStatus: 'SOFIA_ACTIVE',
  sofiaEnabled: false, lastMessagePreview: 'Vista previa sanitizada', lastMessageAt: '2026-11-16T17:00:00Z',
  unreadCount: 0, operationalState: 'Monitoreo receive-only', recommendedAction: 'Monitorear receive-only',
  operationalReasons: [], signals: { ...signals }, messages: [], ...patch });
const inbox = (rows = [], patch = {}) => ({ generatedAt: '2026-11-16T17:00:00Z',
  real: { total: 0, conversations: [] }, internalValidation: { total: rows.length, conversations: rows },
  sandbox: { total: 0, conversations: [], hiddenByDefault: true }, historical: { total: 0, conversations: [], hiddenByDefault: true },
  summary: { totalConversations: rows.length, pendingReview: 0, realConversations: 0,
    internalValidationConversations: rows.length, sandboxConversations: 0, historicalConversations: 0, outboundSent: 0 },
  filters: { allOperational: rows.length, humanRequired: 0, paymentSensitive: 0, unknownProduct: 0, blocked: 0, aiSuggestions: 0 },
  ...patch });

function harness(query = {}) {
  const slots = new Map();
  let current = '', cursor = 0;
  const modules = new Map();
  const queryValue = { data: inbox(), isLoading: false, isError: false, isFetching: false,
    refetch() {}, ...query };
  function load(relative) {
    const file = path.join(root, relative);
    if (modules.has(file)) return modules.get(file);
    const module = { exports: {} };
    const js = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    vm.runInThisContext(`(function(require,module,exports){${js}\n})`, { filename: file })(name => {
      if (name === 'react') return { ...React, useMemo: fn => fn(), useState(initial) {
        const key = `${current}:${cursor++}`;
        if (!slots.has(key)) slots.set(key, typeof initial === 'function' ? initial() : initial);
        return [slots.get(key), next => slots.set(key, typeof next === 'function' ? next(slots.get(key)) : next)];
      } };
      if (name === '@/features/sofia/queries') return { useSofiaConversationsInbox: () => queryValue };
      if (name === '@/components/sofia') return {
        ControlTowerFrame: ({ children }) => React.createElement('div', null, children),
        StatusBadge: ({ label }) => React.createElement('span', null, label),
      };
      if (!name.startsWith('@/') && !name.startsWith('.')) return require(name);
      const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : path.resolve(path.dirname(file), name);
      const resolved = ['.ts', '.tsx'].map(ext => base + ext).find(existsSync);
      return load(path.relative(root, resolved ?? base));
    }, module, module.exports);
    modules.set(file, module.exports);
    return module.exports;
  }
  const view = load('features/sofia/conversations/ConversationsInboxView.tsx').ConversationsInboxView;
  const detail = load('features/sofia/conversations/ConversationDetailPanel.tsx').ConversationDetailPanel;
  const Page = load('app/(app)/sofia/conversations/page.tsx').default;
  function expand(node, route = 'root') {
    if (Array.isArray(node)) return node.map((child, i) => {
      const result = expand(child, `${route}:${child?.key ?? i}`);
      return React.isValidElement(result) ? React.cloneElement(result, { key: child?.key ?? i }) : result;
    });
    if (!React.isValidElement(node)) return node;
    if (node.type === React.Fragment) return expand(node.props.children, route);
    if (typeof node.type === 'function') {
      current = route; cursor = 0;
      return expand(node.type(node.props), `${route}:${node.type.name}`);
    }
    if (typeof node.type === 'object') {
      if (node.type.render) return expand(node.type.render(node.props, null), route);
      return expand({ ...node, type: node.type.type }, route);
    }
    return React.cloneElement(node, {}, expand(node.props.children, `${route}:children`));
  }
  return { query: queryValue, view: data => expand(React.createElement(view, { inbox: data })),
    detail: data => expand(React.createElement(detail, { conversation: data })),
    page: () => expand(React.createElement(Page)), load };
}
function nodes(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, predicate));
  if (!React.isValidElement(tree)) return [];
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props.children, predicate)];
}
const byId = (tree, id) => nodes(tree, node => node.props['data-testid'] === id)[0];
const markup = tree => renderToStaticMarkup(tree);

test('page failure hides stale inbox, sanitizes error copy and offers a real retry', () => {
  let retries = 0;
  const h = harness({ data: inbox([conversation('stale')]), isError: true,
    error: new Error('RAW_DATABASE_SECRET'), refetch: () => { retries++; } });
  const tree = h.page();
  assert.ok(!markup(tree).includes('Contacto stale'));
  assert.ok(!markup(tree).includes('RAW_DATABASE_SECRET'));
  byId(tree, 'sofia-conversations-retry').props.onClick();
  assert.equal(retries, 1);
});

test('page loading and successful refresh preserve honest read-only status', () => {
  const h = harness({ isLoading: true });
  assert.ok(byId(h.page(), 'sofia-conversations-boundary-loading'));
  h.query.isLoading = false;
  h.query.data = inbox();
  assert.ok(markup(h.page()).includes('Solo lectura'));
  assert.ok(byId(h.page(), 'sofia-conversations-refresh'));
});

test('sandbox stays collapsed and is never silently selected as a real conversation', () => {
  const data = inbox([], { sandbox: { total: 1, conversations: [conversation('sandbox', { scope: 'sandbox' })], hiddenByDefault: true } });
  const h = harness();
  const tree = h.view(data);
  assert.equal(byId(tree, 'sofia-conversations-group-sandbox-toggle').props['aria-expanded'], false);
  assert.ok(!byId(tree, 'sofia-conversations-item-sandbox'));
  assert.ok(byId(tree, 'sofia-conversations-detail-empty'));
});

test('filter changes clear incompatible selection and can reset to all conversations', () => {
  const data = inbox([conversation('one'), conversation('two', { signals: { ...signals, blocked: true } })]);
  const h = harness();
  byId(h.view(data), 'sofia-conversations-item-one').props.onClick();
  assert.ok(byId(h.view(data), 'sofia-conversations-detail'));
  byId(h.view(data), 'sofia-conversations-filter-blocked').props.onClick();
  assert.ok(!byId(h.view(data), 'sofia-conversations-item-one'));
  assert.ok(byId(h.view(data), 'sofia-conversations-detail-empty'));
  byId(h.view(data), 'sofia-conversations-filter-all').props.onClick();
  assert.ok(byId(h.view(data), 'sofia-conversations-item-one'));
});

test('local pagination exposes every returned row, clamps on refresh and does not claim remote pages', () => {
  const data = inbox(Array.from({ length: 21 }, (_, i) => conversation(`row-${i}`)));
  const h = harness();
  assert.ok(!byId(h.view(data), 'sofia-conversations-item-row-20'));
  byId(h.view(data), 'sofia-conversations-group-internalValidation-next').props.onClick();
  assert.ok(byId(h.view(data), 'sofia-conversations-item-row-10'));
  byId(h.view(data), 'sofia-conversations-group-internalValidation-next').props.onClick();
  assert.ok(byId(h.view(data), 'sofia-conversations-item-row-20'));
  assert.ok(byId(h.view(inbox([conversation('remaining')])), 'sofia-conversations-item-remaining'));
  data.internalValidation.total = 150;
  assert.ok(markup(h.view(data)).includes('muestra'));
});

test('technical metadata becomes operational copy without changing masked identity or messages', () => {
  const data = conversation('detail', { status: 'HUMAN_REQUIRED', humanStatus: 'SOFIA_PAUSED',
    operationalReasons: [{ code: 'UNKNOWN_BACKEND_CODE', label: 'UNKNOWN_BACKEND_CODE' }],
    messages: [{ id: 'message', direction: 'INBOUND', status: 'RECEIVED', bodyPreview: 'Mensaje sanitizado',
      createdAt: '2026-11-16T17:00:00Z', aiIntent: 'UNKNOWN_DEVELOPER_INTENT', confidence: 0.8 }] });
  const before = structuredClone(data);
  const html = markup(harness().detail(data));
  for (const raw of ['HUMAN_REQUIRED', 'SOFIA_PAUSED', 'receive_only', 'qr_gateway', 'UNKNOWN_BACKEND_CODE', 'UNKNOWN_DEVELOPER_INTENT']) assert.ok(!html.includes(raw), raw);
  for (const expected of ['***0042', 'WhatsApp', 'Mensaje sanitizado', 'Recibido', '80%']) assert.ok(html.includes(expected), expected);
  assert.deepEqual(data, before);
  assert.equal(nodes(harness().detail(data), node => ['textarea', 'form'].includes(node.type)).length, 0);
});

test('empty returned groups are honest even when global totals are nonzero', () => {
  const h = harness();
  const data = inbox([], { summary: { ...inbox().summary, totalConversations: 50 } });
  const html = markup(h.view(data));
  assert.ok(!html.includes('No hay conversaciones registradas'));
  assert.ok(html.includes('recibidas'));
});

test('refresh cannot silently keep selected content after it moves to a collapsed scope', () => {
  const h = harness();
  const original = conversation('moving');
  byId(h.view(inbox([original])), 'sofia-conversations-item-moving').props.onClick();
  assert.ok(byId(h.view(inbox([original])), 'sofia-conversations-detail'));
  const next = inbox([], { sandbox: { total: 1, hiddenByDefault: true,
    conversations: [{ ...original, scope: 'sandbox' }] } });
  assert.ok(byId(h.view(next), 'sofia-conversations-detail-empty'));
});

test('successful page refresh button invokes only the read query and disables during fetch', () => {
  let reads = 0;
  const h = harness({ refetch: () => { reads++; } });
  byId(h.page(), 'sofia-conversations-refresh').props.onClick();
  assert.equal(reads, 1);
  h.query.isFetching = true;
  assert.equal(byId(h.page(), 'sofia-conversations-refresh').props.disabled, true);
});

test('source boundaries remain read-only and never reconstruct masked channel identity', () => {
  for (const file of ['ConversationsInboxView.tsx', 'ConversationDetailPanel.tsx', 'format.ts']) {
    const source = readFileSync(path.join(root, 'features/sofia/conversations', file), 'utf8');
    assert.doesNotMatch(source, /useMutation|apiFetch|localStorage|sessionStorage|dangerouslySetInnerHTML/);
    assert.doesNotMatch(source, /\.phone\b|phoneHash|rawPayload|sessionAuth/);
  }
});
