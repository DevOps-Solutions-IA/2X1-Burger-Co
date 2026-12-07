import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { CashSessionStatus, type Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { resolveKitchenTiming } from '../settings/kitchen-timing-settings';
import { OrdersService } from './orders.service';

export const KITCHEN_DEVICE_KEY = 'operations.kitchen-device.v1';
export const KITCHEN_DEVICE_COOKIE = 'kitchen_display_device';
export const KITCHEN_DEVICE_MAX_AGE = 180 * 24 * 60 * 60 * 1000;
const CODE_AGE = 10 * 60 * 1000;
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const hashFormat = /^[a-f0-9]{64}$/;
type Credential = { pairingHash: string | null; pairingUntil: number; deviceHash: string | null; deviceUntil: number };
const empty = (): Credential => ({ pairingHash: null, pairingUntil: 0, deviceHash: null, deviceUntil: 0 });
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
function readCredential(value: unknown): Credential {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return empty();
  const v = value as Partial<Credential>;
  if (!Number.isSafeInteger(v.pairingUntil) || !Number.isSafeInteger(v.deviceUntil) ||
    !(v.pairingHash === null || typeof v.pairingHash === 'string' && hashFormat.test(v.pairingHash)) ||
    !(v.deviceHash === null || typeof v.deviceHash === 'string' && hashFormat.test(v.deviceHash))) return empty();
  return { pairingHash: v.pairingHash, pairingUntil: v.pairingUntil!, deviceHash: v.deviceHash, deviceUntil: v.deviceUntil! };
}
function matches(raw: unknown, hash: string | null, until: number) {
  return typeof raw === 'string' && tokenFormat.test(raw) && hash !== null && until > Date.now() &&
    timingSafeEqual(Buffer.from(digest(raw), 'hex'), Buffer.from(hash, 'hex'));
}
@Injectable()
export class KitchenDeviceService {
  constructor(private readonly prisma: PrismaService, private readonly orders: OrdersService, private readonly audit: AuditService) {}
  private async read(db: Prisma.TransactionClient) {
    return readCredential((await db.setting.findUnique({ where: { key: KITCHEN_DEVICE_KEY }, select: { value: true } }))?.value);
  }
  private async write(tx: Prisma.TransactionClient, value: Credential) {
    await tx.setting.upsert({ where: { key: KITCHEN_DEVICE_KEY }, update: { value },
      create: { key: KITCHEN_DEVICE_KEY, value, category: 'kitchen', isPublic: false } });
  }
  async status() {
    const c = await this.read(this.prisma);
    return { paired: !!c.deviceHash && c.deviceUntil > Date.now(), pairingPending: !!c.pairingHash && c.pairingUntil > Date.now(),
      deviceExpiresAt: c.deviceHash && c.deviceUntil > Date.now() ? new Date(c.deviceUntil).toISOString() : null };
  }
  async issue(actorId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(20501205, 91)::text`;
      const c = await this.read(tx);
      const code = randomBytes(32).toString('base64url');
      const pairingUntil = Date.now() + CODE_AGE;
      await this.write(tx, { ...c, pairingHash: digest(code), pairingUntil });
      await this.audit.log({ userId: actorId, action: 'KITCHEN_DEVICE_PAIRING_ISSUED', module: 'settings', entity: 'setting', entityId: KITCHEN_DEVICE_KEY }, tx);
      return { code, expiresAt: new Date(pairingUntil).toISOString() };
    });
  }
  async pair(code: unknown) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(20501205, 91)::text`;
      const c = await this.read(tx);
      if (!matches(code, c.pairingHash, c.pairingUntil)) throw new UnauthorizedException('Código de vinculación inválido o vencido.');
      const token = randomBytes(32).toString('base64url');
      await this.write(tx, { ...empty(), deviceHash: digest(token), deviceUntil: Date.now() + KITCHEN_DEVICE_MAX_AGE });
      await this.audit.log({ actorType: 'SYSTEM', action: 'KITCHEN_DEVICE_PAIRED', module: 'settings', entity: 'setting', entityId: KITCHEN_DEVICE_KEY }, tx);
      return token;
    });
  }
  async revoke(actorId: string) {
    await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(20501205, 91)::text`;
      await this.write(tx, empty());
      await this.audit.log({ userId: actorId, action: 'KITCHEN_DEVICE_REVOKED', module: 'settings', entity: 'setting', entityId: KITCHEN_DEVICE_KEY }, tx);
    });
    return { revoked: true };
  }
  private async authorize(token: unknown) {
    if (token === undefined) throw new UnauthorizedException('Pantalla no vinculada.');
    if (typeof token !== 'string' || !tokenFormat.test(token)) throw new ForbiddenException('Vinculación inválida.');
    const c = await this.read(this.prisma);
    if (!matches(token, c.deviceHash, c.deviceUntil)) throw new ForbiddenException('Vinculación inválida o vencida.');
  }
  private async active() {
    const sessions = await this.prisma.cashSession.findMany({ where: { status: CashSessionStatus.OPEN }, select: { id: true }, take: 2 });
    if (sessions.length > 1) throw new ConflictException({ code: 'KITCHEN_CASH_SESSION_AMBIGUOUS' });
    return sessions[0]?.id ?? null;
  }
  async snapshot(token: unknown) {
    await this.authorize(token);
    const active = await this.active();
    const [queue, previousPending, timingRow] = await Promise.all([
      active ? this.orders.listKitchenQueue({ view: 'tv', station: 'preparation', snapshot: 'complete', page: 1, limit: 100 }, active) :
        Promise.resolve({ items: [], page: 1, limit: 10000, total: 0, snapshotComplete: true }),
      this.orders.countPreviousKitchenPending(active),
      this.prisma.setting.findUnique({ where: { key: 'kitchen.timing' }, select: { value: true } }),
    ]);
    if (await this.active() !== active) throw new ConflictException({ code: 'KITCHEN_CASH_SESSION_CHANGED' });
    await this.authorize(token);
    return { cashState: active ? 'OPEN' : 'CLOSED', sessionKey: active, previousPending, queue, timing: resolveKitchenTiming(timingRow?.value) };
  }
}
