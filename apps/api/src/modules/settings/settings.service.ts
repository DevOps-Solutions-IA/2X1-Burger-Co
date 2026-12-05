import { BadRequestException, ConflictException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { promises as fs } from 'node:fs';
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
const BACKUP_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.dump$/;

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
        latest: lastBackup,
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
    const backupDir = this.resolveBackupDir();

    try {
      // BACKUP_DIR is normalized below; entries are subsequently filename- and containment-checked.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const files = await fs.readdir(backupDir, { withFileTypes: true });
      const dumps = await Promise.all(
        files
          .filter((entry) => entry.isFile() && BACKUP_FILE_NAME.test(entry.name))
          .map(async (entry) => {
            const absolutePath = this.resolveBackupEntry(backupDir, entry.name);
            // The directory entry is a regular file and resolveBackupEntry enforces containment.
            // eslint-disable-next-line security/detect-non-literal-fs-filename
            const stats = await fs.lstat(absolutePath);
            if (!stats.isFile() || stats.isSymbolicLink()) return null;

            return {
              fileName: entry.name,
              absolutePath,
              sizeBytes: stats.size,
              createdAt: stats.mtime.toISOString(),
            };
          }),
      );

      const latest = dumps
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
      return latest ?? null;
    } catch {
      return null;
    }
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

    if (!minuteToken || !hourToken || !dayToken || !monthToken || !weekDayToken) {
      return null;
    }

    if (dayToken !== '*' || monthToken !== '*' || weekDayToken !== '*') {
      return null;
    }

    const minute = Number(minuteToken);
    const hour = Number(hourToken);

    if (!Number.isInteger(minute) || !Number.isInteger(hour)) {
      return null;
    }

    const now = new Date();
    const next = new Date(now);
    next.setSeconds(0, 0);
    next.setHours(hour, minute, 0, 0);

    if (next <= now) {
      next.setDate(next.getDate() + 1);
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
