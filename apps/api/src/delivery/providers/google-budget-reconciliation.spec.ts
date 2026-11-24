import { parseGoogleBudgetReconciliation } from './google-budget-reconciliation';

describe('Offline Google consumption reconciliation input', () => {
  const data = () => ({ schemaVersion: 1, billingMonth: '2026-11',
    verifiedAt: '2026-11-09T12:00:00.000Z', evidenceSha256: 'a'.repeat(64), billingScopeHash: 'b'.repeat(64),
    exclusiveApplicationUse: true, source: 'GOOGLE_CLOUD_BILLING_USAGE',
    usage: { PLACES_SEARCH: 1, PLACES_DETAILS: 2, GEOCODING: 3, ROUTING: 4 } });
  const now = new Date('2026-11-09T12:00:00Z');
  it('requires explicit complete recent billing-scope evidence, not an empty baseline', () => {
    expect(parseGoogleBudgetReconciliation(data(), now)).toMatchObject({ billingMonth: '2026-11' });
    for (const invalid of [{}, { ...data(), exclusiveApplicationUse: false }, { ...data(), source: 'ASSUMED_ZERO' },
      { ...data(), verifiedAt: '2026-11-01T12:00:00Z' }, { ...data(), verifiedAt: '2026-11-10T12:00:00Z' },
      { ...data(), billingMonth: '2026-13' }, { ...data(), billingScopeHash: '' },
      { ...data(), usage: { PLACES_SEARCH: 0 } }, { ...data(), usage: { ...data().usage, ROUTING: -1 } },
      { ...data(), usage: { ...data().usage, GEOCODING: 1.5 } }, { ...data(), reset: true },
      { ...data(), apiKey: 'not-accepted' }]) {
      expect(() => parseGoogleBudgetReconciliation(invalid, now)).toThrow();
    }
  });
});
