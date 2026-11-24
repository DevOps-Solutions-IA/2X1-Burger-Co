import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const src = new URL('../src/', import.meta.url);
const status = (changes = {}) => ({ status: 'DISCONNECTED', mode: 'receive_only', connected: false,
  adapterReal: false, qrAvailable: false, qrImageDataUrl: null, deviceName: null,
  operatorMessage: 'Adapter real no disponible. No se generó QR de WhatsApp.',
  blockers: ['REAL_SEND_DISABLED'], warnings: [], lastError: null,
  lastConnectedAt: null, updatedAt: '2026-11-16T12:00:00Z', inboundToday: 7,
  outboundToday: 3, pendingOutbound: 2, realSendingEnabled: false, productionBlocked: true, ...changes });
const actor = (changes = {}) => ({ sub: 'operator', roles: ['admin'], permissions: ['settings.read', 'settings.update'], ...changes });
function setup({ data = status(), user = actor(), loading = false, queryError = false, pending = null } = {}) {
  const calls = [];
  const mutations = Object.fromEntries(['Connect', 'Disconnect', 'Logout', 'PauseGlobal', 'ResumeGlobal',
    'ActivateKillSwitch', 'DeactivateKillSwitch'].map(name => [name, {
    isPending: name === pending, error: null, mutate: () => calls.push(name),
  }]));
  const sofia = { ControlTowerFrame: 'main', Card: 'section', PageHeader: ({ title }) => title,
    SectionHeading: ({ title, subtitle, right }) => require('react').createElement('header', null, title, subtitle, right),
    StatusBadge: ({ label }) => label ?? 'Estado', StatCard: ({ label, value, hint }) => `${label}: ${value} ${hint ?? ''}`,
    EmptyStrip: ({ title }) => title,
    QueryStateBoundary: ({ data, children }) => data ? children(data) : null,
    toneFromAlertSeverity: () => 'warning', toneFromCheckStatus: () => 'blocked',
  };
  const query = { data, isLoading: false, isError: queryError, error: queryError ? new Error('offline') : null };
  const governance = { globalPaused: false, killSwitchActive: false, phase: 'F3_GOVERNANCE_ONLY', secretRotationStatus: 'PENDING' };
  const queries = {
    useSofiaQrStatus: () => query,
    useSofiaGovernanceStatus: () => ({ data: governance }),
    useSofiaRuntimeSafety: () => ({ data: undefined }),
    useSofiaReadiness: () => ({ data: { status: 'BLOCKED', nextRequiredAction: 'NONE', checklist: [], blockers: [], warnings: [] } }),
    useSofiaGovernanceEvents: () => ({ data: [] }), useSofiaAlerts: () => ({ data: [] }),
    ...Object.fromEntries(Object.entries(mutations).map(([name, mutation]) => [`useSofia${name.startsWith('C') || name === 'Disconnect' || name === 'Logout' ? 'Qr' : ''}${name}`, () => mutation])),
  };
  const cache = new Map();
  function load(path) {
    if (cache.has(path)) return cache.get(path);
    const module = { exports: {} };
    const js = ts.transpileModule(readFileSync(new URL(path, src), 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    vm.runInThisContext(`(function(require,module,exports){${js}\n})`)(name => {
      if (name === '@/features/sofia/queries') return queries;
      if (name === '@/features/auth/auth-provider') return { useAuth: () => ({ user, loading }) };
      if (name === '@/components/sofia') return sofia;
      if (name === '@/components/ui/card') return { Card: 'section' };
      if (name === '@/components/ui/button') return { Button: 'button' };
      if (name === '@/lib/format') return { formatDateTime: value => value ?? 'Sin registro', formatNumber: String };
      if (name === '@/lib/utils') return { cn: (...parts) => parts.join(' ') };
      if (name === 'next/image') return { __esModule: true, default: ({ unoptimized, ...props }) => require('react').createElement('img', props) };
      if (name.startsWith('@/')) return load(name.slice(2) + (name.endsWith('/labels') ? '.ts' : '.tsx'));
      if (name === './labels') return load('features/sofia/safety/labels.ts');
      return require(name);
    }, module, module.exports);
    cache.set(path, module.exports);
    return module.exports;
  }
  return { load, calls, query };
}
function find(node, id) {
  if (Array.isArray(node)) return node.map(value => find(value, id)).find(Boolean);
  if (!node || typeof node !== 'object') return null;
  return node.props?.['data-testid'] === id ? node : find(node.props?.children, id);
}
const channel = env => env.load('features/sofia/safety/WhatsAppChannelCard.tsx').WhatsAppChannelCard({});
const button = (tree, action) => find(tree, `sofia-safety-action-qr-${action}`);

test('QR page exposes existing channel actions and renders exactly one QR, with no mutation on render', () => {
  const env = setup({ data: status({ status: 'QR_READY', adapterReal: true, qrAvailable: true, qrImageDataUrl: 'data:image/png;base64,dGVzdA==' }) });
  const Page = env.load('app/(app)/sofia/whatsapp-qr/page.tsx').default;
  const html = renderToStaticMarkup(require('react').createElement(Page));
  for (const action of ['connect', 'disconnect', 'logout']) assert.match(html, new RegExp(`sofia-safety-action-qr-${action}`));
  assert.equal((html.match(/<img\b/g) ?? []).length, 1);
  assert.deepEqual(env.calls, []);
  assert.match(html, /Solo recepción/);
  assert.doesNotMatch(html, /Adapter simulado|receive-only|Solo sugerencias\/borradores/);
});
test('false adapterReal means not started, never simulated', () => {
  const env = setup();
  const Card = env.load('features/sofia/whatsapp-qr/QrStatusCard.tsx').QrStatusCard;
  const html = renderToStaticMarkup(require('react').createElement(Card, { status: status() }));
  assert.doesNotMatch(html, /simulado|Adapter real|receive.only/);
  assert.match(html, /Envío.*bloqueado|envío.*bloqueado/);
});
test('authorized connect uses only the existing mutation on explicit click', () => {
  const env = setup();
  const tree = channel(env);
  assert.equal(button(tree, 'connect').props.disabled, false);
  assert.deepEqual(env.calls, []);
  button(tree, 'connect').props.onClick();
  assert.deepEqual(env.calls, ['Connect']);
});
for (const user of [null, actor({ roles: ['cashier'] }), actor({ roles: ['supervisor'] }), actor({ permissions: ['settings.read'] })]) {
  test(`channel fails closed for actor ${JSON.stringify(user)}`, () => {
    const env = setup({ user });
    const tree = channel(env);
    for (const action of ['connect', 'disconnect', 'logout']) {
      assert.equal(button(tree, action).props.disabled, true);
      button(tree, action).props.onClick();
    }
    assert.deepEqual(env.calls, []);
  });
}
for (const changes of [{ loading: true }, { queryError: true }, { data: null }, { pending: 'Disconnect' }]) {
  test(`channel cannot mutate during unavailable state ${JSON.stringify(changes)}`, () => {
    const env = setup(changes);
    const tree = channel(env);
    assert.equal(button(tree, 'connect').props.disabled, true);
    button(tree, 'connect').props.onClick();
    assert.deepEqual(env.calls, []);
  });
}
test('disconnect and logout preserve confirmation and never send', () => {
  const env = setup({ data: status({ status: 'CONNECTED', connected: true, adapterReal: true }) });
  const tree = channel(env);
  const original = globalThis.window;
  try {
    globalThis.window = { confirm: () => false };
    button(tree, 'disconnect').props.onClick(); button(tree, 'logout').props.onClick();
    assert.deepEqual(env.calls, []);
    globalThis.window.confirm = () => true;
    button(tree, 'disconnect').props.onClick(); button(tree, 'logout').props.onClick();
    assert.deepEqual(env.calls, ['Disconnect', 'Logout']);
  } finally { if (original === undefined) delete globalThis.window; else globalThis.window = original; }
});
test('unknown notices and readiness remain unresolved, never positive and never raw implementation codes', () => {
  const { translateQrBlockerOrWarning, readinessItemLabel } = setup().load('features/sofia/safety/labels.ts');
  assert.match(translateQrBlockerOrWarning('NEW_BLOCKER_INTERNAL'), /revisión|identificar/i);
  assert.doesNotMatch(translateQrBlockerOrWarning('NEW_BLOCKER_INTERNAL'), /NEW_BLOCKER_INTERNAL/);
  assert.match(readinessItemLabel([], 'new_check'), /revisión|identificar/i);
});
test('safety keeps pause and emergency controls and uses operational headings', () => {
  const env = setup();
  const Page = env.load('app/(app)/sofia/safety/page.tsx').default;
  const html = renderToStaticMarkup(require('react').createElement(Page));
  for (const action of ['pause', 'resume', 'killswitch-activate', 'killswitch-deactivate']) assert.match(html, new RegExp(`sofia-safety-action-${action}`));
  // Stable test IDs retain backend vocabulary; only visible operator copy is translated.
  const visible = html.replace(/<[^>]*>/g, ' ');
  assert.doesNotMatch(visible, /Runtime safety|readiness|kill-switch|gobernanza|F3_GOVERNANCE_ONLY/i);
});
test('discovery capture is not a connected channel and never opens a socket on render', () => {
  const discovered = status({ status: 'DISCOVERY_CAPTURED', connected: false, adapterReal: false });
  const env = setup({ data: discovered });
  const Card = env.load('features/sofia/whatsapp-qr/QrStatusCard.tsx').QrStatusCard;
  const html = renderToStaticMarkup(require('react').createElement(Card, { status: discovered }));
  assert.match(html, /Identidad capturada; pendiente de validación/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ' '), /Canal conectado|>Conectado</);
  assert.deepEqual(env.calls, []);
});
