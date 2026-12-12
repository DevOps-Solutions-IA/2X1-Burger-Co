import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export type KitchenPreparationItem = {
  productId: string;
  quantity: Prisma.Decimal.Value;
  notes?: string | null;
  modifiersSnapshot?: Prisma.JsonValue | Prisma.InputJsonValue | null;
};

export type KitchenServedSnapshot = {
  version: 1;
  items: { key: string; quantity: string }[];
};

export type PendingKitchenPreparationItem<T extends KitchenPreparationItem> =
  Omit<T, 'quantity'> & { quantity: Prisma.Decimal };

const FINANCIAL_MODIFIER_KEYS = new Set([
  'price', 'unitPrice', 'totalPrice', 'costPrice', 'priceDelta', 'catalogPrice', 'salePrice',
]);

function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => !FINANCIAL_MODIFIER_KEYS.has(key)).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
    ).join(',')}}`;
  }
  throw new Error('Invalid preparation JSON');
}

export function kitchenPreparationKey(item: KitchenPreparationItem): string {
  if (typeof item.productId !== 'string' || item.productId.trim() === '' ||
      (item.notes != null && typeof item.notes !== 'string')) {
    throw new BadRequestException('Invalid kitchen preparation signature');
  }
  try {
    const signature = canonicalJson([item.productId, item.notes?.trim() ?? '', item.modifiersSnapshot ?? []]);
    return createHash('sha256').update(signature, 'utf8').digest('hex');
  } catch {
    throw new BadRequestException('Invalid kitchen preparation modifiers');
  }
}

function quantityMillis(value: Prisma.Decimal.Value): bigint {
  const quantity = new Prisma.Decimal(value);
  if (!quantity.isFinite() || !quantity.greaterThan(0) || quantity.decimalPlaces() > 3) {
    throw new Error('Quantity must be positive with at most three decimal places');
  }
  // Decimal arithmetic has a global precision limit; fixed-point integers do not.
  return BigInt(quantity.toFixed(3).replace('.', ''));
}

function quantityString(millis: bigint): string {
  const whole = millis / 1000n;
  const fraction = (millis % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function groupedItems<T extends KitchenPreparationItem>(items: readonly T[]) {
  const groups = new Map<string, { item: T; quantity: bigint }>();
  for (const item of items) {
    const key = kitchenPreparationKey(item);
    let quantity: bigint;
    try {
      quantity = quantityMillis(item.quantity);
    } catch {
      throw new BadRequestException('Kitchen quantity must be positive with at most three decimal places');
    }
    const previous = groups.get(key);
    groups.set(key, { item: previous?.item ?? item, quantity: (previous?.quantity ?? 0n) + quantity });
  }
  return [...groups.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSnapshotKey(key: string): boolean {
  return key.length === 64 && /^[a-f0-9]{64}$/.test(key);
}

function servedQuantities(snapshot: unknown): Map<string, bigint> {
  const invalid = () => new ConflictException({
    code: 'KITCHEN_BASELINE_INVALID',
    message: snapshot == null ? 'Kitchen served baseline is UNKNOWN' : 'Invalid kitchen served baseline',
  });
  if (!isRecord(snapshot) || snapshot.version !== 1 || !Array.isArray(snapshot.items) ||
      Object.keys(snapshot).length !== 2) throw invalid();
  const quantities = new Map<string, bigint>();
  try {
    for (const entry of snapshot.items) {
      if (!isRecord(entry) || Object.keys(entry).length !== 2 ||
          typeof entry.key !== 'string' || typeof entry.quantity !== 'string' ||
          !validSnapshotKey(entry.key) || quantities.has(entry.key)) throw invalid();
      quantities.set(entry.key, quantityMillis(entry.quantity));
    }
  } catch {
    throw invalid();
  }
  return quantities;
}

/** Caller supplies only items that require kitchen preparation (no drink filtering here). */
export function captureKitchenServedSnapshot(
  items: readonly KitchenPreparationItem[],
): KitchenServedSnapshot {
  return {
    version: 1,
    items: groupedItems(items).map(([key, { quantity }]) => ({ key, quantity: quantityString(quantity) })),
  };
}

/** Only pass persisted lines from a ticket proven fully served, never proposed edits. */
export function extendKitchenServedSnapshot(
  snapshot: unknown,
  newlyEligibleServedItems: readonly KitchenPreparationItem[],
): KitchenServedSnapshot {
  const served = servedQuantities(snapshot);
  for (const [key, { quantity }] of groupedItems(newlyEligibleServedItems)) {
    // Existing recorded quantities stay authoritative, including partial baselines.
    if (!served.has(key)) served.set(key, quantity);
  }
  return {
    version: 1,
    items: [...served].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, quantity]) => ({ key, quantity: quantityString(quantity) })),
  };
}

/**
 * Authorized commercial reductions are distinct from preparation history.
 * The caller must persist the old baseline and correction in the same locked
 * transaction. Keep the strict queue reader unchanged for inconsistent data.
 */
export function reconcileKitchenServedReduction(
  previous: readonly KitchenPreparationItem[],
  proposed: readonly KitchenPreparationItem[],
  snapshot: unknown,
): { snapshot: KitchenServedSnapshot; reductions: Array<{ key: string; productId: string; served: string; retained: string }> } | undefined {
  pendingKitchenPreparation(previous, snapshot);
  const served = servedQuantities(snapshot);
  const prior = new Map(groupedItems(previous));
  const next = new Map(groupedItems(proposed));
  const reductions: Array<{ key: string; productId: string; served: string; retained: string }> = [];
  for (const [key, quantity] of served) {
    const retained = next.get(key)?.quantity ?? 0n;
    if (retained >= quantity) continue;
    const productId = prior.get(key)!.item.productId;
    // A changed recipe/note/modifier is not evidence that the old food was
    // unserved. Do not silently reinterpret a served signature as another one.
    if ([...next].some(([nextKey, group]) =>
      group.item.productId === productId && !prior.has(nextKey))) {
      throw new ConflictException({
        code: 'KITCHEN_SERVED_SIGNATURE_CHANGE_REQUIRES_REVIEW',
        message: 'La preparación ya fue servida. Guarda la reducción por separado antes de añadir una preparación diferente.',
      });
    }
    reductions.push({ key, productId, served: quantityString(quantity), retained: quantityString(retained) });
    if (retained === 0n) served.delete(key);
    else served.set(key, retained);
  }
  if (!reductions.length) return undefined;
  return {
    snapshot: {
      version: 1,
      items: [...served].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, quantity]) => ({ key, quantity: quantityString(quantity) })),
    },
    reductions,
  };
}

/** Unknown/legacy baselines require an explicit caller gate; they are never treated as empty. */
export function pendingKitchenPreparation<T extends KitchenPreparationItem>(
  items: readonly T[],
  snapshot: unknown,
): PendingKitchenPreparationItem<T>[] {
  const served = servedQuantities(snapshot);
  const groups = groupedItems(items);
  const current = new Map(groups);
  for (const [key, quantity] of served) {
    if ((current.get(key)?.quantity ?? 0n) < quantity) {
      throw new ConflictException({
        code: 'KITCHEN_SERVED_QUANTITY_PROTECTED',
        message: 'Cannot reduce or change an already served kitchen signature',
      });
    }
  }
  const pending: PendingKitchenPreparationItem<T>[] = [];
  for (const [key, { item, quantity }] of groups) {
    const remaining = quantity - (served.get(key) ?? 0n);
    if (remaining > 0n) {
      pending.push({ ...item, quantity: new Prisma.Decimal(quantityString(remaining)) });
    }
  }
  return pending;
}
