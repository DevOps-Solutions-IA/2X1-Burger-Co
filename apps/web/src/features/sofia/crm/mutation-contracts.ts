import { z } from 'zod';

// Write acknowledgements are scalar persistence evidence, not hydrated read models.
// Unknown entity fields are stripped; no relation, counter or timestamp is fabricated.
const identifier = z.string().min(1).max(128).refine((value) => value.trim().length > 0);
const text = (max: number) => z.string().min(1).max(max).refine((value) => value.trim().length > 0);
const timestamp = z.string().datetime({ offset: true });
const source = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);
const reference = text(160);
const version = z.number().int().nonnegative();

export const sofiaCrmWriteLeadSchema = z.object({
  id: identifier,
  customerId: identifier,
  pipelineId: identifier,
  currentStageId: identifier,
  title: text(160),
  source: z.enum(['WHATSAPP', 'POS', 'DELIVERY', 'CUSTOMER_SERVICE', 'AUTHORIZED_OPERATOR']),
  sourceReference: reference,
  status: z.enum(['NEW', 'QUALIFIED', 'ACTIVE', 'WON', 'LOST', 'ARCHIVED']),
  version,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const sofiaCrmWriteTaskSchema = z.object({
  id: identifier,
  customerId: identifier,
  title: text(160),
  source,
  sourceReference: reference,
  type: z.enum(['TASK', 'FOLLOW_UP']),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
  status: z.enum(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']),
  version,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const sofiaCrmWriteNoteSchema = z.object({
  id: identifier,
  customerId: identifier,
  source,
  sourceReference: reference,
  body: text(2000),
  createdAt: timestamp,
});

export const sofiaCrmWriteTagSchema = z.object({
  id: identifier,
  name: text(64),
  createdAt: timestamp,
});

const createState = z.enum(['CREATED', 'DETERMINISTIC_REPLAY']);
const updateState = z.enum(['UPDATED', 'DETERMINISTIC_REPLAY']);

export const sofiaCrmCreateLeadReceiptSchema = z.object({
  state: createState, lead: sofiaCrmWriteLeadSchema,
}).strict().transform(({ lead }) => lead);

export const sofiaCrmTransitionLeadReceiptSchema = z.object({
  state: updateState, lead: sofiaCrmWriteLeadSchema,
}).strict().transform(({ lead }) => lead);

export const sofiaCrmCreateTaskReceiptSchema = z.object({
  state: createState, task: sofiaCrmWriteTaskSchema,
}).strict().transform(({ task }) => task);

export const sofiaCrmUpdateTaskReceiptSchema = z.object({
  state: updateState, task: sofiaCrmWriteTaskSchema,
}).strict().transform(({ task }) => task);

export const sofiaCrmCreateNoteReceiptSchema = z.object({
  state: createState, note: sofiaCrmWriteNoteSchema,
}).strict().transform(({ note }) => note);

export const sofiaCrmCreateTagReceiptSchema = z.object({
  state: createState, tag: sofiaCrmWriteTagSchema,
}).strict().transform(({ tag }) => tag);

// assignTag's SERVICE unwraps repository.customer before HTTP. customerWithTags
// selects only id + tagAssignments (including each persisted tag), not a profile.
export const sofiaCrmAssignTagReceiptSchema = z.object({
  id: identifier,
  tagAssignments: z.array(z.object({
    customerId: identifier,
    tagId: identifier,
    assignedById: identifier.nullable(),
    assignedAt: timestamp,
    tag: sofiaCrmWriteTagSchema.extend({ nameNormalized: text(64) }).strict(),
  }).strict()).min(1),
}).strict().refine(({ id, tagAssignments }) =>
  tagAssignments.every((assignment) => assignment.customerId === id && assignment.tagId === assignment.tag.id) &&
  new Set(tagAssignments.map((assignment) => assignment.tagId)).size === tagAssignments.length,
{ message: 'La evidencia de asignación no coincide con el cliente o la etiqueta.' });

// createSegment returns scalars plus only _count.memberships. Neither that partial
// count nor absent read-only campaign counts are required by the write receipt.
export const sofiaCrmCreateSegmentReceiptSchema = z.object({
  id: identifier,
  name: text(160),
  description: z.string().nullable(),
  status: z.literal('DRAFT'),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export const sofiaCrmCreateCampaignReceiptSchema = z.object({
  id: identifier,
  name: text(160),
  segmentId: identifier.nullable(),
  channel: z.literal('WHATSAPP'),
  messageTemplate: text(4000),
  status: z.literal('DRAFT'),
  blockedReason: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
