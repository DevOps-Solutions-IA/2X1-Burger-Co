import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { type Prisma as PrismaNamespace } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { resolveReceiptBusinessProfile } from '../orders/receipt-business-profile';
import { loadBrandLogo } from '../orders/delivery-receipt.renderer';
import { resolveThermalPrinterSettings } from './thermal-printer-settings';
import { renderThermalPrinterTestPdf } from './thermal-printer-test.renderer';
import { normalizeDeliveryOriginSetting } from '../../delivery/providers/delivery-origin-settings.service';
import { normalizeKitchenTiming, resolveKitchenTiming } from './kitchen-timing-settings';
import { DELIVERY_TARIFF_KEY, resolveDeliveryTariffSnapshot, tariffUpdateSchema } from '../../delivery/delivery-pricing/delivery-tariff-policy';
import { PUBLIC_SETTING_KEYS, isPublicSettingKey, canUpdatePublicSettingKey } from './public-settings';

const BUSINESS_TIMEZONE = 'America/Bogota';
const BACKUP_FILE_NAME = /^backup-[a-z][a-z0-9_-]{1,31}-[0-9]{8}-[0-9]{6}\.dump\.gpg$/;

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async findAll() {
    const settings = await this.prisma.setting.findMany({
      where: { key: { in: [...PUBLIC_SETTING_KEYS] } },
      orderBy: [{ category: 'asc' }, { key: 'asc' }],
    });
    return settings
      .filter(setting => isPublicSettingKey(setting.key))
      .map(setting => {
        if (setting.key === 'whatsapp.closing-summary') {
          const value = this.publicProfileValue(setting.value);
          return { ...setting, value: { enabled: value.enabled === true,
            groupLabel: typeof value.groupLabel === 'string' ? value.groupLabel.slice(0, 120) : '' } };
        }
        if (setting.key === 'business.profile') {
          const value = this.publicProfileValue(setting.value);
          const profile = resolveReceiptBusinessProfile(value);
          return { ...setting, value: { ...value, ...profile, nit: profile.taxId } };
        }
        if (setting.key === 'printing.thermal') {
          return { ...setting, value: resolveThermalPrinterSettings(setting.value) };
        }
        return setting;
      });
  }

  async getDeliveryTariffPolicy() {
    try {
      return resolveDeliveryTariffSnapshot(await this.prisma.setting.findUnique({
        where: { key: DELIVERY_TARIFF_KEY }, select: { value: true },
      }));
    } catch {
      throw new ServiceUnavailableException('No se pudo verificar la política de tarifas.');
    }
  }

  async updateDeliveryTariffPolicy(input: unknown, actorId: string) {
    const parsed = tariffUpdateSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Configuración de tarifas inválida.');
    const { expectedRevision, policy } = parsed.data;
    // Serializes even the first insert (no row yet). The generic settings
    // endpoint cannot write this key. Never retry a stale edit automatically.
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(20501205, 38)::text`;
      const before = resolveDeliveryTariffSnapshot(await tx.setting.findUnique({
        where: { key: DELIVERY_TARIFF_KEY }, select: { value: true },
      }));
      if (before.revision !== expectedRevision || before.revision >= 1000000000) {
        throw new ConflictException('La configuración cambió. Recarga antes de guardar.');
      }
      const after = { revision: before.revision + 1, policy };
      await tx.setting.upsert({
        where: { key: DELIVERY_TARIFF_KEY },
        create: { key: DELIVERY_TARIFF_KEY, category: 'delivery',
          description: 'Política versionada de tarifas de domicilios',
          value: after as PrismaNamespace.InputJsonValue },
        update: { value: after as PrismaNamespace.InputJsonValue },
      });
      await this.auditService.log({ userId: actorId, action: 'DELIVERY_TARIFF_POLICY_UPDATED',
        module: 'settings', entity: 'setting', entityId: DELIVERY_TARIFF_KEY,
        oldValues: before, newValues: after }, tx);
      return after;
    }, { isolationLevel: 'ReadCommitted' });
  }

  async getKitchenTiming() {
    const row = await this.prisma.setting.findUnique({ where: { key: 'kitchen.timing' }, select: { value: true } });
    return resolveKitchenTiming(row?.value);
  }

  async getThermalPrinterSettings() {
    const setting = await this.prisma.setting.findUnique({
      where: { key: 'printing.thermal' }, select: { value: true },
    });
    return { ...resolveThermalPrinterSettings(setting?.value), status: 'DRIVER_NOT_VERIFIED' as const };
  }

  async generateThermalPrinterTestPdf(): Promise<Buffer> {
    const [profile, thermal] = await Promise.all([
      this.prisma.setting.findUnique({ where: { key: 'business.profile' }, select: { value: true } }),
      this.prisma.setting.findUnique({ where: { key: 'printing.thermal' }, select: { value: true } }),
    ]);
    return renderThermalPrinterTestPdf({
      businessProfile: resolveReceiptBusinessProfile(this.publicProfileValue(profile?.value)),
      settings: resolveThermalPrinterSettings(thermal?.value),
      logoBuffer: loadBrandLogo(),
    });
  }

  private publicProfileValue(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : {};
  }

  async getOperationsStatus() {
    const [lastBackup, catalogSyncEvents] = await Promise.all([
      this.readLatestBackup(),
      this.prisma.auditLog.findMany({
        where: {
          module: 'catalog_sync',
          entity: 'product',
        },
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: {
          user: {
            select: {
              fullName: true,
              email: true,
            },
          },
        },
      }),
    ]);

    const cronExpression = process.env.BACKUP_CRON_SCHEDULE ?? '0 2 * * *';

    return {
      backup: {
        cronExpression,
        nextRunAt: this.estimateNextRun(cronExpression)?.toISOString() ?? null,
        latest: lastBackup.latest,
        detectionStatus: lastBackup.status,
        scheduleTimezone: 'UTC',
        scheduleVerified: false,
      },
      catalogSyncEvents: catalogSyncEvents.map((entry) => ({
        id: entry.id,
        action: entry.action,
        createdAt: entry.createdAt,
        entityId: entry.entityId,
        actor: entry.user?.fullName ?? entry.user?.email ?? 'Sistema',
        source: this.readAuditMeta(entry.newValues, 'source') ?? this.readAuditMeta(entry.oldValues, 'source'),
        reason: this.readAuditMeta(entry.newValues, 'reason') ?? this.readAuditMeta(entry.oldValues, 'reason'),
      })),
    };
  }

  async update(dto: UpdateSettingsDto, actorId: string) {
    if (dto.items.some(({ key }) => !canUpdatePublicSettingKey(key))) {
      throw new ForbiddenException('SETTING_KEY_RESERVED');
    }
    // Validate the complete batch before constructing any Prisma write operations.
    const items = dto.items.map(item => {
      if (item.key === 'printing.thermal') {
        return { ...item, value: { ...resolveThermalPrinterSettings(item.value) } };
      }
      if (item.key === 'kitchen.timing') {
        return { ...item, value: normalizeKitchenTiming(item.value) };
      }
      if (item.key === 'delivery.origin') {
        return { ...item, value: normalizeDeliveryOriginSetting(item.value) };
      }
      return item;
    });
    return this.prisma.$transaction(async (tx) => {
      const updated = [];
      for (const item of items) {
        const normalizedValue =
          item.key === 'reports.daily-close'
            ? {
                ...item.value,
                timezone: BUSINESS_TIMEZONE,
              }
            : item.value;

        const setting = await tx.setting.upsert({
          where: { key: item.key },
          update: {
            value: normalizedValue as PrismaNamespace.InputJsonValue,
            category: item.category,
            description: item.description,
          },
          create: {
            key: item.key,
            value: normalizedValue as PrismaNamespace.InputJsonValue,
            category: item.category,
            description: item.description,
          },
        });
        updated.push(setting);
      }

      await this.auditService.log({
        userId: actorId,
        action: 'UPDATE',
        module: 'settings',
        entity: 'setting',
        newValues: items,
      }, tx);

      return updated;
    });
  }

  private async readLatestBackup() {
    try {
      const backupDir = this.resolveBackupDir();
      // A directory entry is only a candidate. The API reports detection, not cryptographic recovery certification.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const files = await fs.readdir(backupDir, { withFileTypes: true });
      const candidates = files.filter(entry => entry.isFile() && BACKUP_FILE_NAME.test(entry.name));
      const complete = await Promise.all(candidates.map(async entry => {
        try {
          const file = this.resolveBackupEntry(backupDir, entry.name);
          const suffixes = ['', '.sha256', '.sig', '.metadata.json', '.metadata.json.sha256', '.metadata.json.sig'];
          const stats = await Promise.all(suffixes.map(async suffix => {
            // eslint-disable-next-line security/detect-non-literal-fs-filename
            return fs.lstat(file + suffix);
          }));
          if (stats.some(stat => !stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) || stats[3]!.size > 16384 || stats[1]!.size > 1024 || stats[4]!.size > 1024) return null;
          // eslint-disable-next-line security/detect-non-literal-fs-filename
          const metadataBytes = await fs.readFile(file + '.metadata.json');
          // eslint-disable-next-line security/detect-non-literal-fs-filename
          const metadataChecksum = await fs.readFile(file + '.metadata.json.sha256', 'utf8');
          // eslint-disable-next-line security/detect-non-literal-fs-filename
          const archiveChecksum = await fs.readFile(file + '.sha256', 'utf8');
          const metadata = JSON.parse(metadataBytes.toString('utf8'));
          const expectedEnvironment = process.env.BACKUP_ENVIRONMENT?.trim();
          if (metadataChecksum.trim() !== `${createHash('sha256').update(metadataBytes).digest('hex')}  ${entry.name}.metadata.json`
            || metadata.formatVersion !== 2 || metadata.encryptedFile !== entry.name || metadata.encryptedSizeBytes !== stats[0]!.size
            || !/^[a-f0-9]{64}$/.test(metadata.encryptedSha256 ?? '') || archiveChecksum.trim() !== `${metadata.encryptedSha256}  ${entry.name}`
            || !/^[a-f0-9]{40}$/.test(metadata.sourceSha ?? '') || !/^[a-z][a-z0-9_-]{1,31}$/.test(metadata.environment ?? '')
            || (expectedEnvironment && metadata.environment !== expectedEnvironment)
            || !Number.isSafeInteger(metadata.migrationCount) || metadata.migrationCount < 1
            || !/^[a-f0-9]{64}$/.test(metadata.migrationDigest ?? '') || !/^sha256:[a-f0-9]{64}$/.test(metadata.databaseIdentityHash ?? '')
            || !/^[A-F0-9]{40}$/.test(metadata.recipientFingerprint ?? '') || !/^[A-F0-9]{40}$/.test(metadata.signingFingerprint ?? '')
            || typeof metadata.createdAt !== 'string' || !Number.isFinite(Date.parse(metadata.createdAt)) || Date.parse(metadata.createdAt) > Date.now() + 60_000) return null;
          return { fileName: entry.name, sizeBytes: stats[0]!.size, createdAt: new Date(metadata.createdAt).toISOString() };
        } catch { return null; }
      }));
      const latest = complete.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;
      return { latest, status: latest ? 'DETECTED_NOT_RESTORE_VERIFIED' : candidates.length ? 'INCOMPLETE' : 'NOT_DETECTED' };
    } catch { return { latest: null, status: 'STORAGE_UNAVAILABLE' }; }
  }

  private resolveBackupDir() {
    const configured = process.env.BACKUP_DIR?.trim() || './backups';
    if (configured.length > 4096 || configured.includes('\0')) {
      throw new Error('Backup directory path is invalid');
    }
    const resolved = path.resolve(configured);
    if (resolved === path.parse(resolved).root) {
      throw new Error('Filesystem root cannot be used as backup directory');
    }
    return resolved;
  }

  private resolveBackupEntry(backupDir: string, fileName: string): string {
    if (!BACKUP_FILE_NAME.test(fileName) || path.basename(fileName) !== fileName) {
      throw new Error('Backup filename is invalid');
    }
    const resolved = path.resolve(backupDir, fileName);
    if (path.dirname(resolved) !== backupDir) {
      throw new Error('Backup file escaped configured directory');
    }
    return resolved;
  }

  private estimateNextRun(cronExpression: string) {
    const [minuteToken, hourToken, dayToken, monthToken, weekDayToken] = cronExpression.trim().split(/\s+/);

    if (!/^\d{1,2} \d{1,2} \* \* \*$/.test(cronExpression.trim()) || !minuteToken || !hourToken || !dayToken || !monthToken || !weekDayToken) {
      return null;
    }

    if (dayToken !== '*' || monthToken !== '*' || weekDayToken !== '*') {
      return null;
    }

    const minute = Number(minuteToken);
    const hour = Number(hourToken);

    if (!Number.isInteger(minute) || !Number.isInteger(hour) || minute < 0 || minute > 59 || hour < 0 || hour > 23) {
      return null;
    }

    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(hour, minute, 0, 0);

    if (next <= now) {
      next.setUTCDate(next.getUTCDate() + 1);
    }

    return next;
  }

  private readAuditMeta(value: unknown, key: 'source' | 'reason') {
    if (!value || typeof value !== 'object') {
      return null;
    }

    const audit = (value as { _audit?: { source?: string | null; reason?: string | null } })._audit;
    return audit?.[key] ?? null;
  }
}
