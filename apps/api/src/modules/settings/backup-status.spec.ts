import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { SettingsService } from './settings.service';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const service = new SettingsService({ auditLog: { findMany: async () => [] } } as unknown as PrismaService, {} as AuditService);
const keys = ['BACKUP_DIR', 'BACKUP_ENVIRONMENT', 'BACKUP_CRON_SCHEDULE'] as const;
let previous: Record<string, string | undefined>;
let dir: string;
const oldName = 'backup-fc03qa-20261201-020000.dump.gpg';
const newerName = 'backup-fc03qa-20261202-020000.dump.gpg';
async function fixture(name: string, createdAt: string, environment = 'fc03qa') {
  const data = 'encrypted synthetic backup';
  const metadata = JSON.stringify({ formatVersion: 2, encryptedFile: name, encryptedSizeBytes: Buffer.byteLength(data), encryptedSha256: sha(data), createdAt, sourceSha: 'a'.repeat(40), migrationCount: 44, migrationDigest: 'b'.repeat(64), databaseIdentityHash: `sha256:${'c'.repeat(64)}`, recipientFingerprint: 'D'.repeat(40), signingFingerprint: 'E'.repeat(40), environment });
  for (const [suffix, content] of Object.entries({ '': data, '.sha256': `${sha(data)}  ${name}\n`, '.sig': 'signature fixture', '.metadata.json': metadata, '.metadata.json.sha256': `${sha(metadata)}  ${name}.metadata.json\n`, '.metadata.json.sig': 'signature fixture' })) {
    // All paths are generated inside the test-owned temporary directory.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await writeFile(path.join(dir, name + suffix), content);
  }
}

describe('FC03 backup detection is not restoration certification', () => {
  beforeEach(async () => {
    previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    dir = await mkdtemp(path.join(tmpdir(), 'fc03-backup-status-'));
    process.env.BACKUP_DIR = dir;
    process.env.BACKUP_ENVIRONMENT = 'fc03qa';
    process.env.BACKUP_CRON_SCHEDULE = '0 2 * * *';
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2026-12-06T10:00:00Z'));
  });
  afterEach(async () => {
    jest.useRealTimers();
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(dir, { recursive: true, force: true });
  });
  it('detects a complete encrypted metadata v2 set without exposing its path or asserting recovery', async () => {
    await fixture(oldName, '2026-12-01T02:00:00Z');
    const result = (await service.getOperationsStatus()).backup;
    expect(result.latest).toEqual({ fileName: oldName, createdAt: '2026-12-01T02:00:00.000Z', sizeBytes: 26 });
    expect(result.detectionStatus).toBe('DETECTED_NOT_RESTORE_VERIFIED');
    expect(result.scheduleVerified).toBe(false);
    expect(result.scheduleTimezone).toBe('UTC');
    expect(result.nextRunAt).toBe('2026-12-07T02:00:00.000Z');
  });
  it('ignores incomplete newer sets and uses the previous complete backup', async () => {
    await fixture(oldName, '2026-12-01T02:00:00Z');
    await fixture(newerName, '2026-12-02T02:00:00Z');
    await rm(path.join(dir, newerName + '.sig'));
    expect((await service.getOperationsStatus()).backup.latest?.fileName).toBe(oldName);
  });
  it.each(['.metadata.json', '.sha256', '.metadata.json.sha256', ''])('rejects damaged %s sidecar or mismatched archive size', async suffix => {
    await fixture(oldName, '2026-12-01T02:00:00Z');
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await writeFile(path.join(dir, oldName + suffix), 'corruption');
    expect((await service.getOperationsStatus()).backup).toMatchObject({ latest: null, detectionStatus: 'INCOMPLETE' });
  });
  it('does not follow symlink sidecars', async () => {
    await fixture(oldName, '2026-12-01T02:00:00Z');
    await rm(path.join(dir, oldName + '.sig'));
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await symlink(path.join(dir, oldName + '.metadata.json.sig'), path.join(dir, oldName + '.sig'));
    expect((await service.getOperationsStatus()).backup.detectionStatus).toBe('INCOMPLETE');
  });
  it('does not identify another environment or future metadata as this backup', async () => {
    await fixture(oldName, '2026-12-01T02:00:00Z', 'other');
    await fixture(newerName, '2027-01-01T02:00:00Z');
    expect((await service.getOperationsStatus()).backup.latest).toBeNull();
  });
  it('distinguishes empty storage from inaccessible storage and ignores old plaintext dumps', async () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await writeFile(path.join(dir, 'old.dump'), 'plaintext');
    expect((await service.getOperationsStatus()).backup.detectionStatus).toBe('NOT_DETECTED');
    process.env.BACKUP_DIR = path.join(dir, 'missing');
    expect((await service.getOperationsStatus()).backup.detectionStatus).toBe('STORAGE_UNAVAILABLE');
  });
  it.each(['60 2 * * *', '0 24 * * *', '0 2 * * * extra', '*/5 2 * * *'])('does not invent a schedule for %s', async expression => {
    process.env.BACKUP_CRON_SCHEDULE = expression;
    expect((await service.getOperationsStatus()).backup.nextRunAt).toBeNull();
  });
});
