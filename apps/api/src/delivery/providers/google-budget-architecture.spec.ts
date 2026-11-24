import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GOOGLE_MONTHLY_BUDGETS } from './google-request-budget.service';

describe('Google cost barrier architecture', () => {
  const source = (name: string) => readFileSync(join(__dirname, name), 'utf8');
  it('has fixed conservative immutable ceilings without an environment bypass', () => {
    expect(GOOGLE_MONTHLY_BUDGETS).toEqual({ PLACES_SEARCH: 4000, PLACES_DETAILS: 4000, GEOCODING: 8000, ROUTING: 8000 });
    expect(Object.isFrozen(GOOGLE_MONTHLY_BUDGETS)).toBe(true);
    for (const file of ['google-request-budget.service.ts', 'google-request-policy.ts', 'provider-http.ts']) {
      expect(source(file)).not.toMatch(/process\.env|NODE_ENV|ALLOW_UNSAFE|DISABLE_BUDGET/);
    }
  });
  it('does not allow adapters to send directly around the guarded helper', () => {
    for (const file of ['google-geocoding.provider.ts', 'google-routes.provider.ts', '../delivery-location.service.ts']) {
      const text = source(file);
      expect(text).not.toMatch(/\bfetch\s*\(/);
      expect(text).toMatch(/fetchJsonWithTimeout/);
      expect(text).toMatch(/this\.(?:admission|reserveGoogleRequest)/);
    }
  });
  it('registers the budget service in the existing module and wires both existing factories', () => {
    expect(source('../delivery.module.ts')).toMatch(/providers:\s*\[[^\]]*GoogleRequestBudgetService/s);
    const factory = source('delivery-external-data.service.ts');
    expect(factory).toMatch(/new GoogleGeocodingProvider\([^;]*this\.reserveGoogleRequest/);
    expect(factory).toMatch(/new GoogleRoutesProvider\([^;]*this\.reserveGoogleRequest/);
  });
  it('does not expose reconciliation or counter-reset authority to API controllers', () => {
    function controllers(directory: string): string[] {
      return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
        ? controllers(join(directory, entry.name)) : entry.name.endsWith('.controller.ts') ? [join(directory, entry.name)] : []);
    }
    for (const file of controllers(join(__dirname, '../..'))) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/reconcileGoogleMonthlyBudget|google-budget-reconciliation|google-budget-v1/);
    }
    expect(source('google-request-budget.service.ts')).not.toMatch(/\.create|\.delete|\.upsert|INSERT INTO/);
  });
});
