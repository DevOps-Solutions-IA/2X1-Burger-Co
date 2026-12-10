import assert from 'node:assert/strict';
import test from 'node:test';

const allowed = {
  CI: 'true',
  GITHUB_ACTIONS: 'true',
  GITHUB_REPOSITORY: 'DevOps-Solutions-IA/2X1-Burger-Co',
  DATABASE_URL: 'postgresql://postgres:synthetic@localhost:5432/inventory_fastfood_system_test?schema=public',
};

test('CI target guard imports without spawning commands or connecting', async () => {
  const module = await import('./pos-adjustment-ci.mjs').catch(() => null);
  assert.ok(module, 'POS adjustment CI guard must exist');
  assert.equal(typeof module.qualityDatabaseTarget, 'function');
});

test('only the exact quality job can derive a separate disposable test database', async () => {
  const { qualityDatabaseTarget } = await import('./pos-adjustment-ci.mjs');
  const result = qualityDatabaseTarget(allowed);
  assert.equal(result.database, 'pos_global_adjustment_quality_test');
  const target = new URL(result.url);
  assert.equal(target.hostname, 'localhost');
  assert.equal(target.port, '5432');
  assert.equal(target.pathname, '/pos_global_adjustment_quality_test');
  // The disposable fixture needs one connection per held/queued transaction
  // plus an independent observer; never inherit Prisma's 3-slot default pool.
  assert.equal(target.searchParams.get('schema'), 'public');
  assert.equal(target.searchParams.get('connection_limit'), '12');
  assert.equal(target.searchParams.get('pool_timeout'), '30');
  assert.deepEqual([...target.searchParams.keys()].sort(), ['connection_limit', 'pool_timeout', 'schema']);
  assert.equal(result.pgEnvironment.PGDATABASE, 'inventory_fastfood_system_test');
  assert.equal(result.pgEnvironment.PGHOST, 'localhost');
  assert.equal(result.pgEnvironment.PGPORT, '5432');
});

test('owner port, foreign hosts/databases/users and missing CI evidence fail closed', async () => {
  const { qualityDatabaseTarget } = await import('./pos-adjustment-ci.mjs');
  const rejected = [
    { CI: undefined }, { GITHUB_ACTIONS: undefined },
    { GITHUB_REPOSITORY: 'foreign/repo' }, { DATABASE_URL: undefined },
    { DATABASE_URL: allowed.DATABASE_URL.replace('5432', '55451') },
    { DATABASE_URL: allowed.DATABASE_URL.replace('localhost', '127.0.0.1') },
    { DATABASE_URL: allowed.DATABASE_URL.replace('localhost', 'database.internal') },
    { DATABASE_URL: allowed.DATABASE_URL.replace('inventory_fastfood_system_test', 'inventory_local_integrated_test') },
    { DATABASE_URL: allowed.DATABASE_URL.replace('inventory_fastfood_system_test', 'production') },
    { DATABASE_URL: allowed.DATABASE_URL.replace('postgres:', 'owner:') },
    { DATABASE_URL: allowed.DATABASE_URL + '&host=database.internal' },
    { DATABASE_URL: allowed.DATABASE_URL + '#foreign' },
    { DATABASE_URL: 'not-a-url' },
  ];
  for (const change of rejected) {
    assert.throws(() => qualityDatabaseTarget({ ...allowed, ...change }), /POS_ADJUSTMENT_CI_TARGET/);
  }
});

test('the temporary runner may use only its approved loopback test port on a manual main run', async () => {
  const { qualityDatabaseTarget } = await import('./pos-adjustment-ci.mjs');
  const temporary = { ...allowed, RUNNER_ENVIRONMENT: 'self-hosted', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main', F45_QUALITY_PG_PORT: '15432', DATABASE_URL: allowed.DATABASE_URL.replace(':5432', ':15432') };
  assert.equal(qualityDatabaseTarget(temporary).pgEnvironment.PGPORT, '15432');
  for (const override of [
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF: 'refs/heads/other' },
    { RUNNER_ENVIRONMENT: 'github-hosted' }, { F45_QUALITY_PG_PORT: undefined },
    { F45_QUALITY_PG_PORT: '25432' }, { DATABASE_URL: allowed.DATABASE_URL },
  ]) assert.throws(() => qualityDatabaseTarget({ ...temporary, ...override }), /POS_ADJUSTMENT_CI_TARGET/);
});
