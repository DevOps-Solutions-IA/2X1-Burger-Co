import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  assertVerifiedLocalCanaryGrant,
  canonicalLocalCanaryGrantPayload,
  localCanaryGrantHash,
  localCanarySigningBytes,
  parseLocalCanaryGrantPayload,
  verifyLocalCanaryGrant,
} from './local-canary-grant';

// These keys exist only in this test process. No owner keys, files, env or providers.
const keys = generateKeyPairSync('ed25519');
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const trust = { publicKeyPem, fingerprintSha256: createHash('sha256')
  .update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex') };
const now = new Date('2026-11-16T12:00:00.000Z');
const context = {
  canaryId: 'a64f5c7c-210e-4aaa-ae65-99d7f7f23101',
  releaseSha: 'a'.repeat(40), apiImageDigest: `sha256:${'b'.repeat(64)}`,
  databaseIdentityHash: 'c'.repeat(64), accountIdentityHash: 'd'.repeat(64),
  recipientIdentityHash: 'e'.repeat(64), operatorId: 'operator-1', environment: 'local' as const,
};
function payload() {
  return {
    version: 1, kind: 'LOCAL_WHATSAPP_CANARY',
    grantId: '93569444-d221-4f3e-a9af-a626fb486102',
    issuedAt: '2026-11-16T11:59:00.000Z', notBefore: '2026-11-16T11:59:30.000Z',
    expiresAt: '2026-11-16T12:14:00.000Z', maxMessages: 2, ...context,
    templates: [
      { id: 'PICKUP_READY_TEST', bodyHash: '1'.repeat(64) },
      { id: 'DELIVERY_DISPATCHED_TEST', bodyHash: '2'.repeat(64) },
    ],
  };
}
function envelope<T = ReturnType<typeof payload>>(value: T = payload() as T, signingKey = keys.privateKey) {
  return { payload: value, signature: sign(null, localCanarySigningBytes(value), signingKey).toString('base64') };
}
const verify = (value: unknown = envelope(), at = now) => verifyLocalCanaryGrant(value, trust, context, at);

describe('local canary grant: externally signed, context-bound, no activation side effects', () => {
  it('verifies Ed25519 with pinned SPKI DER SHA-256 and freezes an isolated envelope deeply', () => {
    const input = envelope();
    const before = JSON.stringify(input);
    const grant = verify(input);
    expect(grant).toEqual(input);
    expect(grant).not.toBe(input);
    expect(Object.isFrozen(grant)).toBe(true);
    expect(Object.isFrozen(grant.payload)).toBe(true);
    expect(Object.isFrozen(grant.payload.templates)).toBe(true);
    expect(grant.payload.templates.every(Object.isFrozen)).toBe(true);
    input.payload.maxMessages = 99;
    input.payload.templates[0]!.bodyHash = '9'.repeat(64);
    expect(grant.payload.maxMessages).toBe(2);
    expect(grant.payload.templates[0]!.bodyHash).toBe('1'.repeat(64));
    expect(JSON.stringify(input)).not.toBe(before);
    expect(() => assertVerifiedLocalCanaryGrant(grant, now)).not.toThrow();
  });

  it('canonicalizes recursively sorted object keys while preserving arrays and UTF-8 values', () => {
    expect(canonicalLocalCanaryGrantPayload({ z: ['á', { z: 2, a: 1 }], a: 'ñ' }))
      .toBe('{"a":"ñ","z":["á",{"a":1,"z":2}]}');
    const original = envelope();
    const reversed = Object.fromEntries(Object.entries(payload()).reverse());
    expect(verify({ payload: reversed, signature: original.signature }).payload).toEqual(payload());
    expect(localCanaryGrantHash(verify(original))).toBe(localCanaryGrantHash(verify({ payload: reversed, signature: original.signature })));
  });

  it('domain-separates CLI signing bytes and rejects signatures over bare JSON', () => {
    expect(localCanarySigningBytes(payload())).toEqual(Buffer.from(
      `LOCAL_WHATSAPP_CANARY_GRANT_V1\n${canonicalLocalCanaryGrantPayload(payload())}`, 'utf8',
    ));
    const signature = sign(null, Buffer.from(canonicalLocalCanaryGrantPayload(payload()), 'utf8'), keys.privateKey).toString('base64');
    expect(() => verify({ payload: payload(), signature })).toThrow();
  });

  it('hashes the exact canonical payload and signature for the ledger, never merely the grant ID', () => {
    const input = envelope();
    const grant = verify(input);
    const expected = createHash('sha256').update(
      `{"payload":${canonicalLocalCanaryGrantPayload(input.payload)},"signature":${JSON.stringify(input.signature)}}`, 'utf8',
    ).digest('hex');
    expect(localCanaryGrantHash(grant)).toBe(expected);
    const changed = payload();
    changed.templates[0]!.bodyHash = '3'.repeat(64);
    expect(localCanaryGrantHash(verify(envelope(changed)))).not.toBe(expected);
    // Provenance remains hashable for ledger audit after expiry; sending must reassert time.
    expect(() => assertVerifiedLocalCanaryGrant(grant, new Date(grant.payload.expiresAt))).toThrow();
    expect(localCanaryGrantHash(grant)).toBe(expected);
  });

  it('rejects forged, cloned, prototype-based and reserialized verification proofs', () => {
    const grant = verify();
    for (const forged of [envelope(), JSON.parse(JSON.stringify(grant)), { ...grant },
      Object.create(grant), Object.freeze({ payload: grant.payload, signature: grant.signature }), null]) {
      expect(() => assertVerifiedLocalCanaryGrant(forged, now)).toThrow();
      expect(() => localCanaryGrantHash(forged)).toThrow();
    }
    expect(() => assertVerifiedLocalCanaryGrant(grant, new Date('invalid'))).toThrow();
  });

  it.each(Object.keys(context))('rejects a valid approval replayed into a different %s binding', field => {
    const changed = { ...context, [field]: field === 'canaryId' ? '17211c64-c859-4b09-ac8c-a28aa3c1c212'
      : field === 'environment' ? 'production' : field === 'operatorId' ? 'other-operator'
      : field === 'apiImageDigest' ? `sha256:${'f'.repeat(64)}` : 'f'.repeat(field === 'releaseSha' ? 40 : 64) };
    expect(() => verifyLocalCanaryGrant(envelope(), trust, changed as typeof context, now)).toThrow();
  });

  it('does not mutate the approval, trust, context or date supplied by the caller', () => {
    const input = envelope();
    const before = JSON.stringify({ input, trust, context, now });
    verify(input);
    expect(JSON.stringify({ input, trust, context, now })).toBe(before);
  });

  it('parses offline preparation strictly without minting verification authority or relying on the current clock', () => {
    const value = { ...payload(), issuedAt: '2099-01-01T12:00:00Z', notBefore: '2099-01-01T12:00:00Z',
      expiresAt: '2099-01-01T12:15:00Z' };
    const parsed = parseLocalCanaryGrantPayload(value);
    expect(parsed).toEqual(value);
    expect(parsed).not.toBe(value);
    expect(() => assertVerifiedLocalCanaryGrant(parsed, now)).toThrow();
    expect(() => localCanaryGrantHash(parsed)).toThrow();
    expect(() => verify(envelope(parsed))).toThrow();
    expect(() => parseLocalCanaryGrantPayload({ ...value, autoReply: false })).toThrow();
    expect(() => parseLocalCanaryGrantPayload({ ...value, expiresAt: '2099-01-01T12:15:00.001Z' })).toThrow();
  });

  it('rejects a correctly signed approval for another mission even if every other binding matches', () => {
    const otherMission = { ...payload(), canaryId: '17211c64-c859-4b09-ac8c-a28aa3c1c212' };
    expect(() => verify(envelope(otherMission))).toThrow();
    expect(() => verifyLocalCanaryGrant(envelope(), trust, { ...context, canaryId: '' }, now)).toThrow();
  });

  it('accepts the exact 900-second limit, inclusive notBefore and exclusive expiration', () => {
    const value = payload();
    const start = new Date(value.notBefore);
    expect(() => verify(envelope(value), start)).not.toThrow();
    expect(() => verify(envelope(value), new Date(Date.parse(value.expiresAt) - 1))).not.toThrow();
    for (const at of [new Date(Date.parse(value.notBefore) - 1), new Date(value.expiresAt), new Date('invalid')]) {
      expect(() => verify(envelope(value), at)).toThrow();
    }
  });

  it.each([
    { expiresAt: '2026-11-16T12:14:00.001Z' },
    { issuedAt: '2026-11-16T12:00:00.001Z' },
    { notBefore: '2026-11-16T11:58:59.999Z' },
    { expiresAt: '2026-11-16T11:59:30.000Z' },
    { issuedAt: '2026-02-30T11:59:00.000Z' },
    { issuedAt: '2026-11-16 11:59:00' },
    { notBefore: 'invalid' }, { expiresAt: 1794831240000 },
  ])('rejects signed invalid temporal constraints %j', patch => {
    expect(() => verify(envelope({ ...payload(), ...patch }))).toThrow();
  });

  it.each([
    { version: '1' }, { version: 2 }, { kind: 'WHATSAPP_SEND' }, { maxMessages: 1 }, { maxMessages: 3 },
    { maxMessages: '2' }, { environment: 'production' }, { environment: 'test' },
    { canaryId: '../canary' }, { grantId: '00000000-0000-0000-0000-000000000000' },
    { operatorId: 'operator\nadmin' }, { operatorId: '../owner' }, { operatorId: '' },
    { releaseSha: 'short' }, { apiImageDigest: 'sha256:not-a-digest' },
    { databaseIdentityHash: null }, { accountIdentityHash: 42 }, { recipientIdentityHash: 'not-a-hash' },
    { production: false }, { maxMessages: 2, autoReply: true },
  ])('rejects signed schema/type/identity violations %j', patch => {
    expect(() => verify(envelope({ ...payload(), ...patch }))).toThrow();
  });

  it('rejects missing fields, envelope extras and template extras even when signed', () => {
    for (const key of Object.keys(payload())) {
      const value = { ...payload() } as Record<string, unknown>;
      delete value[key];
      expect(() => verify(envelope(value))).toThrow();
    }
    expect(() => verify({ ...envelope(), approved: true })).toThrow();
    const value = payload();
    value.templates[0] = { ...value.templates[0]!, extra: 'not allowed' } as typeof value.templates[0];
    expect(() => verify(envelope(value))).toThrow();
  });

  it.each([
    [], [payload().templates[0]], [...payload().templates, payload().templates[0]],
    [payload().templates[0], payload().templates[0]],
    [{ id: 'PAYMENT_LINK', bodyHash: '1'.repeat(64) }, payload().templates[1]],
    [{ id: 'PICKUP_READY_TEST', bodyHash: 42 }, payload().templates[1]],
  ].map(templates => ({ templates })))('requires exactly the two distinct fixed templates (%j)', ({ templates }) => {
    expect(() => verify(envelope({ ...payload(), templates }))).toThrow();
  });

  it('rejects signature tampering, alternate keys and noncanonical Base64 encodings', () => {
    const input = envelope();
    const signature = Buffer.from(input.signature, 'base64');
    signature[0] = signature[0]! ^ 1;
    for (const value of [signature.toString('base64'), input.signature.slice(0, -2), `${input.signature}\n`,
      ' '.repeat(88), Buffer.alloc(63).toString('base64'), 42]) {
      expect(() => verify({ payload: input.payload, signature: value })).toThrow();
    }
    const other = generateKeyPairSync('ed25519');
    expect(() => verify(envelope(payload(), other.privateKey))).toThrow();
    expect(() => verify({ ...input, payload: { ...input.payload, recipientIdentityHash: 'f'.repeat(64) } })).toThrow();
  });

  it('rejects wrong pins, non-Ed25519 keys, private PEM, trailing key blocks and malformed trust', () => {
    const input = envelope();
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const ecPem = ec.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const ecPin = createHash('sha256').update(ec.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    for (const untrusted of [
      { ...trust, fingerprintSha256: '0'.repeat(64) }, { ...trust, fingerprintSha256: 'wrong' },
      { publicKeyPem: ecPem, fingerprintSha256: ecPin },
      { ...trust, publicKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() },
      { ...trust, publicKeyPem: publicKeyPem + publicKeyPem }, { ...trust, publicKeyPem: 'not a PEM' },
      { ...trust, extra: true },
    ]) expect(() => verifyLocalCanaryGrant(input, untrusted, context, now)).toThrow();
  });

  it('rejects non-JSON objects, accessors, symbols, sparse arrays, cycles and non-finite values', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const value of [undefined, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, 1n, new Date(), cyclic, [undefined], new Array(2),
      { [Symbol('extra')]: true }, Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('accessor invoked'); } })]) {
      expect(() => canonicalLocalCanaryGrantPayload(value)).toThrow();
    }
    const accessor = Object.defineProperty({ signature: envelope().signature }, 'payload', {
      enumerable: true, get() { throw new Error('accessor invoked'); },
    });
    expect(() => verify(accessor)).toThrow();
  });
});
