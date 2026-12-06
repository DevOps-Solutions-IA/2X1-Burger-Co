import { createHash, createPublicKey, randomUUID, timingSafeEqual, verify } from 'node:crypto';
import {
  constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { canonicalLocalCanaryGrantPayload as canonical } from '../../apps/api/src/modules/sofia/whatsapp/local-canary/local-canary-grant';

export type TransactionalUsage = 'invoice' | 'paymentReceipt' | 'orderReady' | 'deliveryDispatch' | 'cashClose';
const USAGES: readonly TransactionalUsage[] = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose'];
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const GRANT_KEYS = ['version', 'kind', 'environment', 'releaseSha', 'releaseDigest', 'epoch', 'grantId', 'accountId',
  'recipientIdentityHash', 'usages', 'notBefore', 'expiresAt', 'maxMessages', 'journalIdentityHash'] as const;
const CONTEXT_KEYS = ['releaseSha', 'releaseDigest', 'epoch', 'accountId', 'recipientIdentityHash', 'usages',
  'maxMessages', 'journalIdentityHash'] as const;
const CONFIG_KEYS = ['WHATSAPP_TRANSACTIONAL_APPROVAL_FILE', 'WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE',
  'WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256', 'WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT', 'WHATSAPP_TRANSACTIONAL_EPOCH',
  'RELEASE_COMMIT_SHA', 'RELEASE_IMAGE_DIGEST'] as const;

export type TransactionalGrantContext = Readonly<{
  releaseSha: string; releaseDigest: string; epoch: string; accountId: string;
  environment?: 'production'; profile?: 'scoped-individual-v3' | 'scoped-all-v4'; recipientIdentityHash: string | null; groupRecipientIdentityHash?: string; usages: TransactionalUsage[]; maxMessages: number; journalIdentityHash: string;
}>;
export type TransactionalGrantPayload = Readonly<{
  version: 1 | 2 | 3 | 4; kind: 'WHATSAPP_TRANSACTIONAL_ACTIVATION' | 'WHATSAPP_TRANSACTIONAL_COMMERCIAL' | 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL' | 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL'; environment: 'local' | 'production';
  releaseSha: string; releaseDigest: string; epoch: string; grantId: string; accountId: string;
  recipientIdentityHash: string | null; groupRecipientIdentityHash?: string; usages: TransactionalUsage[]; notBefore: string; expiresAt: string;
  maxMessages: number; journalIdentityHash: string;
}>;

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function requireMatch(value: unknown, pattern: RegExp, code: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(code);
  return value;
}

function plainRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('EVIDENCE_INVALID');
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key)))
    throw new Error('EVIDENCE_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Object.fromEntries(keys.map(key => {
    const property = descriptors[key];
    if (!property?.enumerable || !('value' in property)) throw new Error('EVIDENCE_INVALID');
    return [key, property.value];
  }));
}

function instant(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    throw new Error('EVIDENCE_INVALID');
  const at = Date.parse(value);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== value) throw new Error('EVIDENCE_INVALID');
  return at;
}

export function validateContext(value: unknown): TransactionalGrantContext {
  const commercial = Boolean(value && typeof value === 'object' &&
    Object.getOwnPropertyDescriptor(value, 'environment')?.value === 'production');
  const scopedIndividual = commercial && Object.getOwnPropertyDescriptor(value, 'profile')?.value === 'scoped-individual-v3';
  const scopedAll = commercial && Object.getOwnPropertyDescriptor(value, 'profile')?.value === 'scoped-all-v4';
  const data = plainRecord(value, commercial ? [...CONTEXT_KEYS, 'environment', ...(scopedAll ? ['profile', 'groupRecipientIdentityHash'] : scopedIndividual ? ['profile'] : [])] : CONTEXT_KEYS);
  requireMatch(data.releaseSha, SHA, 'CONTEXT_INVALID');
  requireMatch(data.releaseDigest, DIGEST, 'CONTEXT_INVALID');
  requireMatch(data.epoch, ID, 'CONTEXT_INVALID');
  requireMatch(data.accountId, ID, 'CONTEXT_INVALID');
  if (commercial && !scopedIndividual && !scopedAll) {
    if (data.recipientIdentityHash !== null) throw new Error('CONTEXT_INVALID');
  } else requireMatch(data.recipientIdentityHash, HASH, 'CONTEXT_INVALID');
  if (scopedAll && (requireMatch(data.groupRecipientIdentityHash, HASH, 'CONTEXT_INVALID') === data.recipientIdentityHash)) throw new Error('CONTEXT_INVALID');
  requireMatch(data.journalIdentityHash, HASH, 'CONTEXT_INVALID');
  if (!Array.isArray(data.usages) || data.usages.length < 1 || data.usages.length > USAGES.length ||
      new Set(data.usages).size !== data.usages.length ||
      data.usages.some(usage => !USAGES.includes(usage as TransactionalUsage) || (!scopedAll && (scopedIndividual ? usage === 'cashClose' : commercial && !['orderReady', 'deliveryDispatch'].includes(usage as string))))) throw new Error('CONTEXT_INVALID');
  if (!Number.isInteger(data.maxMessages) || Number(data.maxMessages) < 1 || Number(data.maxMessages) > (scopedAll ? 5 : scopedIndividual ? 4 : commercial ? 500 : 2)) throw new Error('CONTEXT_INVALID');
  return Object.freeze({ ...data, usages: Object.freeze([...data.usages]) }) as TransactionalGrantContext;
}

export function prepareTransactionalGrant(context: TransactionalGrantContext, now = new Date()) {
  context = validateContext(context);
  const commercial = context.environment === 'production';
  const scopedIndividual = commercial && context.profile === 'scoped-individual-v3';
  const scopedAll = commercial && context.profile === 'scoped-all-v4';
  const payload: TransactionalGrantPayload = Object.freeze({
    version: scopedAll ? 4 : scopedIndividual ? 3 : commercial ? 2 : 1, kind: scopedAll ? 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL' : scopedIndividual ? 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL' : commercial ? 'WHATSAPP_TRANSACTIONAL_COMMERCIAL' : 'WHATSAPP_TRANSACTIONAL_ACTIVATION',
    environment: commercial ? 'production' : 'local',
    releaseSha: context.releaseSha, releaseDigest: context.releaseDigest, epoch: context.epoch,
    grantId: randomUUID(), accountId: context.accountId, recipientIdentityHash: context.recipientIdentityHash,
    ...(scopedAll ? { groupRecipientIdentityHash: context.groupRecipientIdentityHash! } : {}),
    usages: [...context.usages], notBefore: now.toISOString(),
    expiresAt: new Date(now.getTime() + (commercial && !scopedIndividual && !scopedAll ? 86_400_000 : 900_000)).toISOString(), maxMessages: context.maxMessages,
    journalIdentityHash: context.journalIdentityHash,
  });
  const domain = scopedAll ? 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4' : scopedIndividual ? 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3' : commercial ? 'WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2' : 'WHATSAPP_TRANSACTIONAL_ACTIVATION_V1';
  const signingBytes = Buffer.from(`${domain}\n${canonical(payload)}`, 'utf8');
  return { payload, signingBytes };
}

function protectedFile(filename: string): Buffer {
  if (!isAbsolute(filename)) throw new Error('TRANSACTIONAL_ABSOLUTE_PATH_REQUIRED');
  const file = resolve(filename);
  if (realpathSync(file) !== file) throw new Error('TRANSACTIONAL_SYMLINK_FORBIDDEN');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 32_768 || (info.mode & 0o077) !== 0
      || (process.getuid && info.uid !== process.getuid())) throw new Error('TRANSACTIONAL_PROTECTED_FILE_REQUIRED');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

function required(values: Record<string, string | boolean | undefined>, key: string) {
  const value = values[key];
  if (typeof value !== 'string' || !value) throw new Error('TRANSACTIONAL_ARGUMENT_REQUIRED');
  return value;
}

function privateDirectory(directory: string) {
  if (!isAbsolute(directory) || realpathSync(dirname(directory)) !== dirname(directory)
    || (statSync(dirname(directory)).mode & 0o022) !== 0) throw new Error('TRANSACTIONAL_PRIVATE_DIRECTORY_REQUIRED');
  const repository = resolve(__dirname, '../..');
  if (resolve(directory) === repository || resolve(directory).startsWith(repository + '/'))
    throw new Error('TRANSACTIONAL_EXTERNAL_DIRECTORY_REQUIRED');
}

export function verifyTransactionalGrant(context: TransactionalGrantContext, envelope: unknown,
  publicKeyPem: string, fingerprint: string, now = new Date()) {
  context = validateContext(context);
  const commercial = context.environment === 'production';
  const scopedIndividual = commercial && context.profile === 'scoped-individual-v3';
  const scopedAll = commercial && context.profile === 'scoped-all-v4';
  const input = plainRecord(envelope, ['payload', 'signature']);
  const data = plainRecord(input.payload, scopedAll ? [...GRANT_KEYS, 'groupRecipientIdentityHash'] : GRANT_KEYS);
  const profileMatches = commercial
    ? scopedAll
      ? data.version === 4 && data.kind === 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL' && data.environment === 'production'
        && requireMatch(data.recipientIdentityHash, HASH, 'GRANT_INVALID') && requireMatch(data.groupRecipientIdentityHash, HASH, 'GRANT_INVALID')
        && data.groupRecipientIdentityHash !== data.recipientIdentityHash
      : scopedIndividual
      ? data.version === 3 && data.kind === 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL' && data.environment === 'production' && requireMatch(data.recipientIdentityHash, HASH, 'GRANT_INVALID')
      : data.version === 2 && data.kind === 'WHATSAPP_TRANSACTIONAL_COMMERCIAL'
        && data.environment === 'production' && data.recipientIdentityHash === null
    : data.version === 1 && data.kind === 'WHATSAPP_TRANSACTIONAL_ACTIVATION'
      && data.environment === 'local' && requireMatch(data.recipientIdentityHash, HASH, 'GRANT_INVALID');
  if (!profileMatches ||
      !requireMatch(data.grantId, ID, 'GRANT_INVALID') || !requireMatch(data.accountId, ID, 'GRANT_INVALID') ||
      !Number.isInteger(data.maxMessages) || Number(data.maxMessages) < 1 || Number(data.maxMessages) > (scopedAll ? 5 : scopedIndividual ? 4 : commercial ? 500 : 2) ||
      !Array.isArray(data.usages) || data.usages.length < 1 || data.usages.length > USAGES.length ||
      new Set(data.usages).size !== data.usages.length ||
      data.usages.some(usage => !USAGES.includes(usage as TransactionalUsage) || (!scopedAll && (scopedIndividual ? usage === 'cashClose' : commercial && !['orderReady', 'deliveryDispatch'].includes(usage as string)))) ||
      data.releaseSha !== context.releaseSha || data.releaseDigest !== context.releaseDigest ||
      data.epoch !== context.epoch || data.journalIdentityHash !== context.journalIdentityHash ||
      data.accountId !== context.accountId || data.recipientIdentityHash !== context.recipientIdentityHash
      || (scopedAll && data.groupRecipientIdentityHash !== context.groupRecipientIdentityHash)
      || data.maxMessages !== context.maxMessages || JSON.stringify(data.usages) !== JSON.stringify(context.usages))
    throw new Error('GRANT_INVALID');
  const start = instant(data.notBefore), end = instant(data.expiresAt), at = now.getTime();
  if (!Number.isFinite(at) || end <= start || end - start > (commercial && !scopedIndividual && !scopedAll ? 86_400_000 : 900_000) || at < start || at >= end)
    throw new Error('GRANT_TIME_INVALID');
  const signatureText = requireMatch(input.signature, /^[A-Za-z0-9+/]{86}==$/, 'SIGNATURE_INVALID');
  const signature = Buffer.from(signatureText, 'base64');
  if (signature.length !== 64 || signature.toString('base64') !== signatureText) throw new Error('SIGNATURE_INVALID');
  requireMatch(fingerprint, HASH, 'OWNER_KEY_INVALID');
  if (!/^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----\r?\n?$/.test(publicKeyPem)
    || publicKeyPem.length > 4096) throw new Error('OWNER_KEY_INVALID');
  const publicKey = createPublicKey({ key: publicKeyPem, format: 'pem', type: 'spki' });
  if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') throw new Error('OWNER_KEY_INVALID');
  const actual = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest();
  if (!timingSafeEqual(actual, Buffer.from(fingerprint, 'hex'))) throw new Error('OWNER_KEY_INVALID');
  const domain = scopedAll ? 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4' : scopedIndividual ? 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3' : commercial ? 'WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2' : 'WHATSAPP_TRANSACTIONAL_ACTIVATION_V1';
  if (!verify(null, Buffer.from(`${domain}\n${canonical(data)}`), publicKey, signature))
    throw new Error('SIGNATURE_INVALID');
  return data as TransactionalGrantPayload;
}

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

function preflight(context: TransactionalGrantContext, payload: TransactionalGrantPayload,
  fingerprint: string, env: Record<string, string>) {
  const blockers: string[] = [];
  const check = (key: string, expected?: string) => {
    const value = env[key];
    if (!value) blockers.push(`MISSING_${key}`);
    else if (expected !== undefined && value !== expected) blockers.push(`MISMATCH_${key}`);
  };
  if (payload.environment === 'production') {
    check('NODE_ENV', 'production');
    check('WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED', 'true');
    if (env.WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED === 'true') blockers.push('LOCAL_CANARY_MUST_BE_DISABLED');
  } else {
    if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') blockers.push('LOCAL_RUNTIME_REQUIRED');
    check('WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED', 'true');
    if (env.WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED === 'true') blockers.push('COMMERCIAL_MODE_MUST_BE_DISABLED');
  }
  check('WHATSAPP_QR_ALLOW_REAL_SEND', 'false');
  check('RELEASE_COMMIT_SHA', context.releaseSha);
  check('RELEASE_IMAGE_DIGEST', context.releaseDigest);
  check('WHATSAPP_TRANSACTIONAL_EPOCH', context.epoch);
  check('WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256', fingerprint);
  check('WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE');
  check('WHATSAPP_TRANSACTIONAL_APPROVAL_FILE');
  check('WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT');
  return { status: blockers.length === 0 ? 'READY' : 'BLOCKED', blockers, maxMessages: payload.maxMessages,
    expiresAt: payload.expiresAt, runtimeActivated: false };
}

export function runTransactionalGrantTool(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    help: { type: 'boolean' }, context: { type: 'string' }, output: { type: 'string' },
    request: { type: 'string' }, signature: { type: 'string' }, approval: { type: 'string' },
    'owner-public-key': { type: 'string' }, fingerprint: { type: 'string' }, 'env-file': { type: 'string' },
  } });
  if (values.help) return { status: 'OFFLINE_ONLY', runtimeActivated: false,
    usage: ['prepare --context /external/context.json --output /external/new-request-directory',
      'assemble --request /external/request.json --signature /external/signature.bin --output /external/approval.json',
      'verify --context /external/context.json --approval /external/approval.json --owner-public-key /external/owner-public.pem --fingerprint SHA256',
      'preflight --context /external/context.json --approval /external/approval.json --owner-public-key /external/owner-public.pem --fingerprint SHA256 --env-file /external/app.env'],
  };
  if (positionals.length !== 1) throw new Error('TRANSACTIONAL_COMMAND_REQUIRED');
  const command = positionals[0];
  if (command === 'prepare') {
    const context = validateContext(JSON.parse(protectedFile(required(values, 'context')).toString('utf8')));
    const request = prepareTransactionalGrant(context);
    const directory = required(values, 'output');
    privateDirectory(directory);
    mkdirSync(directory, { mode: 0o700 });
    const requestPath = resolve(directory, 'request.json');
    const signingBytesPath = resolve(directory, 'request.signing.bin');
    writeFileSync(requestPath, JSON.stringify(request.payload, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    writeFileSync(signingBytesPath, request.signingBytes, { flag: 'wx', mode: 0o600 });
    return { status: 'UNSIGNED_NOT_AUTHORIZED', runtimeActivated: false, requestPath, signingBytesPath,
      expiresAt: request.payload.expiresAt };
  }
  if (command === 'assemble') {
    const payload = JSON.parse(protectedFile(required(values, 'request')).toString('utf8'));
    const signature = protectedFile(required(values, 'signature'));
    if (signature.length !== 64) throw new Error('TRANSACTIONAL_SIGNATURE_INVALID');
    const envelope = { payload, signature: signature.toString('base64') };
    const approvalPath = required(values, 'output');
    if (!isAbsolute(approvalPath)) throw new Error('TRANSACTIONAL_ABSOLUTE_PATH_REQUIRED');
    writeFileSync(approvalPath, canonical(envelope) + '\n', { flag: 'wx', mode: 0o600 });
    return { status: 'SIGNED_NOT_ACTIVATED', runtimeActivated: false, approvalPath,
      approvalHash: digest(canonical(envelope)) };
  }
  if (command === 'verify' || command === 'preflight') {
    const context = validateContext(JSON.parse(protectedFile(required(values, 'context')).toString('utf8')));
    const envelope = JSON.parse(protectedFile(required(values, 'approval')).toString('utf8'));
    const publicKeyPem = protectedFile(required(values, 'owner-public-key')).toString('utf8');
    const fingerprint = required(values, 'fingerprint');
    const payload = verifyTransactionalGrant(context, envelope, publicKeyPem, fingerprint);
    if (command === 'verify') return { status: 'SIGNATURE_VALID_ONLY', runtimeActivated: false,
      maxMessages: payload.maxMessages, expiresAt: payload.expiresAt };
    const env = values['env-file']
      ? parseEnvFile(protectedFile(required(values, 'env-file')).toString('utf8'))
      : Object.fromEntries([...CONFIG_KEYS, 'NODE_ENV', 'WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED', 'WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED', 'WHATSAPP_QR_ALLOW_REAL_SEND'].map(key => [key, process.env[key] ?? '']));
    return preflight(context, payload, fingerprint, env);
  }
  throw new Error('TRANSACTIONAL_COMMAND_UNSUPPORTED');
}

if (require.main === module) {
  try { console.log(JSON.stringify(runTransactionalGrantTool(process.argv.slice(2)))); }
  catch { console.error('TRANSACTIONAL_OFFLINE_VALIDATION_FAILED: revisa argumentos, permisos, firma y vigencia; no se activo nada.'); process.exitCode = 1; }
}
