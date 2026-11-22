import { summarizeSoldComponents } from './sold-components';

const before = new Date('2026-11-01T00:00:00Z');
const soldAt = new Date('2026-11-08T18:00:00Z');
const after = new Date('2026-11-09T00:00:00Z');

function calculate(ingredient = {
  code: 'CARNE-100', createdAt: before, updatedAt: before,
  unit: { code: 'piece', createdAt: before, updatedAt: before },
}) {
  return summarizeSoldComponents([{ status: 'PAID', soldAt, items: [{
    productId: 'prepared', quantity: 1,
    product: { name: 'Prepared product', kind: 'PREPARED', recipes: [{
      isActive: true, updatedAt: before, yieldQuantity: 1,
      items: [{ quantity: 100, ingredient }],
    }] },
  }] }]);
}

describe('current recipe composition, explicitly not historical evidence (no database)', () => {
  it('never presents current recipe meat counts as complete historical composition', () => {
    expect(calculate()).toMatchObject({ meat: 100, coverage: { meat: 'partial' }, basis: 'current_recipe' });
  });

  it('uses the current unit even when modified after the sale, without claiming historical evidence', () => {
    const result = calculate({ code: 'CARNE-100', createdAt: before, updatedAt: before,
      unit: { code: 'piece', createdAt: before, updatedAt: after } });
    expect(result).toMatchObject({ meat: 100, coverage: { meat: 'partial' }, basis: 'current_recipe' });
    expect(result.warnings.join(' ')).toContain('no cantidades historicas acreditadas');
  });

  it('uses an ingredient created after the sale under the explicit current-recipe decision', () => {
    expect(calculate({ code: 'CARNE-100', createdAt: after, updatedAt: after,
      unit: { code: 'piece', createdAt: before, updatedAt: before } }))
      .toMatchObject({ meat: 100, coverage: { meat: 'partial' }, basis: 'current_recipe' });
  });

  it('keeps a current calculation after a stock update without claiming that a code/unit change can be ruled out', () => {
    const result = calculate({ code: 'CARNE-100', createdAt: before, updatedAt: after,
      unit: { code: 'piece', createdAt: before, updatedAt: before } });
    expect(result).toMatchObject({ meat: 100, coverage: { meat: 'partial' }, basis: 'current_recipe' });
    expect(result.warnings.join(' ')).toContain('codigo/unidad historicos no verificables');
    expect(result.warnings.join(' ')).toContain('stock');
  });

  it('does not treat a renamed unknown ingredient code as evidence for meat', () => {
    expect(calculate({ code: 'RENAMED', createdAt: before, updatedAt: after,
      unit: { code: 'piece', createdAt: before, updatedAt: before } }))
      .toMatchObject({ meat: null, coverage: { meat: 'unavailable' } });
  });
});
