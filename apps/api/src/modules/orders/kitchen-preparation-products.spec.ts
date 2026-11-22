import { isKitchenFriesCode, resolveKitchenPreparationProducts } from './kitchen-preparation-products';

describe('Canonical fries identity without changing catalog records', () => {
  it.each(['porción de papitas ', '  PORCION\tDE   PAPITAS\u00a0', 'porcio\u0301n de pa\u0301pitas', ' papa francesa '])('recognizes normalized exact code %p', code => {
    expect(isKitchenFriesCode(code)).toBe(true);
  });
  it.each(['adicion de carne', 'salsa para papitas', 'papitas saborizadas', 'papa francesa bebida', '', null, undefined])('does not infer preparation from unrelated code %p', code => {
    expect(isKitchenFriesCode(code)).toBe(false);
  });
  it('extends the legacy universe by verified product IDs and never mutates catalog rows', async () => {
    const rows = Object.freeze([
      Object.freeze({ id: 'fries', code: 'porción de papitas ' }),
      Object.freeze({ id: 'sauce', code: 'salsa para papitas' }),
    ]);
    const product = { findMany: jest.fn().mockResolvedValue(rows) };
    const where = await resolveKitchenPreparationProducts({ product } as never);
    expect(where).toMatchObject({ OR: expect.arrayContaining([
      { kind: 'PREPARED' }, { category: { slug: 'hamburguesas' } }, { id: { in: ['fries'] } },
    ]) });
    expect(product.findMany).toHaveBeenCalledWith({
      select: { id: true, code: true },
    });
    expect(rows[0]!.code).toBe('porción de papitas ');
  });
});
