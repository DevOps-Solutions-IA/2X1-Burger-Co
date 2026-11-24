import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const source = path => readFileSync(resolve(root, path), 'utf8');

// Legacy scripts are historical development fixtures. Do not run them on an
// unrecognized database; never interpret them as a production catalog loader.
const databaseMutators = [
  'phase1-all-active-product-debits.ts',
  'phase1-direct-zero-catalog-cleanup.ts',
  'phase1-direct-zero-regression.ts',
  'phase1-reinstate-direct-products.ts',
  'phase2-archive-legacy-recipes.ts',
  'phase3-catalog-bootstrap.ts',
  'phase3-delete-legacy-recipes-with-snapshot.ts',
  'phase3-kitchen-labels.ts',
  'phase4-adopt-approved-catalog.ts',
  'phase4-new-stock-conversion-regression.ts',
  'phase4-stock-purchases-and-debits-acceptance.ts',
  'phase5-meat-addition-fix.ts',
  'phase5-meat-stock-regression.ts',
  'phase6-register-burger-consumables.ts',
];

test('all historical database mutators require an exact loopback DB allowlist and refuse arbitrary targets', () => {
  for (const name of databaseMutators) {
    const text = source('infra/testing/' + name);
    assert.match(text, /new URL\(process\.env\.DATABASE_URL\s*\?\?/,
      name + ' must inspect DATABASE_URL before PrismaClient');
    assert.match(text, /127\.0\.0\.1/, name + ' must restrict host');
    assert.match(text, /\.port\s*!?==?\s*['"]\d+['"]|\.port\s*===?\s*['"]\d+['"]/,
      name + ' must restrict port');
    assert.match(text, /\.pathname\s*[!=]={1,2}\s*['"]\//,
      name + ' must restrict database name');
    assert.match(text, /throw\s+(?:new\s+)?Error\(/,
      name + ' must fail closed');
    assert.ok(text.indexOf('new PrismaClient()') > text.indexOf('new URL('),
      name + ' must check target before constructing client');
    assert.doesNotMatch(text, /production_database|localhost:5432\/production/,
      name + ' must not include production targets');
  }
});

test('scripts supporting development writes require explicit authorization mode and a known database', () => {
  const developmentScripts = databaseMutators.filter(name =>
    source('infra/testing/' + name).includes('authorized-development'));
  assert.ok(developmentScripts.length >= 6);
  for (const name of developmentScripts) {
    const text = source('infra/testing/' + name);
    assert.match(text, /mode\s*===?\s*['"]authorized-development['"]/);
    assert.match(text, /inventory_local_kds_clean_test/);
  }
});

test('isolated phase3 preview uses non-reusable random credentials, never a fixed admin password', () => {
  const text = source('infra/testing/phase3-preview-start.sh');
  assert.match(text, /demo_admin_password=\$\(openssl rand -hex 20\)/);
  assert.match(text, /ADMIN_PASSWORD=\$demo_admin_password/);
  assert.match(text, /chmod 600 "\$file"/);
  assert.match(text, /WHATSAPP_QR_ALLOW_REAL_SEND=false/);
  assert.match(text, /SOFIA_PRODUCTION_ENABLED=false/);
});
