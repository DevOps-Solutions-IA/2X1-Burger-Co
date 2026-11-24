import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
const file = path.join(root, 'src/features/sofia/crm/mutation-contracts.ts');
let cached;
function schemas() {
  if (cached) return cached;
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(createRequire(file), module, module.exports);
  cached = module.exports;
  return cached;
}
const at = '2026-11-16T12:00:00.000Z';
const lead = {
  id: 'lead-existing', customerId: 'customer-existing', pipelineId: 'pipeline-existing', currentStageId: 'stage-existing',
  title: 'Consulta de catering', source: 'AUTHORIZED_OPERATOR', sourceReference: 'opaque-reference', status: 'NEW', version: 0,
  ownerId: null, qualifiedAt: null, wonAt: null, lostAt: null, archivedAt: null, createdAt: at, updatedAt: at,
};
const task = {
  id: 'task-existing', customerId: 'customer-existing', leadId: null, customerServiceCaseId: null,
  title: 'Confirmar seguimiento', source: 'SOFIA_CRM_MANUAL', sourceReference: 'opaque-reference',
  type: 'TASK', priority: 'MEDIUM', status: 'OPEN', version: 0, sanitizedDescription: null,
  assignedToId: null, dueAt: null, completedAt: null, cancelledAt: null, createdAt: at, updatedAt: at,
};
const note = {
  id: 'note-existing', customerId: 'customer-existing', leadId: null, customerServiceCaseId: null,
  source: 'CRM_CUSTOMER_360', sourceReference: 'opaque-reference', body: 'Nota sanitizada',
  contentHash: 'a'.repeat(64), authorId: null, createdAt: at,
};
const tag = { id: 'tag-existing', name: 'Frecuente', nameNormalized: 'frecuente', createdAt: at };
const segment = { id: 'segment-existing', name: 'Frecuentes', description: null, status: 'DRAFT',
  nameNormalized: 'frecuentes', definitionJson: { type: 'STATIC', memberCount: 0 }, createdById: 'operator-existing',
  createdAt: at, updatedAt: at, _count: { memberships: 0 } };
const campaign = { id: 'campaign-existing', name: 'Borrador', segmentId: null, channel: 'WHATSAPP', status: 'DRAFT',
  messageTemplate: 'Mensaje en revisión', blockedReason: null, createdById: 'operator-existing', createdAt: at, updatedAt: at };
const operations = [
  ['sofiaCrmCreateLeadReceiptSchema', 'lead', lead, 'CREATED'],
  ['sofiaCrmTransitionLeadReceiptSchema', 'lead', lead, 'UPDATED'],
  ['sofiaCrmCreateTaskReceiptSchema', 'task', task, 'CREATED'],
  ['sofiaCrmUpdateTaskReceiptSchema', 'task', task, 'UPDATED'],
  ['sofiaCrmCreateNoteReceiptSchema', 'note', note, 'CREATED'],
  ['sofiaCrmCreateTagReceiptSchema', 'tag', tag, 'CREATED'],
];

for (const [name, key, entity, expectedState] of operations) {
  test(`${name} accepts actual scalar ${key} wrappers, including deterministic replay, and unwraps only that entity`, () => {
    const schema = schemas()[name];
    for (const state of [expectedState, 'DETERMINISTIC_REPLAY']) {
      const result = schema.parse({ state, [key]: entity });
      assert.equal(result.id, entity.id);
      for (const field of ['state', key, 'customer', 'pipeline', 'currentStage', 'stageHistory', 'assignedTo', 'author', '_count']) {
        assert.equal(Object.hasOwn(result, field), false, field);
      }
      assert.equal(result.createdAt, at);
    }
  });

  test(`${name} rejects missing, wrong, contradictory and fabricated successful receipts`, () => {
    const schema = schemas()[name];
    for (const value of [null, {}, [], { state: expectedState }, { state: expectedState, [key]: {} },
      { state: expectedState, [key]: null }, entity, { [key]: entity },
      { state: expectedState === 'CREATED' ? 'UPDATED' : 'CREATED', [key]: entity },
      { state: 'SUCCESS', [key]: entity }, { state: 'BLOCKED', [key]: entity },
      { state: expectedState, other: entity }, { state: expectedState, [key]: entity, sent: true },
      { state: expectedState, [key]: { ...entity, id: '' } },
      { state: expectedState, [key]: { ...entity, id: ' ' } },
      { state: expectedState, [key]: { ...entity, createdAt: 'not-a-date' } },
      { state: expectedState, [key]: { ...entity, createdAt: '2026-02-30T12:00:00Z' } },
    ]) assert.equal(schema.safeParse(value).success, false, JSON.stringify(value));
  });
}

test('required scalar evidence never gets a fake default, relation, timestamp or coercion', () => {
  for (const [name, key, entity, state] of operations) {
    const schema = schemas()[name];
    for (const field of Object.keys(schema.parse({ state, [key]: entity }))) {
      const missing = { ...entity };
      delete missing[field];
      assert.equal(schema.safeParse({ state, [key]: missing }).success, false, `${name}.${field}`);
    }
  }
  for (const key of ['version', 'status', 'source', 'customerId', 'title']) {
    for (const value of key === 'version' ? [-1, 0.5, '0', null] : [null, '', ' ']) {
      assert.equal(schemas().sofiaCrmCreateLeadReceiptSchema.safeParse({ state: 'CREATED', lead: { ...lead, [key]: value } }).success, false);
    }
  }
  assert.equal(schemas().sofiaCrmUpdateTaskReceiptSchema.safeParse({ state: 'UPDATED', task: { ...task, priority: 'UNTRUSTED_PRIORITY' } }).success, false);
  assert.equal(schemas().sofiaCrmCreateNoteReceiptSchema.safeParse({ state: 'CREATED', note: { ...note, body: '' } }).success, false);
  assert.equal(schemas().sofiaCrmCreateTagReceiptSchema.safeParse({ state: 'CREATED', tag: { ...tag, name: '' } }).success, false);
});

test('segment create accepts its actual partial count without requiring or inventing a campaign count', () => {
  const schema = schemas().sofiaCrmCreateSegmentReceiptSchema;
  const parsed = schema.parse(segment);
  assert.equal(parsed.id, segment.id);
  assert.equal(parsed.description, null);
  assert.equal(Object.hasOwn(parsed, '_count'), false);
  assert.equal(Object.hasOwn(parsed, 'memberships'), false);
  const noCounts = { ...segment }; delete noCounts._count;
  assert.deepEqual(schema.parse(noCounts), parsed);
  for (const value of [{}, { ...segment, id: '' }, { ...segment, status: 'UNKNOWN' }, { state: 'CREATED', segment }]) {
    assert.equal(schema.safeParse(value).success, false);
  }
});

test('campaign create accepts raw DRAFT fields without relations/counts and cannot imply any send', () => {
  const schema = schemas().sofiaCrmCreateCampaignReceiptSchema;
  const parsed = schema.parse(campaign);
  assert.equal(parsed.segmentId, null);
  assert.equal(parsed.status, 'DRAFT');
  for (const field of ['segment', '_count', 'deliveries', 'sent']) assert.equal(Object.hasOwn(parsed, field), false);
  for (const value of [{}, { ...campaign, status: 'SENT' }, { ...campaign, channel: 'UNKNOWN' },
    { ...campaign, name: '' }, { ...campaign, messageTemplate: '' }, { state: 'CREATED', campaign }]) {
    assert.equal(schema.safeParse(value).success, false);
  }
});

test('receipt parsers discard unexpected nested read data rather than exposing it as write authority', () => {
  const schema = schemas().sofiaCrmCreateTagReceiptSchema;
  const input = { state: 'CREATED', tag: { ...tag, secret: 'MUST_NOT_SURVIVE', assignments: [{ customer: 'MUST_NOT_SURVIVE' }] } };
  const before = JSON.stringify(input);
  const parsed = schema.parse(input);
  assert.equal(JSON.stringify(input), before);
  assert.doesNotMatch(JSON.stringify(parsed), /MUST_NOT_SURVIVE|assignments|secret/);
});

const assignedCustomer = {
  id: 'customer-existing',
  tagAssignments: [{ customerId: 'customer-existing', tagId: tag.id, assignedById: null, assignedAt: at, tag }],
};

test('assignTag HTTP receipt is the raw selected customer with real assignment evidence, not the repository wrapper', () => {
  const schema = schemas().sofiaCrmAssignTagReceiptSchema;
  const parsed = schema.parse(assignedCustomer);
  assert.deepEqual(parsed, assignedCustomer);
  for (const field of ['state', 'customer', 'displayName', 'status', 'identities', 'tags', 'createdAt', 'updatedAt']) {
    assert.equal(Object.hasOwn(parsed, field), false, field);
  }
  const before = JSON.stringify(assignedCustomer);
  schema.parse(assignedCustomer);
  assert.equal(JSON.stringify(assignedCustomer), before);
});

test('assignTag rejects full read summaries, wrappers, empty evidence, missing fields and unknown projections', () => {
  const schema = schemas().sofiaCrmAssignTagReceiptSchema;
  const assignment = assignedCustomer.tagAssignments[0];
  const fullSummary = { id: 'customer-existing', displayName: 'Cliente', status: 'ACTIVE',
    identities: [], tags: [], createdAt: at, updatedAt: at };
  for (const value of [undefined, null, {}, [], { id: 'customer-existing' }, fullSummary,
    { ...fullSummary, tagAssignments: assignedCustomer.tagAssignments },
    { state: 'CREATED', customer: assignedCustomer }, { state: 'DETERMINISTIC_REPLAY', customer: assignedCustomer },
    { ...assignedCustomer, id: '' }, { ...assignedCustomer, id: ' ' },
    { ...assignedCustomer, tagAssignments: [] }, { ...assignedCustomer, tagAssignments: null },
    { ...assignedCustomer, tagAssignments: [{}] }, { ...assignedCustomer, tagAssignments: [null] },
    { ...assignedCustomer, tagAssignments: [{ ...assignment, tagId: 'different-tag' }] },
    { ...assignedCustomer, tagAssignments: [{ ...assignment, customerId: 'different-customer' }] },
    { ...assignedCustomer, tagAssignments: [{ ...assignment, assignedAt: 'invalid' }] },
    { ...assignedCustomer, tagAssignments: [{ ...assignment, tag: { ...tag, name: '' } }] },
    { ...assignedCustomer, tagAssignments: [{ ...assignment, tag: { ...tag, unknown: 'unexpected' } }] },
    { ...assignedCustomer, tagAssignments: [{ ...assignment, unknown: 'unexpected' }] },
    { ...assignedCustomer, tagAssignments: [assignment, assignment] },
    { ...assignedCustomer, unknown: 'unexpected' },
  ]) assert.equal(schema.safeParse(value).success, false, JSON.stringify(value));

  for (const field of Object.keys(assignment)) {
    const missing = { ...assignment }; delete missing[field];
    assert.equal(schema.safeParse({ ...assignedCustomer, tagAssignments: [missing] }).success, false, field);
  }
  for (const field of Object.keys(tag)) {
    const missing = { ...tag }; delete missing[field];
    assert.equal(schema.safeParse({ ...assignedCustomer, tagAssignments: [{ ...assignment, tag: missing }] }).success, false, field);
  }
});
