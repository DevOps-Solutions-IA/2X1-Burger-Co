import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
function load() {
  const file = path.join(root, 'src/features/sofia/operational-summary.ts');
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(module,exports){${source}\n})`, { filename: file })(module, module.exports);
  return module.exports;
}

test('never equates unpaused governance with permission to send', () => {
  const { operationalControlState } = load();
  assert.equal(operationalControlState({ globalPaused: false, killSwitchActive: false }).label, 'Supervisión habilitada');
  assert.equal(operationalControlState({ globalPaused: true, killSwitchActive: false }).label, 'Operación pausada');
  assert.equal(operationalControlState({ globalPaused: true, killSwitchActive: true }).label, 'Detención de emergencia');
});

test('unknown reason codes do not leak technical/provider content into the operator UI', () => {
  const { operationalReasonLabel } = load();
  assert.equal(operationalReasonLabel('PAYMENT_SENSITIVE'), 'Consulta sobre pagos');
  assert.equal(operationalReasonLabel('UNKNOWN_RESULT'), 'Resultado pendiente de confirmar');
  for (const value of ['NEW_BACKEND_REASON', 'secret-value', '', null]) {
    assert.equal(operationalReasonLabel(value), 'Requiere revisión');
  }
});

test('shared error boundary offers real query retry and distinct permission handling', () => {
  const source = readFileSync(path.join(root, 'src/components/sofia/QueryStateBoundary.tsx'), 'utf8');
  assert.match(source, /useQueryClient/);
  assert.match(source, /refetchQueries/);
  assert.match(source, /403/);
  assert.match(source, /401/);
  assert.doesNotMatch(source, /\? error\.message/);
});

function contracts() {
  const file = path.join(root, 'src/features/sofia/contracts.ts');
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(module,exports,require){${source}\n})`, { filename: file })(module, module.exports, createRequire(file));
  return module.exports;
}

test('campaign response validation never accepts empty, successful or ambiguous send results', () => {
  const schema = contracts().sofiaCrmCampaignSendResultSchema;
  const blocked = { campaignId: 'test-campaign', status: 'BLOCKED',
    reason: 'BAILEYS_PROACTIVE_OUTREACH_DISABLED', blockedDeliveries: 0, sent: false };
  assert.equal(schema.safeParse(blocked).success, true);
  for (const result of [{}, { ...blocked, sent: true }, { ...blocked, status: 'SENT' },
    { ...blocked, blockedDeliveries: -1 }, { ...blocked, reason: 'UNKNOWN_RESULT' }]) {
    assert.equal(schema.safeParse(result).success, false);
  }
});

test('disabled WhatsApp is a legitimate status, never a permission to activate production', () => {
  const schema = contracts().sofiaDashboardSummarySchema.shape.general;
  const disabled = { sofiaMode: 'supervised', globalPaused: false, killSwitchActive: false,
    automationBlocked: false, productionEnabled: false, productionBlocked: true,
    receiveOnly: false, realSendingEnabled: false, autoReplyEnabled: false, autoSafeEnabled: false };
  assert.equal(schema.safeParse(disabled).success, true);
  assert.equal(schema.safeParse({ ...disabled, receiveOnly: true }).success, true);
  for (const flag of ['productionEnabled', 'realSendingEnabled', 'autoReplyEnabled', 'autoSafeEnabled']) {
    assert.equal(schema.safeParse({ ...disabled, [flag]: true }).success, false);
  }
});

test('approval acknowledgement matches the real approval entity, not a command or a revoked approval', () => {
  const schema = contracts().secureCommandApproveResultSchema;
  const response = { id: 'approval', commandId: 'command', approverActorId: 'reviewer', status: 'APPROVED',
    grantedAt: '2026-11-16T12:00:00.000Z', expiresAt: '2026-11-16T12:15:00.000Z', revokedAt: null,
    reasonCode: 'OWNER_REVIEWED', policyReference: 'local-test-policy' };
  assert.equal(schema.safeParse(response).success, true);
  assert.equal(schema.safeParse({ ...response, status: 'REVOKED' }).success, false);
  assert.equal(schema.safeParse({ id: 'command', status: 'APPROVED' }).success, false);
  for (const field of Object.keys(response)) {
    const missing = { ...response }; delete missing[field];
    assert.equal(schema.safeParse(missing).success, false, field);
  }
});

test('query cache is isolated by actor and current permissions without breaking invalidation prefixes', () => {
  const file = path.join(root, 'src/features/sofia/query-scope.ts');
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(module,exports){${source}\n})`, { filename: file })(module, module.exports);
  const { scopeSofiaQueryKey } = module.exports;
  const key = ['sofia', 'crm', 'customers', 'fixture-customer'];
  const first = Object.freeze({ sub: 'actor-a', roles: Object.freeze(['supervisor', 'admin']), permissions: Object.freeze(['settings.update', 'settings.read']) });
  const a = scopeSofiaQueryKey(key, first);
  assert.deepEqual(a.slice(0, key.length), key);
  assert.notDeepEqual(a, scopeSofiaQueryKey(key, { ...first, sub: 'actor-b' }));
  assert.notDeepEqual(a, scopeSofiaQueryKey(key, { ...first, permissions: ['settings.read'] }));
  assert.notDeepEqual(a, scopeSofiaQueryKey(key, null));
  assert.deepEqual(a, scopeSofiaQueryKey(key, { ...first, roles: ['admin', 'supervisor'], permissions: ['settings.read', 'settings.update'] }));
  assert.deepEqual(key, ['sofia', 'crm', 'customers', 'fixture-customer']);
  const queries = readFileSync(path.join(root, 'src/features/sofia/queries.ts'), 'utf8');
  assert.doesNotMatch(queries, /return useQuery\(\{/);
  assert.match(queries, /enabled: !loading && Boolean\(user\?\.sub\) && options.enabled !== false/);
});

test('QR acknowledgement updates only the initiating actor cache even after account switching', () => {
  const file = path.join(root, 'src/features/sofia/queries.ts');
  const require = createRequire(file);
  const { QueryClient } = require('@tanstack/react-query');
  const client = new QueryClient();
  let actor = { sub: 'actor-a', roles: ['admin'], permissions: ['settings.update'] };
  const scopedKey = (user) => ['sofia', 'whatsapp-qr-status', {
    sofiaReader: user.sub, roles: [...user.roles].sort(), permissions: [...user.permissions].sort(),
  }];
  const firstKey = scopedKey(actor);
  const second = { ...actor, sub: 'actor-b' };
  const secondKey = scopedKey(second);
  client.setQueryData(firstKey, { status: 'CONNECTED' });
  client.setQueryData(secondKey, { status: 'CONNECTED' });
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mockedRequire = (name) => {
    if (name === '@tanstack/react-query') return { useMutation: (options) => options, useQueryClient: () => client };
    if (name === '@/features/auth/auth-provider') return { useAuth: () => ({ user: actor, loading: false }) };
    if (name === '@/lib/api') return { apiFetchSchema: () => { throw new Error('No provider calls in this test'); } };
    if (name === './contracts') return contracts();
    if (name === './crm/mutation-contracts') return {};
    if (name === './query-scope') return { scopeSofiaQueryKey: (key, user) => [...key, scopedKey(user).at(-1)] };
    return require(name);
  };
  vm.runInThisContext(`(function(module,exports,require){${source}\n})`, { filename: file })(module, module.exports, mockedRequire);
  const mutation = module.exports.useSofiaQrDisconnect();
  const context = mutation.onMutate();
  actor = second;
  mutation.onSuccess({ status: 'DISCONNECTED' }, undefined, context);
  assert.equal(client.getQueryData(firstKey).status, 'DISCONNECTED');
  assert.equal(client.getQueryData(secondKey).status, 'CONNECTED');
  assert.equal(client.getQueryData(['sofia', 'whatsapp-qr-status']), undefined);
  client.clear();
});
