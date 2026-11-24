/* eslint-disable security/detect-non-literal-fs-filename -- Canonical externally pinned root and UUID mission; fixed descendants, no-follow exclusive writes. */
import fs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  assertVerifiedLocalCanaryGrant, canonicalLocalCanaryGrantPayload,
  localCanaryGrantHash, type VerifiedLocalCanaryGrant,
} from './local-canary-grant';

export type LocalCanaryJournalOptions = Readonly<{
  rootPath: string; expectedRootPath: string; canaryId: string;
}>;
export type LocalCanaryJournalReservation = Readonly<{
  version: 1; canaryId: string; grantHash: string; slot: number;
  templateId: 'PICKUP_READY_TEST' | 'DELIVERY_DISPATCHED_TEST'; reservedAt: string;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
class Denied extends Error {}
function deny(code: string): never { throw new Denied(`LOCAL_CANARY_JOURNAL_${code}`); }
function corrupt(): never { throw new Error('LOCAL_CANARY_JOURNAL_STATE_INVALID'); }
function same(a: unknown, b: unknown): boolean {
  return canonicalLocalCanaryGrantPayload(a) === canonicalLocalCanaryGrantPayload(b);
}

/**
 * Offline host quota only; no provider, database, enrollment or runtime registration.
 * Mandatory future facade order: reserve+fsync -> DB commit/checkpoint -> fresh gates
 * and a single fenced I/O. A receipt is evidence of consumption, NEVER send authority.
 * No refund, lock stealing, repair or rearm API exists. Finalization is disabled until
 * a separately reviewed trusted executor can attest DB/provider evidence.
 *
 * SECURITY BOUNDARY: custody must protect this dedicated root from the application,
 * backups/restore and other writers. Same-UID/root attackers or complete filesystem
 * loss/rollback cannot be detected by a filesystem journal alone. Live integration
 * MUST require an externally held mission/root epoch gate; missing/rolled-back host
 * state must revoke that epoch, never provision a replacement automatically.
 */
export class LocalCanaryJournal {
  readonly #root: string;
  readonly #canaryId: string;
  readonly #device: number;
  readonly #inode: number;

  constructor(options: LocalCanaryJournalOptions) {
    if (!options || !UUID.test(options.canaryId) || typeof options.canaryId !== 'string' ||
        typeof options.rootPath !== 'string' || !isAbsolute(options.rootPath) ||
        options.rootPath !== resolve(options.rootPath) || options.expectedRootPath !== options.rootPath ||
        typeof process.getuid !== 'function') deny('ROOT_INVALID');
    this.#root = options.rootPath;
    this.#canaryId = options.canaryId;
    try {
      const stat = this.directory(this.#root);
      this.#device = stat.dev;
      this.#inode = stat.ino;
      this.checkRoot();
    } catch { deny('ROOT_INVALID'); }
  }

  arm(grant: VerifiedLocalCanaryGrant): void {
    this.checkGrant(grant);
    this.locked(() => {
      this.checkGrant(grant);
      if (fs.readdirSync(this.#root).some((name) => name !== '.lock')) deny('ALREADY_ARMED');
      const metadata = this.metadata(grant);
      this.writeExclusive(join(this.#root, 'root.json'), metadata);
      const mission = join(this.#root, this.#canaryId);
      fs.mkdirSync(mission, { mode: 0o700 });
      this.directory(mission);
      this.syncDirectory(this.#root);
      this.writeExclusive(join(mission, 'grant.json'), metadata);
    });
  }

  reserve(grant: VerifiedLocalCanaryGrant, template: string): LocalCanaryJournalReservation {
    this.checkGrant(grant);
    if (template !== 'PICKUP_READY_TEST' && template !== 'DELIVERY_DISPATCHED_TEST') deny('TEMPLATE_INVALID');
    return this.locked(() => {
      this.checkGrant(grant);
      const names = fs.readdirSync(this.#root).filter((name) => name !== '.lock');
      if (!names.length) deny('NOT_ARMED');
      if (!same([...names].sort(), [this.#canaryId, 'root.json'].sort())) corrupt();
      const rootMetadata = this.read(join(this.#root, 'root.json'));
      if (typeof rootMetadata.grantHash !== 'string') corrupt();
      if (rootMetadata.grantHash !== localCanaryGrantHash(grant)) deny('GRANT_MISMATCH');
      if (!same(rootMetadata, this.metadata(grant))) corrupt();
      const mission = join(this.#root, this.#canaryId);
      this.directory(mission);
      if (!same(this.read(join(mission, 'grant.json')), rootMetadata)) corrupt();
      const entries = fs.readdirSync(mission);
      if (entries.some((name) => !/^(grant\.json|[12]\.(reserve|result)\.json)$/.test(name))) corrupt();
      const reservations: LocalCanaryJournalReservation[] = [];
      const results: (string | null)[] = [];
      for (const slot of [1, 2]) {
        const reservedName = `${slot}.reserve.json`;
        const resultName = `${slot}.result.json`;
        if (!entries.includes(reservedName)) {
          if (entries.includes(resultName) || (slot === 1 && entries.includes('2.reserve.json'))) corrupt();
          continue;
        }
        const data = this.read(join(mission, reservedName));
        if ((data.templateId !== 'PICKUP_READY_TEST' && data.templateId !== 'DELIVERY_DISPATCHED_TEST') ||
            typeof data.reservedAt !== 'string') corrupt();
        const reservedAt = new Date(data.reservedAt);
        if (!Number.isFinite(reservedAt.getTime()) || reservedAt.toISOString() !== data.reservedAt ||
            reservedAt.getTime() > Date.now() || reservedAt.getTime() < Date.parse(grant.payload.notBefore) ||
            reservedAt.getTime() >= Date.parse(grant.payload.expiresAt)) corrupt();
        const expected: LocalCanaryJournalReservation = { version: 1, canaryId: this.#canaryId,
          grantHash: localCanaryGrantHash(grant), slot, templateId: data.templateId, reservedAt: data.reservedAt };
        if (!same(data, expected) || reservations.some((r) => r.templateId === data.templateId)) corrupt();
        reservations.push(expected);
        if (!entries.includes(resultName)) { results.push(null); continue; }
        const result = this.read(join(mission, resultName));
        if (!['SENT', 'REJECTED', 'UNKNOWN_RESULT'].includes(String(result.result)) ||
            typeof result.finalizedAt !== 'string') corrupt();
        const finalizedAt = new Date(result.finalizedAt);
        if (!Number.isFinite(finalizedAt.getTime()) || finalizedAt.toISOString() !== result.finalizedAt ||
            finalizedAt < reservedAt || finalizedAt.getTime() > Date.now() ||
            !same(result, { ...expected, result: result.result, finalizedAt: result.finalizedAt })) corrupt();
        results.push(String(result.result));
      }
      // A second reservation cannot legitimately predate settlement of the first.
      if (reservations.length === 2 && results[0] === null) corrupt();
      if (results.includes('UNKNOWN_RESULT')) deny('UNKNOWN_RESULT');
      if (results.includes(null)) deny('PENDING');
      if (reservations.length >= 2) deny('EXHAUSTED');
      if (reservations.some((r) => r.templateId === template)) deny('TEMPLATE_REPLAY');
      this.checkGrant(grant);
      const receipt: LocalCanaryJournalReservation = Object.freeze({ version: 1,
        canaryId: this.#canaryId, grantHash: localCanaryGrantHash(grant),
        slot: reservations.length + 1, templateId: template, reservedAt: new Date().toISOString() });
      this.writeExclusive(join(mission, `${receipt.slot}.reserve.json`), receipt);
      // Expiry during persistence consumes the slot but never returns a usable receipt.
      this.checkGrant(grant);
      return receipt;
    });
  }

  finalize(..._args: unknown[]): never { deny('TRUSTED_EXECUTOR_REQUIRED'); }

  private checkGrant(grant: VerifiedLocalCanaryGrant): void {
    assertVerifiedLocalCanaryGrant(grant, new Date());
    if (grant.payload.canaryId !== this.#canaryId) deny('MISSION_MISMATCH');
  }

  private metadata(grant: VerifiedLocalCanaryGrant): Record<string, unknown> {
    return { version: 1, canaryId: this.#canaryId, grantHash: localCanaryGrantHash(grant),
      rootPath: this.#root, device: this.#device, inode: this.#inode };
  }

  private directory(path: string): fs.Stats {
    const stat = fs.lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid!() ||
        (stat.mode & 0o7777) !== 0o700) corrupt();
    return stat;
  }

  private checkRoot(): void {
    const stat = this.directory(this.#root);
    if (stat.dev !== this.#device || stat.ino !== this.#inode || fs.realpathSync(this.#root) !== this.#root) corrupt();
    for (let path = this.#root; ; path = dirname(path)) {
      if (fs.lstatSync(path).isSymbolicLink()) corrupt();
      // A dedicated host root must not live inside any repository/worktree.
      if (fs.existsSync(join(path, '.git'))) corrupt();
      if (dirname(path) === path) break;
    }
  }

  private syncDirectory(path: string): void {
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }

  private writeExclusive(path: string, data: unknown): void {
    const fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_CREAT |
      fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, canonicalLocalCanaryGrantPayload(data), 'utf8');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    this.syncDirectory(dirname(path));
  }

  private read(path: string): Record<string, unknown> {
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid!() || (stat.mode & 0o7777) !== 0o600 ||
          stat.nlink !== 1 || stat.size > 4096) corrupt();
      const data: unknown = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) corrupt();
      return data as Record<string, unknown>;
    } finally { fs.closeSync(fd); }
  }

  private locked<T>(work: () => T): T {
    const lock = join(this.#root, '.lock');
    try { this.checkRoot(); } catch { deny('ROOT_INVALID'); }
    try { fs.mkdirSync(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') deny('LOCKED');
      deny('IO_UNCERTAIN');
    }
    const release = () => {
      try { fs.rmdirSync(lock); this.syncDirectory(this.#root); }
      catch {
        // Never repair an uncertain operation or automatically steal an orphan lock.
        try { fs.mkdirSync(lock, { mode: 0o700 }); this.syncDirectory(this.#root); } catch { /* already closed */ }
        deny('IO_UNCERTAIN');
      }
    };
    let result: T;
    try {
      this.syncDirectory(this.#root);
      this.checkRoot();
      result = work();
    } catch (error) {
      // Known policy denials made no unsafe change; all I/O/corruption leaves the lock.
      if (error instanceof Denied) { release(); throw error; }
      deny('IO_UNCERTAIN');
    }
    release();
    return result;
  }
}
