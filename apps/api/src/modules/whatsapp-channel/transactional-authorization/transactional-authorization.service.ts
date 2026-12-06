/* eslint-disable security/detect-non-literal-fs-filename -- External absolute deployment paths validated component-by-component; exclusive no-follow journal writes. */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { canonicalLocalCanaryGrantPayload as canonical } from '../../sofia/whatsapp/local-canary/local-canary-grant';

export type TransactionalUsage = 'invoice' | 'paymentReceipt' | 'orderReady' | 'deliveryDispatch' | 'cashClose';
export type TransactionalAuthorizationContext = Readonly<{
  commandId: string; outboundMessageId: string; usage: TransactionalUsage; accountId: string;
  recipientIdentityHash: string; bodyHash: string; payloadHash: string; documentHash: string | null;
  executionVersion: number; claimOwnerHash: string;
}>;
export type TransactionalPermitBinding = Readonly<Pick<TransactionalAuthorizationContext,
  'commandId' | 'outboundMessageId' | 'recipientIdentityHash' | 'bodyHash' | 'documentHash'> &
  Partial<Pick<TransactionalAuthorizationContext, 'executionVersion' | 'claimOwnerHash'>>>;
declare const permitBrand: unique symbol;
export type TransactionalSendPermit = Readonly<{ [permitBrand]: true }>;

type Grant = {
  version: 1 | 2 | 3 | 4; kind: 'WHATSAPP_TRANSACTIONAL_ACTIVATION' | 'WHATSAPP_TRANSACTIONAL_COMMERCIAL' | 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL' | 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL'; environment: 'local' | 'production';
  releaseSha: string; releaseDigest: string; epoch: string; grantId: string; accountId: string;
  recipientIdentityHash: string | null; groupRecipientIdentityHash?: string; usages: TransactionalUsage[]; notBefore: string; expiresAt: string;
  maxMessages: number; journalIdentityHash: string;
};
type Evidence = { grant: Grant; approvalHash: string; configHash: string; root: string; at: number };
type Proof = {
  active: boolean; claimed: boolean; context: TransactionalAuthorizationContext; grantVersion: Grant['version'];
  deadline: number; expiresAt: number; revalidate: () => void;
};
const proofs = new WeakMap<object, Proof>();
const USAGES: readonly string[] = ['invoice', 'paymentReceipt', 'orderReady', 'deliveryDispatch', 'cashClose'];
const CONTEXT_KEYS = ['commandId', 'outboundMessageId', 'usage', 'accountId', 'recipientIdentityHash', 'bodyHash',
  'payloadHash', 'documentHash', 'executionVersion', 'claimOwnerHash'];
const BINDING_KEYS = ['commandId', 'outboundMessageId', 'recipientIdentityHash', 'bodyHash', 'documentHash'];
const GRANT_KEYS = ['version', 'kind', 'environment', 'releaseSha', 'releaseDigest', 'epoch', 'grantId', 'accountId',
  'recipientIdentityHash', 'usages', 'notBefore', 'expiresAt', 'maxMessages', 'journalIdentityHash'];
const CONFIG_KEYS = ['WHATSAPP_TRANSACTIONAL_APPROVAL_FILE', 'WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE',
  'WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256', 'WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT', 'WHATSAPP_TRANSACTIONAL_EPOCH',
  'RELEASE_COMMIT_SHA', 'RELEASE_IMAGE_DIGEST'] as const;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
class Denied extends Error {}
function deny(code: string): never { throw new Denied(`TRANSACTIONAL_${code}`); }
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) deny('EVIDENCE_INVALID');
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) deny('EVIDENCE_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Object.fromEntries(keys.map(key => {
    const property = descriptors[key];
    if (!property?.enumerable || !('value' in property)) deny('EVIDENCE_INVALID');
    return [key, property.value];
  }));
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function instant(value: unknown): number {
  // A single round-tripping UTC representation prevents date rollover/offset ambiguities.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) deny('EVIDENCE_INVALID');
  const at = Date.parse(value);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== value) deny('EVIDENCE_INVALID');
  return at;
}

function snapshotContext(input: TransactionalAuthorizationContext): TransactionalAuthorizationContext {
  try {
    const data = record(input, CONTEXT_KEYS);
    for (const key of ['commandId', 'outboundMessageId', 'accountId']) if (!matches(data[key], ID)) deny('CONTEXT_INVALID');
    for (const key of ['recipientIdentityHash', 'bodyHash', 'payloadHash', 'claimOwnerHash']) if (!matches(data[key], HASH)) deny('CONTEXT_INVALID');
    if (typeof data.executionVersion !== 'number' || !Number.isSafeInteger(data.executionVersion) || data.executionVersion < 0)
      deny('CONTEXT_INVALID');
    if (Object.is(data.executionVersion, -0)) data.executionVersion = 0;
    if (data.documentHash !== null && !matches(data.documentHash, HASH)) deny('CONTEXT_INVALID');
    if (!USAGES.includes(data.usage as string)) deny('CONTEXT_INVALID');
    return Object.freeze(data) as TransactionalAuthorizationContext;
  } catch { deny('CONTEXT_INVALID'); }
}

function proofFor(permit: TransactionalSendPermit, binding: TransactionalPermitBinding, claim = false): Proof {
  try {
    const proof = permit && typeof permit === 'object' ? proofs.get(permit) : undefined;
    if (!proof || !proof.active || proof.claimed || Date.now() >= proof.expiresAt || performance.now() >= proof.deadline)
      deny('PERMIT_INVALID');
    if (claim) proof.claimed = true;
    // Callers can pass the full context, but any supplied extra context fields must also match.
    const data = record(binding, Reflect.ownKeys(binding) as string[]);
    if (BINDING_KEYS.some(key => !Object.hasOwn(data, key)) ||
        Object.keys(data).some(key => !CONTEXT_KEYS.includes(key) || data[key] !== proof.context[key as keyof TransactionalAuthorizationContext]))
      deny('PERMIT_INVALID');
    return proof;
  } catch { deny('PERMIT_INVALID'); }
}

/** Inspection only: never transport authority. The final async assert must run inside the transport fence. */
export function peekTransactionalPermit(permit: TransactionalSendPermit,
  binding: TransactionalPermitBinding): TransactionalAuthorizationContext {
  return proofFor(permit, binding).context;
}

/** Group transport requires the distinct V4 signed recipient scope, never a V1/V2/V3 permit. */
export function peekGroupTransactionalPermit(permit: TransactionalSendPermit,
  binding: TransactionalPermitBinding): TransactionalAuthorizationContext {
  const proof = proofFor(permit, binding);
  if (proof.grantVersion !== 4 || proof.context.usage !== 'cashClose') deny('PERMIT_INVALID');
  return proof.context;
}

/** One claim only, including failure: reserve before async gates, re-read evidence immediately before I/O. */
export async function assertTransactionalPermit(permit: TransactionalSendPermit,
  binding: TransactionalPermitBinding): Promise<TransactionalAuthorizationContext> {
  const proof = permit && typeof permit === 'object' ? proofs.get(permit) : undefined;
  try {
    const valid = proofFor(permit, binding, true);
    valid.revalidate();
    if (!valid.active || Date.now() >= valid.expiresAt || performance.now() >= valid.deadline) deny('PERMIT_INVALID');
    return valid.context;
  } catch {
    if (proof) proof.claimed = true;
    deny('PERMIT_INVALID');
  }
}

function exists(path: string): boolean {
  try { fs.lstatSync(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

function owned(stat: fs.Stats): boolean {
  return typeof process.getuid === 'function' && (stat.uid === process.getuid() || stat.uid === 0);
}

function gitWorktree(path: string): boolean {
  const marker = join(path, '.git');
  if (!exists(marker)) return false;
  const stat = fs.lstatSync(marker);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return true;
  return exists(join(marker, 'HEAD')) && (exists(join(marker, 'objects')) || exists(join(marker, 'commondir')));
}

function safePath(path: string): void {
  if (typeof path !== 'string' || path.length > 4096 || !isAbsolute(path) || resolve(path) !== path || path.includes('\0'))
    deny('DEPLOYMENT_PATH_INVALID');
  for (let part = path; ; part = dirname(part)) {
    const stat = fs.lstatSync(part);
    if (stat.isSymbolicLink() || !owned(stat)) deny('DEPLOYMENT_PATH_INVALID');
    if (part !== path && !stat.isDirectory()) deny('DEPLOYMENT_PATH_INVALID');
    // /tmp is allowed solely as a root-owned sticky ancestor (ephemeral test fixtures).
    if (part !== path && (stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000) !== 0))
      deny('DEPLOYMENT_PATH_INVALID');
    if (stat.isDirectory() && gitWorktree(part)) deny('DEPLOYMENT_PATH_INVALID');
    if (dirname(part) === part) break;
  }
}

function rootIdentity(root: string): string {
  safePath(root);
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || !owned(stat) || (stat.mode & 0o7777) !== 0o700) deny('JOURNAL_ROOT_INVALID');
  return digest(canonical({ dev: stat.dev, ino: stat.ino, uid: stat.uid }));
}

function readBounded(path: string): string {
  safePath(path);
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || !owned(stat) || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1 || stat.size < 1 || stat.size > 16384)
      deny('DEPLOYMENT_FILE_INVALID');
    const buffer = Buffer.alloc(16385);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    const after = fs.fstatSync(fd), pathStat = fs.lstatSync(path);
    safePath(path);
    if (size > 16384 || size !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs ||
        after.ctimeMs !== stat.ctimeMs || pathStat.dev !== stat.dev || pathStat.ino !== stat.ino) deny('DEPLOYMENT_FILE_INVALID');
    const text = buffer.subarray(0, size).toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(buffer.subarray(0, size))) deny('DEPLOYMENT_FILE_INVALID');
    return text;
  } finally { fs.closeSync(fd); }
}

function strictJSON(text: string): unknown {
  const data: unknown = JSON.parse(text);
  // Deployment envelopes use canonical JSON (optional surrounding whitespace only).
  // This also rejects duplicate keys rather than silently accepting JSON.parse's last value.
  if (canonical(data) !== text.trim()) deny('EVIDENCE_INVALID');
  return data;
}

function syncDirectory(root: string): void {
  const fd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function writeExclusive(root: string, name: string, data: string): void {
  const fd = fs.openSync(join(root, name), fs.constants.O_WRONLY | fs.constants.O_CREAT |
    fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  syncDirectory(root);
}

@Injectable()
export class WhatsappTransactionalAuthorizationService {
  constructor(private readonly config: ConfigService) {}

  async inspect(usage: TransactionalUsage): Promise<{ allowed: boolean; blockers: string[]; accountId?: string }> {
    try {
      const evidence = this.evidence(usage);
      this.available(evidence);
      return { allowed: true, blockers: [], accountId: evidence.grant.accountId };
    } catch (error) {
      return { allowed: false, blockers: [error instanceof Denied ? error.message : 'TRANSACTIONAL_EVIDENCE_UNAVAILABLE'] };
    }
  }

  /** Advisory only; no reservation, no signing and no group identifier exposure. */
  async inspectGroupRecipient(accountId: string, groupHash: string): Promise<{ allowed: boolean; blockers: string[] }> {
    try {
      const evidence = this.evidence('cashClose');
      if (evidence.grant.version !== 4 || evidence.grant.accountId !== accountId
        || !matches(groupHash, HASH) || evidence.grant.groupRecipientIdentityHash !== groupHash) deny('GROUP_BINDING_INVALID');
      this.available(evidence);
      return { allowed: true, blockers: [] };
    } catch (error) {
      return { allowed: false, blockers: [error instanceof Denied ? error.message : 'TRANSACTIONAL_EVIDENCE_UNAVAILABLE'] };
    }
  }

  async runOnce<T>(input: TransactionalAuthorizationContext, callback: (permit: TransactionalSendPermit) => Promise<T>): Promise<T> {
    const context = snapshotContext(input);
    let evidence: Evidence;
    let reservation: { slot: string; data: string; command: string; outbound: string };
    try {
      if (typeof callback !== 'function') deny('CONTEXT_INVALID');
      evidence = this.evidence(context.usage, context);
      reservation = this.reserve(evidence, context);
      // Fresh approval/time/epoch/root check AFTER fsync and BEFORE callback. Failure burns budget.
      this.revalidate(evidence, context, reservation);
    } catch (error) {
      if (error instanceof Denied) throw error;
      deny('EVIDENCE_UNAVAILABLE');
    }
    const permit = Object.freeze(Object.create(null)) as TransactionalSendPermit;
    const proof: Proof = {
      active: true, claimed: false, context, grantVersion: evidence.grant.version, expiresAt: instant(evidence.grant.expiresAt),
      deadline: performance.now() + Math.max(0, instant(evidence.grant.expiresAt) - Date.now()),
      revalidate: () => this.revalidate(evidence, context, reservation),
    };
    proofs.set(permit, proof);
    try {
      if (Date.now() >= proof.expiresAt || performance.now() >= proof.deadline) deny('GRANT_TIME_INVALID');
      return await callback(permit);
    }
    finally { proof.active = false; proofs.delete(permit); }
  }

  private evidence(usage: TransactionalUsage, context?: TransactionalAuthorizationContext): Evidence {
    // Distinct signed profiles; a local grant cannot authorize production.
    // Legacy QR sending remains disabled in both profiles.
    const runtime = this.config.get<unknown>('NODE_ENV');
    const commercial = runtime === 'production';
    const localFlag = this.config.get<unknown>('WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED');
    const commercialFlag = this.config.get<unknown>('WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED');
    if (this.config.get<unknown>('WHATSAPP_QR_ALLOW_REAL_SEND') !== false ||
        (commercial ? commercialFlag !== true || localFlag === true :
          (runtime !== 'development' && runtime !== 'test') || localFlag !== true || commercialFlag === true))
      deny('RUNTIME_GATE_BLOCKED');
    const config = Object.fromEntries(CONFIG_KEYS.map(key => [key, this.config.get<unknown>(key)]));
    if (Object.values(config).some(value => typeof value !== 'string' || value.length === 0 || value.length > 4096) ||
        !matches(config.WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256, HASH) ||
        !matches(config.WHATSAPP_TRANSACTIONAL_EPOCH, ID) || !matches(config.RELEASE_COMMIT_SHA, /^[a-f0-9]{40}$/) ||
        !matches(config.RELEASE_IMAGE_DIGEST, /^sha256:[a-f0-9]{64}$/)) deny('CONFIG_INVALID');
    if (!USAGES.includes(usage)) deny('USAGE_INVALID');
    const root = config.WHATSAPP_TRANSACTIONAL_JOURNAL_ROOT as string;
    const identity = rootIdentity(root);
    const pem = readBounded(config.WHATSAPP_TRANSACTIONAL_OWNER_PUBLIC_KEY_FILE as string);
    if (pem.length > 4096 || !/^-----BEGIN PUBLIC KEY-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END PUBLIC KEY-----\r?\n?$/.test(pem))
      deny('OWNER_KEY_INVALID');
    const publicKey = createPublicKey({ key: pem, format: 'pem', type: 'spki' });
    if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') deny('OWNER_KEY_INVALID');
    const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest();
    if (!timingSafeEqual(fingerprint, Buffer.from(config.WHATSAPP_TRANSACTIONAL_OWNER_KEY_SHA256 as string, 'hex')))
      deny('OWNER_KEY_INVALID');
    const envelope = record(strictJSON(readBounded(config.WHATSAPP_TRANSACTIONAL_APPROVAL_FILE as string)), ['payload', 'signature']);
    const scopedAll = commercial && envelope.payload !== null && typeof envelope.payload === 'object'
      && Object.getOwnPropertyDescriptor(envelope.payload, 'version')?.value === 4;
    const data = record(envelope.payload, scopedAll ? [...GRANT_KEYS, 'groupRecipientIdentityHash'] : GRANT_KEYS);
    const scopedIndividual = commercial && data.version === 3;
    const profileMatches = commercial
      ? scopedAll
        ? data.kind === 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL' && data.environment === 'production'
          && matches(data.recipientIdentityHash, HASH) && matches(data.groupRecipientIdentityHash, HASH)
          && data.groupRecipientIdentityHash !== data.recipientIdentityHash
        : scopedIndividual
        ? data.kind === 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL' && data.environment === 'production' && matches(data.recipientIdentityHash, HASH)
        : data.version === 2 && data.kind === 'WHATSAPP_TRANSACTIONAL_COMMERCIAL'
          && data.environment === 'production' && data.recipientIdentityHash === null
      : data.version === 1 && data.kind === 'WHATSAPP_TRANSACTIONAL_ACTIVATION'
        && data.environment === 'local' && matches(data.recipientIdentityHash, HASH);
    if (!profileMatches ||
        !matches(data.grantId, ID) || !matches(data.accountId, ID) ||
        !Number.isInteger(data.maxMessages) || Number(data.maxMessages) < 1 || Number(data.maxMessages) > (scopedAll ? 5 : scopedIndividual ? 4 : commercial ? 500 : 2) ||
        !Array.isArray(data.usages) || data.usages.length < 1 || data.usages.length > USAGES.length ||
        new Set(data.usages).size !== data.usages.length || data.usages.some(value => !USAGES.includes(value) || (!scopedAll && (scopedIndividual ? value === 'cashClose' : commercial && !['orderReady', 'deliveryDispatch'].includes(value)))) ||
        !data.usages.includes(usage) || data.releaseSha !== config.RELEASE_COMMIT_SHA || data.releaseDigest !== config.RELEASE_IMAGE_DIGEST ||
        data.epoch !== config.WHATSAPP_TRANSACTIONAL_EPOCH || data.journalIdentityHash !== identity) deny('GRANT_INVALID');
    const expectedRecipient = scopedAll && usage === 'cashClose' ? data.groupRecipientIdentityHash : data.recipientIdentityHash;
    if (context && (data.accountId !== context.accountId ||
      ((!commercial || scopedIndividual || scopedAll) && expectedRecipient !== context.recipientIdentityHash))) deny('CONTEXT_BINDING_INVALID');
    const start = instant(data.notBefore), end = instant(data.expiresAt), at = Date.now();
    if (!Number.isFinite(at) || end <= start || end - start > (commercial && !scopedIndividual && !scopedAll ? 86400000 : 900000) || at < start || at >= end) deny('GRANT_TIME_INVALID');
    if (!matches(envelope.signature, /^[A-Za-z0-9+/]{86}==$/)) deny('SIGNATURE_INVALID');
    const signature = Buffer.from(envelope.signature, 'base64');
    const domain = scopedAll ? 'WHATSAPP_TRANSACTIONAL_SCOPED_ALL_V4' : scopedIndividual ? 'WHATSAPP_TRANSACTIONAL_SCOPED_INDIVIDUAL_V3' : commercial ? 'WHATSAPP_TRANSACTIONAL_COMMERCIAL_V2' : 'WHATSAPP_TRANSACTIONAL_ACTIVATION_V1';
    if (signature.length !== 64 || signature.toString('base64') !== envelope.signature ||
        !verify(null, Buffer.from(`${domain}\n${canonical(data)}`), publicKey, signature)) deny('SIGNATURE_INVALID');
    return { grant: data as Grant, approvalHash: digest(canonical(envelope)), configHash: digest(canonical(config)), root, at };
  }

  private slotNames(evidence: Evidence): string[] {
    // grantId, NOT approval signature/hash/epoch, owns the quota across resigning and restarts.
    const prefix = `slot-${digest(evidence.grant.grantId)}`;
    return Array.from({ length: evidence.grant.version === 2 ? 500 : evidence.grant.version === 4 ? 5 : evidence.grant.version === 3 ? 4 : 2 }, (_, index) => `${prefix}-${index + 1}.json`);
  }

  private available(evidence: Evidence, locked = false): string {
    if (rootIdentity(evidence.root) !== evidence.grant.journalIdentityHash) deny('JOURNAL_ROOT_INVALID');
    if (!locked && exists(join(evidence.root, '.lock'))) deny('JOURNAL_LOCKED');
    const names = this.slotNames(evidence);
    // Every existing file, even empty/corrupt/symlink, consumes its slot. Never repair it.
    const used = names.filter(name => exists(join(evidence.root, name))).length;
    if (used >= evidence.grant.maxMessages) deny('QUOTA_EXHAUSTED');
    return names.find(name => !exists(join(evidence.root, name)))!;
  }

  private reserve(evidence: Evidence, context: TransactionalAuthorizationContext) {
    const root = evidence.root, lock = join(root, '.lock');
    if (rootIdentity(root) !== evidence.grant.journalIdentityHash) deny('JOURNAL_ROOT_INVALID');
    try { fs.mkdirSync(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') deny('JOURNAL_LOCKED');
      throw error;
    }
    // Unknown I/O failures retain the lock. No stale-lock recovery/rearm exists here.
    const release = () => {
      try { fs.rmdirSync(lock); syncDirectory(root); }
      catch (error) {
        // A failed unlock fsync is uncertain: restore the fail-closed marker, never steal it.
        try { fs.mkdirSync(lock, { mode: 0o700 }); syncDirectory(root); } catch { /* already locked or storage unavailable */ }
        throw error;
      }
    };
    try {
      syncDirectory(root);
      const fresh = this.evidence(context.usage, context);
      if (fresh.approvalHash !== evidence.approvalHash || fresh.configHash !== evidence.configHash) deny('APPROVAL_CHANGED');
      const command = `command-${digest(context.commandId)}.json`;
      const outbound = `outbound-${digest(context.outboundMessageId)}.json`;
      if (exists(join(root, command))) deny('COMMAND_RESERVED');
      if (exists(join(root, outbound))) deny('OUTBOUND_RESERVED');
      const slot = this.available(evidence, true);
      const data = canonical({ version: 1, state: 'UNKNOWN_RESULT', context, grantId: evidence.grant.grantId,
        approvalHash: evidence.approvalHash, epoch: evidence.grant.epoch, reservedAt: new Date(Date.now()).toISOString() });
      writeExclusive(root, slot, data);
      writeExclusive(root, command, data);
      writeExclusive(root, outbound, data);
      release();
      return { slot, data, command, outbound };
    } catch (error) {
      if (error instanceof Denied) release();
      throw error;
    }
  }

  private revalidate(original: Evidence, context: TransactionalAuthorizationContext,
    reservation: { slot: string; data: string; command: string; outbound: string }): void {
    const fresh = this.evidence(context.usage, context);
    if (fresh.at < original.at || fresh.approvalHash !== original.approvalHash || fresh.configHash !== original.configHash)
      deny('APPROVAL_CHANGED');
    if (exists(join(original.root, '.lock'))) deny('JOURNAL_LOCKED');
    for (const name of [reservation.slot, reservation.command, reservation.outbound])
      if (readBounded(join(original.root, name)) !== reservation.data) deny('RESERVATION_INVALID');
    if (Date.now() >= instant(original.grant.expiresAt)) deny('GRANT_TIME_INVALID');
  }
}
