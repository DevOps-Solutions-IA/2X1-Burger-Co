/* eslint-disable security/detect-non-literal-fs-filename -- Deployment-owned, bounded paths only; no HTTP input. */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createPublicKey, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { deterministicNotificationHash } from '../../notifications/domain';
import { NOTICE_CONTRACT, noticeHash, noticeId, sha256, type AutomaticDeployment } from './automatic-notice.contract';

const MAX_FILE = 16384;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const reservationSchema = z.strictObject({
  keyHash: noticeHash, accountHash: noticeHash, recipientHash: noticeHash, payloadHash: noticeHash,
  authorizationId: noticeId, attemptId: noticeId, providerMessageHash: noticeHash,
  day: z.string().regex(DAY), reservedAt: z.iso.datetime(),
});
type Reservation = z.infer<typeof reservationSchema>;
const receiptSchema = z.strictObject({ providerMessageHash: noticeHash, accountHash: noticeHash, payloadHash: noticeHash,
  hash: noticeHash, deliveredAt: z.iso.datetime() });
const epochSchema = z.strictObject({ deploymentId: noticeId, activeEpoch: z.number().int().positive() });
function requireCondition(value: unknown): asserts value {
  if (!value) throw new Error('FC05_AUTHORITY_OR_JOURNAL_INVALID');
}
function owned(s: fs.Stats) { return typeof process.getuid === 'function' && (s.uid === 0 || s.uid === process.getuid()); }
function pathExists(p: string) {
  try { fs.lstatSync(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; }
}
function trustedPath(p: string) {
  requireCondition(isAbsolute(p) && resolve(p) === p && !p.includes('\0'));
  for (let part = p; ; part = dirname(part)) {
    const s = fs.lstatSync(part);
    requireCondition(owned(s) && !s.isSymbolicLink());
    if (part !== p) requireCondition(s.isDirectory() && ((s.mode & 0o022) === 0 || (s.uid === 0 && (s.mode & 0o1000) !== 0)));
    if (s.isDirectory()) requireCondition(!pathExists(join(part, '.git')));
    if (dirname(part) === part) break;
  }
}
function readPrivate(p: string) {
  trustedPath(p);
  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd);
    requireCondition(s.isFile() && owned(s) && (s.mode & 0o7777) === 0o600 && s.nlink === 1 && s.size > 0 && s.size <= MAX_FILE);
    const b = Buffer.alloc(MAX_FILE + 1); let size = 0;
    while (size < b.length) { const n = fs.readSync(fd, b, size, b.length - size, null); if (!n) break; size += n; }
    const end = fs.fstatSync(fd), actual = fs.lstatSync(p);
    requireCondition(size === s.size && end.size === s.size && end.mtimeMs === s.mtimeMs && end.ctimeMs === s.ctimeMs
      && actual.dev === s.dev && actual.ino === s.ino);
    const value = b.subarray(0, size).toString('utf8');
    requireCondition(Buffer.from(value).equals(b.subarray(0, size)));
    return value;
  } finally { fs.closeSync(fd); }
}
function syncDirectory(p: string) {
  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function writeExclusive(root: string, name: string, value: unknown) {
  const fd = fs.openSync(join(root, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  syncDirectory(root);
}
export function automaticJournalIdentity(root: string) {
  trustedPath(root);
  const s = fs.lstatSync(root);
  requireCondition(s.isDirectory() && (s.mode & 0o7777) === 0o700);
  return deterministicNotificationHash({ dev: s.dev, ino: s.ino, uid: s.uid });
}
// Owner signs a unique deployment identity bound to the exact release and the
// external journal inode. A different image, checkout or replacement root
// cannot silently reuse this deployment authority.
export function automaticDeploymentIdentity(releaseSha: string, releaseDigest: string, journalIdentityHash: string) {
  requireCondition(/^[a-f0-9]{40}$/.test(releaseSha) && /^sha256:[a-f0-9]{64}$/.test(releaseDigest)
    && noticeHash.safeParse(journalIdentityHash).success);
  return deterministicNotificationHash({ contract: NOTICE_CONTRACT, releaseSha, releaseDigest, journalIdentityHash });
}
export const automaticProviderHash = (accountHash: string, jid: string, id: string) =>
  deterministicNotificationHash({ accountHash, jid, id });
const dayNow = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Bogota', dateStyle: 'short' }).format(new Date());

@Injectable()
export class AutomaticNoticeAuthority {
  constructor(private readonly config: ConfigService) {}
  isEnabled() {
    return this.config.get<boolean>('FC05_AUTOMATIC_TRANSPORT_ENABLED') === true
      && this.config.get<string>('NODE_ENV') === 'production'
      && this.config.get<boolean>('WHATSAPP_QR_ALLOW_REAL_SEND') !== true
      && this.config.get<boolean>('WHATSAPP_TRANSACTIONAL_COMMERCIAL_ENABLED') !== true
      && this.config.get<boolean>('WHATSAPP_TRANSACTIONAL_LOCAL_CANARY_ENABLED') !== true;
  }
  private required(name: string) {
    const value = this.config.get<string>(name); requireCondition(typeof value === 'string' && value.length > 0); return value;
  }
  private root() {
    const root = this.required('FC05_AUTOMATIC_JOURNAL_ROOT');
    requireCondition(automaticJournalIdentity(root) === this.required('FC05_AUTOMATIC_JOURNAL_IDENTITY_SHA256'));
    return root;
  }
  deployment(): AutomaticDeployment | null {
    try {
      if (!this.isEnabled()) return null;
      const root = this.root();
      requireCondition(!pathExists(join(root, '.reservation-lock')));
      const deploymentId = automaticDeploymentIdentity(this.required('RELEASE_COMMIT_SHA'),
        this.required('RELEASE_IMAGE_DIGEST'), automaticJournalIdentity(root));
      requireCondition(deploymentId === this.required('FC05_AUTOMATIC_DEPLOYMENT_ID'));
      if (this.config.get<boolean>('FC05_AUTOMATIC_OPERATIONAL_ENABLED') === true) {
        // One installation setting; all routine dispatch authority comes from audited policy and live account.
        return { mode:'operational', deploymentId, activeEpoch:1 };
      }
      const pem = readPrivate(this.required('FC05_AUTOMATIC_OWNER_PUBLIC_KEY_FILE'));
      requireCondition(/^-----BEGIN PUBLIC KEY-----\r?\n/.test(pem));
      const key = createPublicKey(pem);
      requireCondition(key.asymmetricKeyType === 'ed25519' && sha256(key.export({ type: 'spki', format: 'der' })) === this.required('FC05_AUTOMATIC_OWNER_KEY_SHA256'));
      const epoch = epochSchema.parse(JSON.parse(readPrivate(this.required('FC05_AUTOMATIC_EPOCH_FILE'))));
      requireCondition(epoch.deploymentId === deploymentId);
      const envelope: unknown = JSON.parse(readPrivate(this.required('FC05_AUTOMATIC_GRANT_FILE')));
      return { ...epoch, key, envelope };
    } catch { return null; }
  }
  reserve(input: { key: string; accountHash: string; jid: string; payloadHash: string; authorizationId: string;
    attemptId: string; dailyLimit: number; perDestinationDailyLimit: number; expiresAt: Date }) {
    requireCondition(this.isEnabled() && input.expiresAt > new Date());
    const root = this.root();
    const lock = join(root, '.reservation-lock');
    // A crash/uncertain fsync leaves a permanent fence; never steal or clear it automatically.
    fs.mkdirSync(lock, { mode: 0o700 }); syncDirectory(root);
    const reserveDurably = () => {
      const keyHash = sha256(input.key), day = dayNow(), recipientHash = sha256(input.jid);
      const accountHash = noticeHash.parse(input.accountHash);
      const keyFile = 'k-' + keyHash + '.json';
      if (pathExists(join(root, keyFile))) return null;
      const files = fs.readdirSync(root).filter(n => n.startsWith('q-' + day + '-'));
      let total = 0, recipient = 0;
      for (const file of files) {
        requireCondition(/^q-\d{4}-\d{2}-\d{2}-[a-f0-9]{64}\.json$/.test(file));
        const value = reservationSchema.parse(JSON.parse(readPrivate(join(root, file))));
        requireCondition(value.day === day && file === 'q-' + day + '-' + value.keyHash + '.json');
        if (value.accountHash === accountHash) {
          total++; if (value.recipientHash === recipientHash) recipient++;
        }
      }
      if (total >= input.dailyLimit || recipient >= input.perDestinationDailyLimit) return null;
      const messageId = randomBytes(16).toString('hex').toUpperCase();
      const providerMessageHash = automaticProviderHash(accountHash, input.jid, messageId);
      const record = reservationSchema.parse({ keyHash, day, accountHash, recipientHash,
        payloadHash: input.payloadHash, authorizationId: input.authorizationId, attemptId: input.attemptId,
        providerMessageHash, reservedAt: new Date().toISOString() });
      // All three writes must be durable before I/O. Partial reservations never permit a retry.
      writeExclusive(root, keyFile, record);
      writeExclusive(root, 'q-' + day + '-' + keyHash + '.json', record);
      writeExclusive(root, 'm-' + providerMessageHash + '.json', record);
      requireCondition(this.root() === root && input.expiresAt > new Date());
      return { messageId, record };
    };
    // Only successful evaluation (including a quota/duplicate refusal) may
    // remove the fence. Any earlier exception leaves it in place.
    const result = reserveDurably();
    fs.rmdirSync(lock);
    try {
      syncDirectory(root);
    } catch (error) {
      // An uncertain directory sync must never authorize a second dispatch.
      fs.mkdirSync(lock, { mode: 0o700 });
      throw error;
    }
    return result;
  }
  acceptance(record: Reservation, observedAt: Date) {
    const root = this.root();
    const stored = reservationSchema.parse(JSON.parse(readPrivate(join(root, 'm-' + record.providerMessageHash + '.json'))));
    requireCondition(deterministicNotificationHash(stored) === deterministicNotificationHash(record));
    const acceptanceHash = deterministicNotificationHash({ record, acceptedAt: observedAt.toISOString() });
    writeExclusive(root, 'a-' + record.providerMessageHash + '.json', { record, acceptanceHash, acceptedAt: observedAt.toISOString() });
    return acceptanceHash;
  }
  // Route status events by the exact durable reservation, not by an ID prefix.
  // This check does not create a receipt or change notice state.
  ownsStatus(accountHash: string, jid: string, providerId: string): boolean {
    if (!this.isEnabled()) return false;
    const root = this.root(), hash = automaticProviderHash(accountHash, jid, providerId);
    const mapping = join(root, 'm-' + hash + '.json');
    if (!pathExists(mapping)) return false;
    const record = reservationSchema.parse(JSON.parse(readPrivate(mapping)));
    requireCondition(record.accountHash === accountHash && record.recipientHash === sha256(jid)
      && record.providerMessageHash === hash);
    return true;
  }
  // Called exclusively from the verified Baileys event path, not from any HTTP status endpoint.
  recordReceipt(accountHash: string, jid: string, providerId: string, receivedAt: Date) {
    if (!this.isEnabled()) return;
    const root = this.root(), providerMessageHash = automaticProviderHash(accountHash, jid, providerId);
    const mapping = join(root, 'm-' + providerMessageHash + '.json');
    if (!pathExists(mapping)) return;
    const record = reservationSchema.parse(JSON.parse(readPrivate(mapping)));
    requireCondition(record.accountHash === accountHash && record.recipientHash === sha256(jid)
      && record.providerMessageHash === providerMessageHash && receivedAt >= new Date(record.reservedAt));
    const name = 'd-' + providerMessageHash + '.json';
    if (pathExists(join(root, name))) return;
    const value = { accountHash, providerMessageHash, payloadHash: record.payloadHash, deliveredAt: receivedAt.toISOString() };
    writeExclusive(root, name, { ...value, hash: deterministicNotificationHash(value) });
  }
  readReceipt(input: { accountHash: string; providerMessageHash: string; payloadHash: string }) {
    try {
      const root = this.root(), h = noticeHash.parse(input.providerMessageHash);
      const receipt = receiptSchema.parse(JSON.parse(readPrivate(join(root, 'd-' + h + '.json'))));
      const { hash, ...facts } = receipt;
      const stored = reservationSchema.parse(JSON.parse(readPrivate(join(root, 'm-' + h + '.json'))));
      if (hash !== deterministicNotificationHash(facts) || receipt.accountHash !== input.accountHash
        || receipt.providerMessageHash !== h || receipt.payloadHash !== input.payloadHash
        || stored.accountHash !== input.accountHash || stored.payloadHash !== input.payloadHash) return null;
      return { hash, deliveredAt: new Date(receipt.deliveredAt) };
    } catch { return null; }
  }
}
