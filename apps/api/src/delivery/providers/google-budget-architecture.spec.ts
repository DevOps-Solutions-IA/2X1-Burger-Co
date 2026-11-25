import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { GOOGLE_MONTHLY_BUDGETS } from './google-request-budget.service';

describe('Google cost barrier architecture', () => {
  // Only source files within the installed project tree may be inspected.
  // Canonical containment also rejects symlinks leading outside that tree.
  const sourceRoot = realpathSync(resolve(__dirname, '../..'));
  const requireSourcePath = (file: string): string => {
    // The input originates solely from repository-owned architecture fixtures.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolve symlinks before enforcing strict canonical containment
    const canonical = realpathSync(file);
    const pathname = relative(sourceRoot, canonical);
    if (pathname === '..' || pathname.startsWith(`..${sep}`) || isAbsolute(pathname)) {
      throw new Error('Architecture audit must never read outside the application source tree');
    }
    return canonical;
  };
  const readSource = (file: string) => {
    const safeFile = requireSourcePath(file);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- canonical containment verified above
    return readFileSync(safeFile, 'utf8');
  };
  const source = (name: string) => readSource(join(__dirname, name));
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
      const safeDirectory = requireSourcePath(directory);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- no external input; canonical source-tree containment
      return readdirSync(safeDirectory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
        ? controllers(join(directory, entry.name)) : entry.name.endsWith('.controller.ts') ? [join(directory, entry.name)] : []);
    }
    for (const file of controllers(join(__dirname, '../..'))) {
      expect(readSource(file)).not.toMatch(/reconcileGoogleMonthlyBudget|google-budget-reconciliation|google-budget-v1/);
    }
    expect(source('google-request-budget.service.ts')).not.toMatch(/\.create|\.delete|\.upsert|INSERT INTO/);
  });
});
