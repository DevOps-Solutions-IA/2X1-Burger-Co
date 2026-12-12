import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  captureKitchenServedSnapshot,
  extendKitchenServedSnapshot,
  kitchenPreparationKey,
  pendingKitchenPreparation,
  reconcileKitchenServedReduction,
  type KitchenPreparationItem,
  type KitchenServedSnapshot,
} from './kitchen-preparation-progress';

const burger = (quantity: Prisma.Decimal.Value, notes?: string): KitchenPreparationItem => ({
  productId: 'burger', quantity, notes,
});
const empty: KitchenServedSnapshot = { version: 1, items: [] };
const baselineKey = kitchenPreparationKey(burger(1));

describe('kitchen preparation progress', () => {
  it('extends a recorded served baseline only with missing preparation keys, without modifying old quantities or input', () => {
    const fries = { productId: 'catalog-fries', quantity: 2, notes: 'Sin sal' };
    const drink = { productId: 'prepared-drink', quantity: 1 };
    const snapshot = captureKitchenServedSnapshot([burger(2), drink]);
    const before = JSON.stringify(snapshot);
    const expanded = extendKitchenServedSnapshot(snapshot, [fries, burger(99)]);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(expanded).toEqual(captureKitchenServedSnapshot([burger(2), drink, fries]));
    expect(pendingKitchenPreparation([burger(2), drink, { ...fries, quantity: 3 }], expanded)
      .map(item => [item.productId, item.quantity.toString()])).toEqual([['catalog-fries', '1']]);
    expect(() => extendKitchenServedSnapshot(null, [fries])).toThrow(ConflictException);
    expect(() => extendKitchenServedSnapshot({ version: 1, items: [] , unexpected: true }, [fries]))
      .toThrow(ConflictException);
  });

  it('reconciles a served commercial reduction without mutating historical evidence', () => {
    const original = captureKitchenServedSnapshot([burger(2)]);
    const correction = reconcileKitchenServedReduction([burger(2)], [burger(1)], original)!;
    expect(original).toEqual(captureKitchenServedSnapshot([burger(2)]));
    expect(correction.snapshot).toEqual(captureKitchenServedSnapshot([burger(1)]));
    expect(correction.reductions).toEqual([{ key: baselineKey, productId: 'burger', served: '2', retained: '1' }]);
    expect(pendingKitchenPreparation([burger(1)], correction.snapshot)).toEqual([]);
    expect(pendingKitchenPreparation([burger(2)], correction.snapshot)[0]?.quantity.toString()).toBe('1');
  });

  it('allows removing a served line, preserves other signatures and permits a new different product', () => {
    const other = { productId: 'other', quantity: 1 };
    const original = captureKitchenServedSnapshot([burger(2), other]);
    const newFood = { productId: 'new-food', quantity: 1 };
    const correction = reconcileKitchenServedReduction([burger(2), other], [other, newFood], original)!;
    expect(correction.snapshot).toEqual(captureKitchenServedSnapshot([other]));
    expect(correction.reductions[0]?.retained).toBe('0');
    expect(pendingKitchenPreparation([other, newFood], correction.snapshot).map(item => item.productId)).toEqual(['new-food']);
  });

  it('does not reinterpret modified preparation signatures or invalid historical baselines', () => {
    const original = captureKitchenServedSnapshot([burger(2)]);
    expect(() => reconcileKitchenServedReduction([burger(2)], [burger(1, 'changed')], original))
      .toThrow(ConflictException);
    expect(() => reconcileKitchenServedReduction([burger(1)], [burger(1)], original)).toThrow(ConflictException);
    expect(() => reconcileKitchenServedReduction([burger(2)], [burger(1)], null)).toThrow(ConflictException);
    expect(reconcileKitchenServedReduction([burger(2)], [burger(3)], original)).toBeUndefined();
  });

  it('shows only one pending when two served become three', () => {
    const snapshot = captureKitchenServedSnapshot([burger('2')]);
    const pending = pendingKitchenPreparation([burger('3')], snapshot);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.quantity).toBeInstanceOf(Prisma.Decimal);
    expect(pending[0]?.quantity.toString()).toBe('1');
    expect(pendingKitchenPreparation([burger('2')], snapshot)).toEqual([]);
  });

  it('captures only version, canonical signature and exact string quantity', () => {
    const item = { ...burger('2.500'), unitPrice: 9000, total: 22500 };
    const snapshot: Prisma.InputJsonValue = captureKitchenServedSnapshot([item]);
    expect(snapshot).toEqual({
      version: 1, items: [{ key: kitchenPreparationKey(item), quantity: '2.5' }],
    });
  });

  it('separates notes but trims leading/trailing whitespace', () => {
    const snapshot = captureKitchenServedSnapshot([burger(2, ' sin salsa ')]);
    const pending = pendingKitchenPreparation([
      burger(2, 'sin salsa'), burger(1, 'con salsa'),
    ], snapshot);
    expect(pending.map((item) => [item.notes, item.quantity.toString()]))
      .toEqual([['con salsa', '1']]);
    expect(kitchenPreparationKey(burger(1))).toBe(kitchenPreparationKey(burger(9, '  ')));
    expect(kitchenPreparationKey({ ...burger(1), notes: null })).toBe(kitchenPreparationKey(burger(1)));
  });

  it('groups duplicate rows once, preserving first-row extra fields', () => {
    const snapshot = captureKitchenServedSnapshot([burger(1), burger(1)]);
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0]?.quantity).toBe('2');
    const first = { ...burger(1), id: 'first', unitPrice: 7000 };
    const pending = pendingKitchenPreparation([
      first, { ...burger(2), id: 'second', unitPrice: 8000 },
    ], snapshot);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.id).toBe('first');
    expect(pending[0]?.unitPrice).toBe(7000);
    expect(pending[0]?.quantity.toString()).toBe('1');
    expect(pending[0]).not.toBe(first);
  });

  it('sorts signatures deterministically, independent of row order', () => {
    const a = { ...burger('0.1'), productId: 'a' };
    const z = { ...burger('0.2'), productId: 'z' };
    expect(captureKitchenServedSnapshot([z, a])).toEqual(captureKitchenServedSnapshot([a, z]));
    expect(pendingKitchenPreparation([z, a], empty)).toEqual(pendingKitchenPreparation([a, z], empty));
    const keys = captureKitchenServedSnapshot([z, a]).items.map((item) => item.key);
    expect(keys).toEqual([...keys].sort());
  });

  it('canonicalizes nested object keys without changing modifier array order', () => {
    const a = { ...burger(1), modifiersSnapshot: { z: [{ b: 2, a: 1 }, 'x'], a: true } };
    const b = { ...burger(2), modifiersSnapshot: { a: true, z: [{ a: 1, b: 2 }, 'x'] } };
    expect(kitchenPreparationKey(a)).toBe(kitchenPreparationKey(b));
    expect(pendingKitchenPreparation([b], captureKitchenServedSnapshot([a]))[0]?.quantity.toString()).toBe('1');
    expect(kitchenPreparationKey(a)).not.toBe(kitchenPreparationKey({
      ...a, modifiersSnapshot: { a: true, z: ['x', { a: 1, b: 2 }] },
    }));
  });

  it('accepts Prisma write-side readonly JSON modifiers without changing generic fields', () => {
    const modifiersSnapshot: Prisma.InputJsonValue = Object.freeze({ extras: Object.freeze(['cheese']) });
    const item = { ...burger(2), modifiersSnapshot, id: 'write-side' };
    const snapshot: Prisma.InputJsonValue = captureKitchenServedSnapshot([item]);
    expect(snapshot).toEqual({
      version: 1, items: [{ key: kitchenPreparationKey(item), quantity: '2' }],
    });
    expect(pendingKitchenPreparation([item], empty)[0]?.id).toBe('write-side');
  });

  it('ignores pricing, row identity and general order notes in the signature', () => {
    const before = { ...burger(2), id: 'old', unitPrice: 10, orderNotes: 'mesa 1' };
    const after = { ...burger(2), id: 'new', unitPrice: 20, orderNotes: 'mesa 2' };
    expect(kitchenPreparationKey(before)).toBe(kitchenPreparationKey(after));
    expect(pendingKitchenPreparation([after], captureKitchenServedSnapshot([before]))).toEqual([]);
  });

  it('stores only SHA-256 hex keys, with no reversible notes or modifier payload', () => {
    const item = {
      ...burger(1, 'PRIVATE_CUSTOMER_MARKER'),
      modifiersSnapshot: [{ ingredient: 'PRIVATE_MODIFIER_MARKER', quantity: 2 }],
    };
    const snapshot = captureKitchenServedSnapshot([item]);
    const key = snapshot.items[0]?.key;
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    if (!key) throw new Error('Expected signature key');
    const stored = JSON.stringify(snapshot);
    const decoded = Buffer.from(key, 'hex').toString('utf8');
    for (const marker of ['PRIVATE_CUSTOMER_MARKER', 'PRIVATE_MODIFIER_MARKER']) {
      expect(stored).not.toContain(marker);
      expect(decoded).not.toContain(marker);
    }
    expect(() => JSON.parse(key)).toThrow();
    expect(() => JSON.parse(decoded)).toThrow();
  });

  it('matches SHA-256 of the UTF-8 canonical signature with NONE normalized to []', () => {
    expect(kitchenPreparationKey(burger(1))).toBe('ceea2deda6cfd06a721466e61b62a30a2b519ac47ab2f0342e87381bf29d34c1');
  });

  it.each(['price', 'unitPrice', 'totalPrice', 'costPrice', 'priceDelta', 'catalogPrice', 'salePrice'])(
    'excludes only financial key %s recursively, including modifier objects inside arrays', (field) => {
      const before = { ...burger(2), modifiersSnapshot: {
        [field]: 10, extras: [{ ingredient: 'cheese', quantity: 1, [field]: 20,
          nested: { kind: 'addition', [field]: 30 } }],
      } };
      const after = { ...burger(2), modifiersSnapshot: {
        [field]: 100, extras: [{ ingredient: 'cheese', quantity: 1, [field]: 200,
          nested: { kind: 'addition', [field]: 300 } }],
      } };
      const withoutPrices = { ...burger(2), modifiersSnapshot: {
        extras: [{ ingredient: 'cheese', quantity: 1, nested: { kind: 'addition' } }],
      } };
      expect(kitchenPreparationKey(before)).toBe(kitchenPreparationKey(after));
      expect(kitchenPreparationKey(before)).toBe(kitchenPreparationKey(withoutPrices));
      expect(pendingKitchenPreparation([after], captureKitchenServedSnapshot([before]))).toEqual([]);
    },
  );

  it.each(['quantity', 'kind', 'name', 'names', 'ingredient', 'priceNote', 'Price'])(
    'preserves preparation identity for non-excluded modifier key %s', (field) => {
      const before = { ...burger(2), modifiersSnapshot: [{ [field]: 'before' }] };
      const after = { ...burger(2), modifiersSnapshot: [{ [field]: 'after' }] };
      expect(kitchenPreparationKey(before)).not.toBe(kitchenPreparationKey(after));
      expect(() => pendingKitchenPreparation([after], captureKitchenServedSnapshot([before])))
        .toThrow(ConflictException);
    },
  );

  it('protects actual numeric modifier quantities and item notes after hashing', () => {
    const before = { ...burger(2, 'sin salsa'), modifiersSnapshot: [{ ingredient: 'cheese', quantity: 1 }] };
    const differentQuantity = { ...before, modifiersSnapshot: [{ ingredient: 'cheese', quantity: 2 }] };
    expect(kitchenPreparationKey(before)).not.toBe(kitchenPreparationKey(differentQuantity));
    expect(kitchenPreparationKey(before)).not.toBe(kitchenPreparationKey({ ...before, notes: 'con salsa' }));
    expect(() => pendingKitchenPreparation([differentQuantity], captureKitchenServedSnapshot([before])))
      .toThrow(ConflictException);
  });

  it('treats null, undefined and empty-array modifiers as NONE across restored sale items', () => {
    const missing = burger(2);
    const explicitNull = { ...missing, modifiersSnapshot: null };
    const explicitEmpty = { ...missing, modifiersSnapshot: [] };
    expect(kitchenPreparationKey(missing)).toBe(kitchenPreparationKey(explicitNull));
    expect(kitchenPreparationKey(missing)).toBe(kitchenPreparationKey(explicitEmpty));
    expect(pendingKitchenPreparation([missing], captureKitchenServedSnapshot([explicitEmpty]))).toEqual([]);
    expect(pendingKitchenPreparation([explicitEmpty], captureKitchenServedSnapshot([explicitNull]))).toEqual([]);
  });

  it('still protects served modifiers lost while restoring sale items', () => {
    const served = { ...burger(2), modifiersSnapshot: [{ ingredient: 'cheese', quantity: 1 }] };
    for (const modifiersSnapshot of [null, undefined, []]) {
      expect(() => pendingKitchenPreparation(
        [{ ...burger(2), modifiersSnapshot }], captureKitchenServedSnapshot([served]),
      )).toThrow(ConflictException);
    }
  });

  it('does not collide on separators, escaped notes or prototype-like JSON keys', () => {
    expect(kitchenPreparationKey({ ...burger(1, 'b|c'), productId: 'a' }))
      .not.toBe(kitchenPreparationKey({ ...burger(1, 'c'), productId: 'a|b' }));
    const modifiersSnapshot = JSON.parse('{"__proto__":{"a":1},"x":2}') as Prisma.JsonValue;
    expect(kitchenPreparationKey({ ...burger(1), modifiersSnapshot }))
      .not.toBe(kitchenPreparationKey({ ...burger(1), modifiersSnapshot: { x: 2 } }));
  });

  it('sums tenths and thousandths exactly, without rounding', () => {
    expect(captureKitchenServedSnapshot([burger('0.1'), burger('0.2')]).items[0]?.quantity).toBe('0.3');
    const pending = pendingKitchenPreparation(
      [burger(new Prisma.Decimal('0.301'))], captureKitchenServedSnapshot([burger('0.3')]),
    );
    expect(pending[0]?.quantity.toFixed(3)).toBe('0.001');
  });

  it('does not lose digits beyond Decimal default arithmetic precision', () => {
    const snapshot = captureKitchenServedSnapshot([
      burger('123456789012345678901234567890.001'), burger('0.002'),
    ]);
    expect(snapshot.items[0]?.quantity).toBe('123456789012345678901234567890.003');
    const pending = pendingKitchenPreparation([burger('123456789012345678901234567890.004')], snapshot);
    expect(pending[0]?.quantity.toString()).toBe('0.001');
  });

  it('is replayable and never mutates input rows, modifiers, decimals or snapshot', () => {
    const modifiers: Prisma.JsonObject = { extras: ['cheese'], priceDelta: 100 };
    Object.freeze(modifiers.extras);
    Object.freeze(modifiers);
    const item = Object.freeze({ ...burger(new Prisma.Decimal('3')), modifiersSnapshot: modifiers });
    const items = Object.freeze([item]);
    const captured = captureKitchenServedSnapshot([{ ...item, quantity: 2 }]);
    const snapshot = Object.freeze({ version: 1, items: Object.freeze(captured.items.map(Object.freeze)) });
    const before = JSON.stringify({ items, snapshot });
    expect(pendingKitchenPreparation(items, empty)).toEqual(pendingKitchenPreparation(items, empty));
    expect(pendingKitchenPreparation(items, snapshot)[0]?.quantity.toString()).toBe('1');
    expect(pendingKitchenPreparation(items, snapshot)).toEqual(pendingKitchenPreparation(items, snapshot));
    expect(JSON.stringify({ items, snapshot })).toBe(before);
    expect(item.quantity.toString()).toBe('3');
    expect(captureKitchenServedSnapshot(items)).toEqual(captureKitchenServedSnapshot(items));
  });

  it('allows reducing pending quantity but never the served baseline', () => {
    const snapshot = captureKitchenServedSnapshot([burger(2)]);
    expect(pendingKitchenPreparation([burger('2.5')], snapshot)[0]?.quantity.toString()).toBe('0.5');
    expect(() => pendingKitchenPreparation([burger('1.999')], snapshot)).toThrow(ConflictException);
  });

  it.each([
    { items: [] }, { items: [burger(2, 'changed')] },
    { items: [{ ...burger(2), modifiersSnapshot: { extra: true } }] },
  ])('rejects removing or changing an already served signature (%j)', ({ items }) => {
    expect(() => pendingKitchenPreparation(items, captureKitchenServedSnapshot([burger(2)])))
      .toThrow(ConflictException);
  });

  it.each(['0', '-1', '0.0001', '1.9999', 'NaN', 'Infinity', '-Infinity', 'invalid', '', 0.1 + 0.2])(
    'rejects invalid current quantities without rounding: %s', (quantity) => {
      expect(() => captureKitchenServedSnapshot([burger(quantity)])).toThrow(BadRequestException);
      expect(() => pendingKitchenPreparation([burger(quantity)], empty)).toThrow(BadRequestException);
    },
  );

  it.each([null, undefined])('treats %s as UNKNOWN, not as zero served', (snapshot) => {
    expect(() => pendingKitchenPreparation([burger(1)], snapshot)).toThrow(ConflictException);
    expect(() => pendingKitchenPreparation([], snapshot)).toThrow(/UNKNOWN/);
  });

  it.each([
    {}, [], 'invalid', { version: 0, items: [] }, { version: 2, items: [] },
    { version: 1 }, { version: 1, items: null }, { version: 1, items: {} },
    { version: 1, items: [null] }, { version: 1, items: [{ key: 2, quantity: '1' }] },
    { version: 1, items: [{ key: baselineKey, quantity: 1 }] },
    ...['0', '-1', '0.0001', 'NaN', 'Infinity', 'invalid'].map((quantity) => ({
      version: 1, items: [{ key: baselineKey, quantity }],
    })),
    { version: 1, items: [{ key: 'invalid', quantity: '1' }] },
    ...['a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), `${'a'.repeat(64)}\n`]
      .map((key) => ({ version: 1, items: [{ key, quantity: '1' }] })),
    { version: 1, items: [{ key: '["burger"," untrimmed ",null]', quantity: '1' }] },
    { version: 1, items: [{ key: '["burger","",null]', quantity: '1' }] },
    { version: 1, items: [{ key: baselineKey, quantity: '1', price: 99 }] },
    { version: 1, items: [], price: 99 },
    { version: 1, items: [
      { key: baselineKey, quantity: '1' },
      { key: baselineKey, quantity: '1' },
    ] },
  ])('conflicts on malformed snapshots rather than silently recooking (%j)', (snapshot) => {
    expect(() => pendingKitchenPreparation([burger(3)], snapshot)).toThrow(ConflictException);
  });

  it('distinguishes explicit known empty from unknown, including an empty order', () => {
    expect(captureKitchenServedSnapshot([])).toEqual(empty);
    expect(pendingKitchenPreparation([], empty)).toEqual([]);
    expect(pendingKitchenPreparation([burger(1)], empty)[0]?.quantity.toString()).toBe('1');
  });

  it.each([
    { snapshot: null, items: [burger(1)], code: 'KITCHEN_BASELINE_INVALID' },
    { snapshot: {}, items: [burger(1)], code: 'KITCHEN_BASELINE_INVALID' },
    {
      snapshot: captureKitchenServedSnapshot([burger(2)]),
      items: [burger(1)], code: 'KITCHEN_SERVED_QUANTITY_PROTECTED',
    },
  ])('exposes stable conflict code $code', ({ snapshot, items, code }) => {
    let caught: unknown;
    try {
      pendingKitchenPreparation(items, snapshot);
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    if (!(caught instanceof ConflictException)) throw new Error('Expected ConflictException');
    expect(caught.getResponse()).toMatchObject({ code });
  });
});
