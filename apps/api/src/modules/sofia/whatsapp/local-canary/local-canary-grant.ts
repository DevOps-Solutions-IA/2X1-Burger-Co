import { createHash, createPublicKey, timingSafeEqual, verify as verifySignature } from 'node:crypto';

export type LocalCanaryGrantTemplate = Readonly<{
  id: 'PICKUP_READY_TEST' | 'DELIVERY_DISPATCHED_TEST'; bodyHash: string;
}>;
export type LocalCanaryGrantContext = Readonly<{
  canaryId: string;
  releaseSha: string; apiImageDigest: string; databaseIdentityHash: string; accountIdentityHash: string;
  recipientIdentityHash: string; operatorId: string; environment: 'local';
}>;
export type LocalCanaryGrantPayload = LocalCanaryGrantContext & Readonly<{
  version: 1; kind: 'LOCAL_WHATSAPP_CANARY'; canaryId: string; grantId: string;
  issuedAt: string; notBefore: string; expiresAt: string; maxMessages: 2;
  templates: readonly [LocalCanaryGrantTemplate, LocalCanaryGrantTemplate];
}>;
export type VerifiedLocalCanaryGrant = Readonly<{ payload: LocalCanaryGrantPayload; signature: string }>;
export type LocalCanaryGrantTrust = Readonly<{ publicKeyPem: string; fingerprintSha256: string }>;

const CONTEXT_KEYS = ['canaryId', 'releaseSha', 'apiImageDigest', 'databaseIdentityHash', 'accountIdentityHash',
  'recipientIdentityHash', 'operatorId', 'environment'] as const;
const PAYLOAD_KEYS = ['version', 'kind', 'grantId', 'issuedAt', 'notBefore', 'expiresAt',
  'maxMessages', 'templates', ...CONTEXT_KEYS];
const HASH = /^[a-fA-F0-9]{64}$/;
const UUID = /^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-8][a-fA-F0-9]{3}-[89abAB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$/;
const verifiedGrants = new WeakSet<object>();
const verifiedHashes = new WeakMap<object, string>();
const invalid = () => new Error('LOCAL_CANARY_GRANT_INVALID');

function plainRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) throw invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Object.fromEntries(keys.map(key => {
    const property = descriptors[key];
    if (!property || !property.enumerable || !('value' in property)) throw invalid();
    return [key, property.value];
  }));
}

/** Canonical JSON domain only: plain data objects, dense arrays and safe integer primitives. */
export function canonicalLocalCanaryGrantPayload(value: unknown): string {
  const ancestors = new WeakSet<object>();
  const encode = (entry: unknown, depth: number): string => {
    if (depth > 8) throw invalid();
    if (typeof entry === 'string' && entry.length > 16384) throw invalid();
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return JSON.stringify(entry);
    if (typeof entry === 'number' && Number.isSafeInteger(entry) && !Object.is(entry, -0)) return JSON.stringify(entry);
    if (!entry || typeof entry !== 'object' || ancestors.has(entry)) throw invalid();
    ancestors.add(entry);
    const keys = Reflect.ownKeys(entry);
    if (keys.some(key => typeof key !== 'string' || key.length > 128)) throw invalid();
    let result: string;
    if (Array.isArray(entry)) {
      if (Object.getPrototypeOf(entry) !== Array.prototype || entry.length > 128 || keys.length !== entry.length + 1) throw invalid();
      const descriptors = Object.getOwnPropertyDescriptors(entry);
      const items: string[] = [];
      for (let index = 0; index < entry.length; index++) {
        const property = descriptors[String(index)];
        if (!property?.enumerable || !('value' in property)) throw invalid();
        items.push(encode(property.value, depth + 1));
      }
      result = `[${items.join(',')}]`;
    } else {
      if (keys.length > 32) throw invalid();
      const sorted = (keys as string[]).sort();
      const record = plainRecord(entry, sorted);
      result = `{${sorted.map(key => `${JSON.stringify(key)}:${encode(record[key], depth + 1)}`).join(',')}}`;
    }
    ancestors.delete(entry);
    return result;
  };
  const encoded = encode(value, 0);
  if (Buffer.byteLength(encoded, 'utf8') > 16384) throw invalid();
  return encoded;
}

export function localCanarySigningBytes(payload: unknown): Buffer {
  return Buffer.from(`LOCAL_WHATSAPP_CANARY_GRANT_V1\n${canonicalLocalCanaryGrantPayload(payload)}`, 'utf8');
}

/** Offline preparation only. Parsing never adds the result to the verification proof set. */
export function parseLocalCanaryGrantPayload(value: unknown): LocalCanaryGrantPayload {
  try {
    const payload = validatePayload(JSON.parse(canonicalLocalCanaryGrantPayload(value)));
    for (const template of payload.templates) Object.freeze(template);
    Object.freeze(payload.templates);
    return Object.freeze(payload);
  } catch { throw invalid(); }
}

function requireString(value: unknown, pattern: RegExp): asserts value is string {
  if (typeof value !== 'string' || !pattern.test(value)) throw invalid();
}

function validateBindings(record: Record<string, unknown>) {
  if (record.environment !== 'local') throw invalid();
  requireString(record.canaryId, UUID);
  requireString(record.releaseSha, /^[a-fA-F0-9]{40}$/);
  requireString(record.apiImageDigest, /^sha256:[a-fA-F0-9]{64}$/);
  for (const key of ['databaseIdentityHash', 'accountIdentityHash', 'recipientIdentityHash']) requireString(record[key], HASH);
  requireString(record.operatorId, /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
  if (record.operatorId.includes('..') || ['constructor', 'prototype', '__proto__'].includes(record.operatorId)) throw invalid();
}

function timestamp(value: unknown): number {
  if (typeof value !== 'string') throw invalid();
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts) throw invalid();
  const zone = parts[8]!;
  const hours = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
  const minutes = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
  if (hours > 23 || minutes > 59) throw invalid();
  const offset = (zone[0] === '-' ? -1 : 1) * (hours * 60 + minutes) * 60000;
  const millis = Date.parse(value);
  const local = new Date(millis + offset);
  // Date.parse rolls dates such as February 30 forward; compare every supplied component.
  if (!Number.isFinite(millis) || local.getUTCFullYear() !== Number(parts[1]) ||
      local.getUTCMonth() + 1 !== Number(parts[2]) || local.getUTCDate() !== Number(parts[3]) ||
      local.getUTCHours() !== Number(parts[4]) || local.getUTCMinutes() !== Number(parts[5]) ||
      local.getUTCSeconds() !== Number(parts[6]) || local.getUTCMilliseconds() !== Number((parts[7] ?? '').padEnd(3, '0'))) throw invalid();
  return millis;
}

function clock(now: Date): number {
  let millis: number;
  try { millis = Date.prototype.getTime.call(now); } catch { throw invalid(); }
  if (!Number.isFinite(millis)) throw invalid();
  return millis;
}

function validatePayload(value: unknown): LocalCanaryGrantPayload {
  const record = plainRecord(value, PAYLOAD_KEYS);
  if (record.version !== 1 || record.kind !== 'LOCAL_WHATSAPP_CANARY' || record.maxMessages !== 2) throw invalid();
  validateBindings(record);
  requireString(record.grantId, UUID);
  const issued = timestamp(record.issuedAt), notBefore = timestamp(record.notBefore), expires = timestamp(record.expiresAt);
  if (notBefore < issued || expires <= notBefore || expires - issued > 900000) throw invalid();
  if (!Array.isArray(record.templates) || record.templates.length !== 2) throw invalid();
  const ids = new Set<string>();
  for (const entry of record.templates) {
    const template = plainRecord(entry, ['id', 'bodyHash']);
    if (template.id !== 'PICKUP_READY_TEST' && template.id !== 'DELIVERY_DISPATCHED_TEST') throw invalid();
    if (ids.has(template.id)) throw invalid();
    ids.add(template.id);
    requireString(template.bodyHash, HASH);
  }
  return value as LocalCanaryGrantPayload;
}

/** Verifies an approval, not its consumption. The ledger must enforce replay/quota atomically. */
export function verifyLocalCanaryGrant(envelope: unknown, trust: LocalCanaryGrantTrust,
  context: LocalCanaryGrantContext, now: Date): VerifiedLocalCanaryGrant {
  try {
    const at = clock(now);
    const pinned = plainRecord(trust, ['publicKeyPem', 'fingerprintSha256']);
    const expected = plainRecord(context, CONTEXT_KEYS);
    validateBindings(expected);
    // Snapshot once: caller mutations cannot alter what is validated, verified or granted.
    const input = plainRecord(JSON.parse(canonicalLocalCanaryGrantPayload(envelope)), ['payload', 'signature']);
    const payload = parseLocalCanaryGrantPayload(input.payload);
    if (timestamp(payload.issuedAt) > at || at < timestamp(payload.notBefore) || at >= timestamp(payload.expiresAt)) throw invalid();
    for (const key of CONTEXT_KEYS) if (payload[key] !== expected[key]) throw invalid();
    requireString(input.signature, /^[A-Za-z0-9+/]{86}==$/);
    const signature = Buffer.from(input.signature, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== input.signature) throw invalid();
    requireString(pinned.fingerprintSha256, HASH);
    requireString(pinned.publicKeyPem, /^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----\r?\n?$/);
    if (pinned.publicKeyPem.length > 4096) throw invalid();
    const key = createPublicKey({ key: pinned.publicKeyPem, format: 'pem', type: 'spki' });
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') throw invalid();
    const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest();
    if (!timingSafeEqual(fingerprint, Buffer.from(pinned.fingerprintSha256, 'hex')) ||
        !verifySignature(null, localCanarySigningBytes(payload), key, signature)) throw invalid();
    const grant: VerifiedLocalCanaryGrant = Object.freeze({ payload, signature: input.signature });
    verifiedHashes.set(grant, createHash('sha256').update(canonicalLocalCanaryGrantPayload(grant), 'utf8').digest('hex'));
    verifiedGrants.add(grant);
    return grant;
  } catch {
    // Do not echo PEM, approval content, account/recipient hashes or operator identity.
    throw invalid();
  }
}

function requireVerified(grant: unknown): asserts grant is VerifiedLocalCanaryGrant {
  if (!grant || typeof grant !== 'object' || !verifiedGrants.has(grant)) throw invalid();
}

export function assertVerifiedLocalCanaryGrant(grant: unknown, now: Date): asserts grant is VerifiedLocalCanaryGrant {
  requireVerified(grant);
  const at = clock(now);
  if (at < timestamp(grant.payload.notBefore) || at >= timestamp(grant.payload.expiresAt)) throw invalid();
}

/** Stable provenance hash, including after expiry; not a substitute for the fresh time assertion. */
export function localCanaryGrantHash(grant: unknown): string {
  requireVerified(grant);
  return verifiedHashes.get(grant)!;
}
