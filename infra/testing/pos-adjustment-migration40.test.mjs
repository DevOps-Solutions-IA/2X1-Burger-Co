import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const modulePath = new URL('./pos-adjustment-migration40.mjs', import.meta.url);
const load = () => import(modulePath.href);
const migration = readFileSync(new URL('../../prisma/migrations/20261102010000_pos_global_total_adjustment/migration.sql', import.meta.url), 'utf8');

test('sidecar exists and imports without starting containers or connecting', async () => {
  const api = await load().catch(() => null);
  assert.ok(api, 'missing migration40 sidecar');
});

test('CLI has no owner-apply path and requires SHA pins before database access', async () => {
  await load();
  for (const [argv, error] of [[['--mode', 'apply-owner'], 'NO_OWNER_APPLY_MODE'], [[], 'EXPLICIT_SHA_PRECONDITIONS_REQUIRED']]) {
    const result = spawnSync(process.execPath, [modulePath.pathname, ...argv, '--output', `.engineering/reports/pos-global-total-adjustment-2026-11-01/test-never-written-${process.pid}.json`], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(error));
    assert.equal(result.stdout, '');
  }
});

test('DDL allowlist accepts only the authorized three columns and two checks', async () => {
  const { validateMigrationSql } = await load();
  assert.equal(validateMigrationSql(migration), true);
  for (const sql of [migration + '\nUPDATE sales SET total = 0;', migration.replace('DEFAULT 0', 'DEFAULT 1'), migration.replace('DECIMAL(12,2)', 'INTEGER'), migration.replace('ADD CONSTRAINT', 'ADD CONSTRAINT IF NOT EXISTS')]) {
    assert.throws(() => validateMigrationSql(sql), /MIGRATION_SQL/);
  }
});

test('owner connection requires exact local identity and read-only options', async () => {
  const { ownerEnvironment } = await load();
  const config = { POSTGRES_DB: 'inventory_local_integrated_test', POSTGRES_USER: 'local', POSTGRES_PASSWORD: 'synthetic-test-only' };
  const env = ownerEnvironment(config);
  assert.equal(env.PGHOST, '127.0.0.1');
  assert.equal(env.PGPORT, '55451');
  assert.match(env.PGOPTIONS, /default_transaction_read_only=on/);
  assert.throws(() => ownerEnvironment({ ...config, POSTGRES_DB: 'production' }), /OWNER_IDENTITY/);
  assert.throws(() => ownerEnvironment({ ...config, POSTGRES_PASSWORD: '' }), /OWNER_IDENTITY/);
});

test('clone deployment rejects owner, foreign container, foreign port and mounts', async () => {
  const { guardClone } = await load();
  const identity = { name: 'codex-m40-rehearsal-aabbccdd', nonce: 'aabbccdd', database: 'm40_aabbccdd_test', port: '32771', id: 'abc123' };
  const inspection = { Id: 'abc123', Name: '/' + identity.name, Config: { Labels: { 'inventory.migration40.rehearsal': identity.nonce } }, HostConfig: { NetworkMode: 'bridge', Tmpfs: { '/var/lib/postgresql/data': 'rw,nosuid,size=512m' } }, Mounts: [], NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: identity.port }] } } };
  const url = `postgresql://m40:synthetic@127.0.0.1:${identity.port}/${identity.database}`;
  assert.equal(guardClone(url, identity, inspection), true);
  for (const unsafe of [url.replace(identity.port, '55451'), url.replace(identity.database, 'inventory_local_integrated_test'), url.replace('127.0.0.1', 'localhost')]) assert.throws(() => guardClone(unsafe, identity, inspection), /CLONE_GUARD/);
  for (const change of [{ Name: '/codex-pos-adjustment-integration-pg' }, { Id: 'other' }, { Mounts: [{ Type: 'bind', Source: '/owner' }] }, { HostConfig: { NetworkMode: 'bridge', Tmpfs: {} } }, { Config: { Labels: {} } }, { NetworkSettings: { Ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: identity.port }] } } }]) assert.throws(() => guardClone(url, identity, { ...inspection, ...change }), /CLONE_GUARD/);
});

function fixtures() {
  const before = { schema: { columns: [{ schema: 'public', table: 'sales', name: 'total', type: 'numeric(12,2)' }], constraints: [], indexes: [], relations: [], enums: [], sequences: [], triggers: [], routines: [] }, tables: [{ schema: 'public', table: 'sales', count: '2', sha256: 'a'.repeat(64) }, { schema: 'public', table: 'empty', count: '0', sha256: 'b'.repeat(64) }], migrations: [{ name: '0001_initial', checksum: 'old', payloadSha256: 'c'.repeat(64), finished: true, rolledBack: false }], zeroDefaults: [] };
  const after = structuredClone(before);
  after.schema.columns.push(...[['order_tickets', 'manual_charge'], ['order_tickets', 'discount'], ['sales', 'manual_charge']].map(([table, name]) => ({ schema: 'public', table, name, type: 'numeric(12,2)', notNull: true, default: '0', identity: '', generated: '', collation: null })));
  after.schema.constraints.push(...[['order_tickets', 'order_tickets_adjustment_nonnegative'], ['sales', 'sales_manual_charge_nonnegative']].map(([table, name]) => ({ schema: 'public', table, name, validated: true, type: 'c' })));
  after.migrations.push({ name: '20261102010000_pos_global_total_adjustment', checksum: 'new', finished: true, rolledBack: false });
  after.zeroDefaults = [['order_tickets', 'manual_charge'], ['order_tickets', 'discount'], ['sales', 'manual_charge']].map(([table, column]) => ({ table, column, nonzero: '0' }));
  return { before, after };
}

test('comparison permits exactly the three default-zero columns and new migration', async () => {
  const { compareSnapshots } = await load();
  const { before, after } = fixtures();
  assert.equal(compareSnapshots(before, after, 'new').allHistoricalPayloadsUnchanged, true);
});

test('comparison detects payload changes even when counts match, and all schema/history drift', async () => {
  const { compareSnapshots } = await load();
  const mutations = [s => { s.tables[0].sha256 = 'd'.repeat(64); }, s => { s.tables.pop(); }, s => { s.tables[0].count = '3'; }, s => { s.migrations[0].checksum = 'rewritten'; }, s => { s.migrations[0].payloadSha256 = 'changed'; }, s => { s.migrations.at(-1).checksum = 'wrong'; }, s => { s.schema.columns[0].type = 'text'; }, s => { s.schema.columns.push({ schema: 'public', table: 'sales', name: 'extra' }); }, s => { s.schema.constraints[0].validated = false; }, s => { s.zeroDefaults[0].nonzero = '1'; }, s => { s.zeroDefaults.pop(); }, s => { s.sequenceState = [{ name: 'new', sha256: 'changed' }]; }];
  for (const mutate of mutations) {
    const { before, after } = fixtures();
    mutate(after);
    assert.throws(() => compareSnapshots(before, after, 'new'), /SNAPSHOT_COMPARE/);
  }
});

test('only the exact checked-in initial attestation is accepted, never normalized', async () => {
  const { checkHistory } = await load();
  const inventory = [{ name: '0001_initial', checksum: 'repo' }, { name: 'second', checksum: 'same' }];
  const rows = [{ name: '0001_initial', checksum: 'database', finished: true, rolledBack: false }, { name: 'second', checksum: 'same', finished: true, rolledBack: false }];
  const attestation = { migrationName: '0001_initial', repositoryChecksum: 'repo', databaseChecksum: 'database', classification: 'FILE_ONLY_DRIFT', structuralDifferenceCount: 0 };
  assert.equal(checkHistory(inventory, rows, attestation).length, 1);
  for (const mutate of [r => { r[0].checksum = 'other'; }, r => { r[1].checksum = 'other'; }, r => { r[1].finished = false; }, r => { r.push(r[0]); }]) {
    const changed = structuredClone(rows); mutate(changed);
    assert.throws(() => checkHistory(inventory, changed, attestation), /MIGRATION_HISTORY/);
  }
});
